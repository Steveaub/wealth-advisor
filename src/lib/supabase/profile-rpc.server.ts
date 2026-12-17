import { z } from 'zod';
import type { ProfileApiConfig } from './config';
import ROLLBACK_EVIDENCE from './rollback-evidence.json' with { type: 'json' };

/**
 * The only database client in the app (S3.2b spec §1, T-A9). Server only. Each call is exactly
 * one Data API request to one of the three S3.2a RPCs, so one transaction that PostgREST commits
 * before answering. Identity arguments come only from the caller's verified claims. Nothing here
 * logs, retries or reads a document's content. Redirects are never followed: a redirect would be a
 * second request, and would carry the secret key to wherever it points.
 */

if (typeof window !== 'undefined') throw new Error('profile-rpc is server-only');

/** Client request timeout per RPC (D1): above the 2.5 s server deadline plus a round trip. */
export const RPC_TIMEOUT_MS = 4_000;

type RpcName = 'get_financial_profile' | 'save_financial_profile' | 'reset_financial_profile';

/** What came back from one RPC request, before classification. */
export type RpcAnswer =
  { kind: 'answered'; status: number; contentType: string; body: string } | { kind: 'failed' };

export interface Identity {
  userId: string;
  sessionId: string;
}

async function callRpc(
  config: ProfileApiConfig,
  name: RpcName,
  args: Record<string, unknown>,
  onSent: () => void,
): Promise<RpcAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Profile RPC timed out', 'TimeoutError')),
    RPC_TIMEOUT_MS,
  );
  try {
    const init: RequestInit = {
      method: 'POST',
      headers: {
        apikey: config.secretKey,
        Authorization: `Bearer ${config.secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(args),
      signal: controller.signal,
      cache: 'no-store',
      // A 3xx answer makes fetch reject without a second request, so it is a transport failure:
      // `unavailable` for a read, `unknown` for a write (it was already sent).
      redirect: 'error',
    };
    // From here on, the request may reach the database: a failure can no longer prove that
    // nothing was committed.
    onSent();
    const response = await globalThis.fetch(`${config.url}/rest/v1/rpc/${name}`, init);
    const body = await response.text();
    return {
      kind: 'answered',
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      body,
    };
  } catch {
    return { kind: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

const uuid = z.uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** Exactly one row in a 2xx JSON answer, or null. */
function singleRow(answer: RpcAnswer): unknown {
  if (answer.kind !== 'answered' || answer.status < 200 || answer.status > 299) return null;
  if (!/^application\/json\b/i.test(answer.contentType)) return null;
  try {
    const rows: unknown = JSON.parse(answer.body);
    return Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  } catch {
    return null;
  }
}

// ---------- reads

const readRow = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('ok'),
      generation: uuid,
      revision,
      state: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      status: z.literal('session_inactive'),
      generation: z.null(),
      revision: z.null(),
      state: z.null(),
    })
    .strict(),
]);

export type ReadResult =
  | { kind: 'ok'; generation: string; revision: number; state: unknown }
  | { kind: 'session_inactive' }
  | { kind: 'unavailable' };

export function classifyRead(answer: RpcAnswer): ReadResult {
  const row = readRow.safeParse(singleRow(answer));
  if (!row.success) return { kind: 'unavailable' };
  if (row.data.status === 'session_inactive') return { kind: 'session_inactive' };
  return {
    kind: 'ok',
    generation: row.data.generation,
    revision: row.data.revision,
    state: row.data.state,
  };
}

// ---------- writes

export type WriteResult =
  | { outcome: 'committed'; generation?: string; revision: number }
  | { outcome: 'not_committed'; reason: 'conflict' | 'session_inactive' | 'rolled_back' }
  | { outcome: 'unknown' };

const saveRow = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), revision }).strict(),
  z.object({ status: z.literal('conflict'), revision: z.null() }).strict(),
  z.object({ status: z.literal('session_inactive'), revision: z.null() }).strict(),
]);
const resetRow = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), generation: uuid, revision }).strict(),
  z.object({ status: z.literal('conflict'), generation: z.null(), revision: z.null() }).strict(),
  z
    .object({ status: z.literal('session_inactive'), generation: z.null(), revision: z.null() })
    .strict(),
]);

/** The SQLSTATEs with recorded rollback evidence (T-O6), and the HTTP status PostgREST uses. */
export const ROLLBACK_ALLOW_LIST: Readonly<Record<string, number>> = ROLLBACK_EVIDENCE;

const postgrestError = z
  .object({
    code: z.string(),
    message: z.string().nullable(),
    details: z.string().nullable(),
    hint: z.string().nullable(),
  })
  .strict();

/** §2.5 "confirmed rollback": every condition must hold; anything else is not evidence. */
function confirmedRollback(answer: RpcAnswer, evidence: boolean): boolean {
  if (!evidence || answer.kind !== 'answered') return false;
  if (!/^application\/json\b/i.test(answer.contentType)) return false;
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    return false;
  }
  const error = postgrestError.safeParse(body);
  if (!error.success) return false;
  return (
    Object.hasOwn(ROLLBACK_ALLOW_LIST, error.data.code) &&
    ROLLBACK_ALLOW_LIST[error.data.code] === answer.status
  );
}

function classifyWrite(
  answer: RpcAnswer,
  rowSchema: typeof saveRow | typeof resetRow,
  evidence: boolean,
): WriteResult {
  if (answer.kind === 'answered' && answer.status >= 200 && answer.status <= 299) {
    const row = rowSchema.safeParse(singleRow(answer));
    if (!row.success) return { outcome: 'unknown' };
    if (row.data.status !== 'ok') return { outcome: 'not_committed', reason: row.data.status };
    return {
      outcome: 'committed',
      revision: row.data.revision,
      ...('generation' in row.data ? { generation: row.data.generation as string } : {}),
    };
  }
  return confirmedRollback(answer, evidence)
    ? { outcome: 'not_committed', reason: 'rolled_back' }
    : { outcome: 'unknown' };
}

export const classifySave = (answer: RpcAnswer, evidence: boolean) =>
  classifyWrite(answer, saveRow, evidence);
export const classifyReset = (answer: RpcAnswer, evidence: boolean) =>
  classifyWrite(answer, resetRow, evidence);

// ---------- the three operations

export async function readProfile(config: ProfileApiConfig, who: Identity): Promise<ReadResult> {
  return classifyRead(
    await callRpc(
      config,
      'get_financial_profile',
      { p_user_id: who.userId, p_session_id: who.sessionId },
      () => {},
    ),
  );
}

export async function saveProfile(
  config: ProfileApiConfig,
  who: Identity,
  base: { generation: string; revision: number },
  state: unknown,
  onSent: () => void,
): Promise<WriteResult> {
  const answer = await callRpc(
    config,
    'save_financial_profile',
    {
      p_user_id: who.userId,
      p_session_id: who.sessionId,
      p_generation: base.generation,
      p_expected_revision: base.revision,
      p_state: state,
    },
    onSent,
  );
  const result = classifySave(answer, config.rollbackEvidence);
  // The new revision is always the base + 1; anything else is not a well-formed answer.
  if (result.outcome === 'committed' && result.revision !== base.revision + 1)
    return { outcome: 'unknown' };
  return result;
}

export async function resetProfile(
  config: ProfileApiConfig,
  who: Identity,
  generation: string,
  onSent: () => void,
): Promise<WriteResult> {
  const answer = await callRpc(
    config,
    'reset_financial_profile',
    { p_user_id: who.userId, p_session_id: who.sessionId, p_generation: generation },
    onSent,
  );
  const result = classifyReset(answer, config.rollbackEvidence);
  // A reset always starts a new generation; an answer naming the requested one is not well-formed.
  if (result.outcome === 'committed' && result.generation === generation)
    return { outcome: 'unknown' };
  return result;
}
