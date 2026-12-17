import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readText } from '@/lib/intake/http';
import { parseProfileDocument } from '@/lib/state/profile-document';
import { recentlyAuthenticated } from '@/lib/supabase/access';
import { isSameOriginRequest, profileApiConfig } from '@/lib/supabase/config';
import {
  readProfile,
  resetProfile,
  saveProfile,
  type Identity,
  type WriteResult,
} from '@/lib/supabase/profile-rpc.server';
import { clearSessionCookies, currentAuth } from '@/lib/supabase/server';
import { PROFILE_ERRORS, type ProfileErrorCode } from './messages';

/**
 * GET, PUT and DELETE /api/profile (S3.2b spec §1–§2): the signed-in person's financial profile,
 * over the three S3.2a RPCs only. Identity comes only from verified claims. Every write answer
 * says whether this request committed (`committed`, `not_committed` or `unknown`); only positive
 * evidence gives the first two. The server never retries a write.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Earliest time at which a re-read after an unknown outcome is meaningful. Proves nothing (D1). */
export const RECHECK_AFTER_MS = 15_000;
/** D3 (revised): a 512 KiB document plus its envelope fits in 576 KiB; a reset body is tiny. */
const BODY_CAP = { PUT: 576 * 1024, DELETE: 1024 } as const;
const BODY_READ_MS = 3_000;

type Method = 'GET' | 'PUT' | 'DELETE';
type Outcome = 'committed' | 'not_committed' | 'unknown';

/** Every answer: no-store, nosniff, a JSON body; logged by status, code and outcome only. */
function answer(
  method: Method | 'OTHER',
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Response {
  console.info(
    JSON.stringify({
      event: 'profile_api',
      id: randomUUID(),
      method,
      status,
      code: body.code ?? null,
      outcome: body.outcome ?? null,
    }),
  );
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

const RETRY = { 'Retry-After': '2' };

function fail(
  method: Method,
  status: number,
  code: ProfileErrorCode,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  const outcome: { outcome?: Outcome } =
    method === 'GET' ? {} : { outcome: 'not_committed' as const };
  return answer(
    method,
    status,
    { error: PROFILE_ERRORS[code], code, ...outcome, ...extra },
    headers,
  );
}

const putBody = z
  .object({
    generation: z.uuid(),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    state: z.unknown(),
  })
  .strict();
const deleteBody = z.object({ generation: z.uuid() }).strict();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guards needing no I/O, then configuration, then the handler's own authentication phase. */
async function prelude(
  method: Method,
  request: Request,
): Promise<
  | { ok: false; response: Response }
  | {
      ok: true;
      config: NonNullable<ReturnType<typeof profileApiConfig>>;
      who: Identity;
      amr: unknown;
    }
> {
  if (method !== 'GET') {
    if (!isSameOriginRequest(request.headers.get('origin'), request.headers.get('host')))
      return { ok: false, response: fail(method, 403, 'origin_refused') };
    const type = request.headers.get('content-type') ?? '';
    if (!/^application\/json\s*(;|$)/i.test(type))
      return { ok: false, response: fail(method, 415, 'json_required') };
    const declared = request.headers.get('content-length');
    if (declared !== null && !(Number(declared) <= BODY_CAP[method]))
      return { ok: false, response: fail(method, 413, 'too_large') };
  }
  const config = profileApiConfig();
  if (!config) return { ok: false, response: fail(method, 503, 'profile_unconfigured') };
  const auth = await currentAuth();
  if (auth.kind === 'unavailable')
    return { ok: false, response: fail(method, 503, 'auth_unavailable', {}, RETRY) };
  if (auth.kind === 'signed_out')
    return { ok: false, response: fail(method, 401, 'sign_in_required') };
  const sessionId = (auth.claims as { session_id?: unknown }).session_id;
  if (typeof sessionId !== 'string' || !UUID.test(sessionId) || !UUID.test(auth.claims.sub))
    return { ok: false, response: fail(method, 401, 'sign_in_required') };
  return {
    ok: true,
    config,
    who: { userId: auth.claims.sub, sessionId },
    amr: (auth.claims as { amr?: unknown }).amr,
  };
}

/** Reads and parses the bounded JSON body; null means 400, 'too_large' means 413. */
async function readBody(method: 'PUT' | 'DELETE', request: Request): Promise<unknown> {
  let text: string;
  try {
    text = await readText(request.body, BODY_CAP[method], BODY_READ_MS);
  } catch (error) {
    return error instanceof Error && error.message === 'SIZE' ? 'too_large' : null;
  }
  try {
    return { json: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

async function sessionEnded(method: Method): Promise<Response> {
  // Only an authoritative "this session has ended" from the database clears cookies.
  await clearSessionCookies();
  return fail(method, 401, 'session_inactive');
}

/** Turns a write's classified result into its §2.6 answer. */
async function writeAnswer(
  method: 'PUT' | 'DELETE',
  result: WriteResult,
  basedOn: { generation: string; revision?: number },
  success: (r: Extract<WriteResult, { outcome: 'committed' }>) => Record<string, unknown>,
): Promise<Response> {
  if (result.outcome === 'committed')
    return answer(method, 200, { outcome: 'committed', ...success(result) });
  if (result.outcome === 'unknown')
    return answer(method, 503, {
      error: PROFILE_ERRORS.outcome_unknown,
      code: 'outcome_unknown',
      outcome: 'unknown',
      basedOn,
      recheckAfterMs: RECHECK_AFTER_MS,
    });
  if (result.reason === 'session_inactive') return sessionEnded(method);
  if (result.reason === 'conflict') return fail(method, 409, 'conflict');
  return fail(method, 503, 'write_rolled_back', {}, RETRY);
}

export async function GET(request: Request): Promise<Response> {
  try {
    const pre = await prelude('GET', request);
    if (!pre.ok) return pre.response;
    const read = await readProfile(pre.config, pre.who);
    if (read.kind === 'session_inactive') return await sessionEnded('GET');
    if (read.kind === 'unavailable') return fail('GET', 503, 'profile_unavailable', {}, RETRY);
    // D5: a stored document this version cannot open is never served, repaired or rewritten.
    const document = parseProfileDocument(read.state, { checkSize: false });
    if (!document.ok) return fail('GET', 503, 'profile_unreadable');
    return answer('GET', 200, {
      generation: read.generation,
      revision: read.revision,
      state: document.state,
    });
  } catch {
    return fail('GET', 503, 'profile_unavailable', {}, RETRY);
  }
}

export async function PUT(request: Request): Promise<Response> {
  let sent = false;
  let basedOn: { generation: string; revision: number } | null = null;
  try {
    const pre = await prelude('PUT', request);
    if (!pre.ok) return pre.response;
    const body = await readBody('PUT', request);
    if (body === 'too_large') return fail('PUT', 413, 'too_large');
    const envelope = putBody.safeParse((body as { json?: unknown } | null)?.json);
    if (!body || !envelope.success) return fail('PUT', 400, 'invalid_request');
    const document = parseProfileDocument(envelope.data.state);
    if (!document.ok) return fail('PUT', document.code === 'too_large' ? 413 : 422, document.code);
    basedOn = { generation: envelope.data.generation, revision: envelope.data.revision };
    const result = await saveProfile(pre.config, pre.who, basedOn, document.state, () => {
      sent = true;
    });
    return await writeAnswer('PUT', result, basedOn, (r) => ({
      generation: basedOn!.generation,
      revision: r.revision,
    }));
  } catch {
    if (sent && basedOn) return writeAnswer('PUT', { outcome: 'unknown' }, basedOn, () => ({}));
    return fail('PUT', 503, 'request_failed', {}, RETRY);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  let sent = false;
  let generation: string | null = null;
  try {
    const pre = await prelude('DELETE', request);
    if (!pre.ok) return pre.response;
    const body = await readBody('DELETE', request);
    if (body === 'too_large') return fail('DELETE', 413, 'too_large');
    const envelope = deleteBody.safeParse((body as { json?: unknown } | null)?.json);
    if (!body || !envelope.success) return fail('DELETE', 400, 'invalid_request');
    // D7: starting fresh needs a sign-in within the last ten minutes.
    if (!recentlyAuthenticated({ amr: pre.amr }, new Date()))
      return fail('DELETE', 403, 'reauthenticate');
    generation = envelope.data.generation;
    const result = await resetProfile(pre.config, pre.who, generation, () => {
      sent = true;
    });
    return await writeAnswer('DELETE', result, { generation }, (r) => ({
      generation: r.generation,
      revision: r.revision,
    }));
  } catch {
    if (sent && generation)
      return writeAnswer('DELETE', { outcome: 'unknown' }, { generation }, () => ({}));
    return fail('DELETE', 503, 'request_failed', {}, RETRY);
  }
}

function notAllowed(): Response {
  return answer(
    'OTHER',
    405,
    { error: PROFILE_ERRORS.method_not_allowed, code: 'method_not_allowed' },
    { Allow: 'GET, PUT, DELETE' },
  );
}
export const POST = notAllowed;
export const PATCH = notAllowed;
