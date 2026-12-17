import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyAppState } from '@/lib/state/contracts';
import { documentOfSize } from '@/lib/state/fixtures/representative-documents';
import { retirementAccepted } from '@/test/eval/starts';
import type { AuthOutcome } from '@/lib/supabase/auth-outcome';
import { redirectingFetch } from '@/test/redirecting-fetch';

/**
 * The profile API contract (S3.2b spec §2.6, T-H1/T-H2 and the unit rows of §8). The route runs
 * for real; authentication is the S2 typed outcome (stubbed here, exercised for real in the
 * Playwright suite) and the Data API is a stubbed fetch, so every answer class is reachable.
 */
const auth = vi.hoisted(() => ({
  outcome: null as unknown as AuthOutcome<Record<string, unknown>>,
  cleared: 0,
}));
vi.mock('@/lib/supabase/server', () => ({
  currentAuth: async () => auth.outcome,
  clearSessionCookies: async () => {
    auth.cleared++;
  },
}));
const { GET, PUT, DELETE, POST, PATCH } = await import('./route');
const { PROFILE_ERRORS } = await import('./messages');

const ORIGIN = 'http://127.0.0.1:3000';
const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const GEN = '33333333-3333-4333-8333-333333333333';
const NEW_GEN = '44444444-4444-4444-8444-444444444444';
const SECRET = 'sb_secret_fictional_key_value';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const signedIn = (amrAge = 60) =>
  ({
    kind: 'signed_in',
    claims: {
      sub: USER,
      session_id: SESSION,
      amr: [{ method: 'password', timestamp: nowSeconds() - amrAge }],
    },
  }) as AuthOutcome<Record<string, unknown>>;

let rpc: { url: string; body: Record<string, unknown> }[] = [];
type Db = (name: string) => Response | Promise<Response> | 'throw' | 'hang';
function database(handler: Db) {
  rpc = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      rpc.push({ url, body });
      const r = await handler(url.split('/rpc/')[1]);
      if (r === 'throw') throw new TypeError('connection reset');
      if (r === 'hang')
        return new Promise<Response>((_, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        );
      return r;
    }),
  );
}
const rows = (...r: unknown[]) =>
  new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } });
const pgError = (status: number, code: string) =>
  new Response(JSON.stringify({ code, message: 'fictional', details: null, hint: null }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function req(method: string, body?: unknown, headers: Record<string, string | null> = {}): Request {
  const text =
    body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const h = new Headers({ host: '127.0.0.1:3000' });
  if (method !== 'GET') {
    h.set('origin', ORIGIN);
    h.set('content-type', 'application/json; charset=utf-8');
  }
  for (const [k, v] of Object.entries(headers))
    if (v === null) h.delete(k);
    else h.set(k, v);
  return new Request(`${ORIGIN}/api/profile`, { method, headers: h, body: text });
}
const save = (state: unknown = retirementAccepted(), extra: Record<string, unknown> = {}) => ({
  generation: GEN,
  revision: 3,
  state,
  ...extra,
});
const handlers = { GET, PUT, DELETE } as const;
async function call(method: keyof typeof handlers, r: Request) {
  const res = await handlers[method](r);
  return { res, body: (await res.json()) as Record<string, unknown> };
}

let logs: string[] = [];
beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fictional');
  vi.stubEnv('SUPABASE_SECRET_KEY', SECRET);
  vi.stubEnv('PROFILE_ROLLBACK_EVIDENCE', 'on');
  vi.stubEnv('APP_ORIGIN', '');
  auth.outcome = signedIn();
  auth.cleared = 0;
  logs = [];
  vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
  database(() => rows());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every answer carries the fixed headers and only the contract's fields. */
function expectContract(
  res: Response,
  body: Record<string, unknown>,
  status: number,
  code: string | undefined,
  outcome: string | undefined,
  retryAfter: string | null = null,
) {
  expect(res.status).toBe(status);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('retry-after')).toBe(retryAfter);
  expect(body.code).toBe(code);
  expect(body.outcome).toBe(outcome);
  if (code) {
    expect(body.error).toBe(PROFILE_ERRORS[code as keyof typeof PROFILE_ERRORS]);
    const allowed = ['error', 'code', 'outcome', 'basedOn', 'recheckAfterMs'];
    for (const key of Object.keys(body)) expect(allowed).toContain(key);
  }
}

describe('GET', () => {
  it('200: the stored document after validation (T-P1 shape)', async () => {
    database(() => rows({ status: 'ok', generation: GEN, revision: 1, state: emptyAppState() }));
    const { res, body } = await call('GET', req('GET'));
    expectContract(res, body, 200, undefined, undefined);
    expect(body).toEqual({ generation: GEN, revision: 1, state: emptyAppState() });
    expect(rpc[0].body).toEqual({ p_user_id: USER, p_session_id: SESSION });
  });
  it.each([
    ['database error', () => pgError(500, '57014')],
    ['gateway HTML', () => new Response('<html/>', { status: 502 })],
    ['network failure', () => 'throw' as const],
    ['malformed row', () => rows({ status: 'ok', generation: GEN, revision: 0, state: {} })],
  ])('503 profile_unavailable on %s, no data', async (_, db) => {
    database(db);
    const { res, body } = await call('GET', req('GET'));
    expectContract(res, body, 503, 'profile_unavailable', undefined, '2');
    expect(body).not.toHaveProperty('state');
  });
  it('503 profile_unreadable on a stored document this version cannot open (D5)', async () => {
    database(() =>
      rows({
        status: 'ok',
        generation: GEN,
        revision: 2,
        state: { ...emptyAppState(), schemaVersion: 2 },
      }),
    );
    const { res, body } = await call('GET', req('GET'));
    expectContract(res, body, 503, 'profile_unreadable', undefined);
    expect(rpc).toHaveLength(1); // read only: the row is never rewritten
  });
  it('401 session_inactive clears cookies', async () => {
    database(() =>
      rows({ status: 'session_inactive', generation: null, revision: null, state: null }),
    );
    const { res, body } = await call('GET', req('GET'));
    expectContract(res, body, 401, 'session_inactive', undefined);
    expect(auth.cleared).toBe(1);
  });
});

describe('PUT', () => {
  it('200 committed: revision + 1, generation unchanged, the parsed document is sent (T-P2)', async () => {
    database(() => rows({ status: 'ok', revision: 4 }));
    const doc = retirementAccepted();
    const { res, body } = await call('PUT', req('PUT', save(doc)));
    expectContract(res, body, 200, undefined, 'committed');
    expect(body).toEqual({ outcome: 'committed', generation: GEN, revision: 4 });
    expect(rpc[0].body).toEqual({
      p_user_id: USER,
      p_session_id: SESSION,
      p_generation: GEN,
      p_expected_revision: 3,
      p_state: JSON.parse(JSON.stringify(doc)),
    });
  });
  it('a parsed state of exactly 512 KiB inside a body under 576 KiB is sent to the database', async () => {
    database(() => rows({ status: 'ok', revision: 4 }));
    const { res, body } = await call('PUT', req('PUT', save(documentOfSize(512 * 1024))));
    expectContract(res, body, 200, undefined, 'committed');
    expect(rpc).toHaveLength(1);
  });
  it('409 conflict', async () => {
    database(() => rows({ status: 'conflict', revision: null }));
    const { res, body } = await call('PUT', req('PUT', save()));
    expectContract(res, body, 409, 'conflict', 'not_committed');
    expect(auth.cleared).toBe(0);
  });
  it('401 session_inactive: not committed, cookies cleared', async () => {
    database(() => rows({ status: 'session_inactive', revision: null }));
    const { res, body } = await call('PUT', req('PUT', save()));
    expectContract(res, body, 401, 'session_inactive', 'not_committed');
    expect(auth.cleared).toBe(1);
  });
  it('503 write_rolled_back on an allow-listed error, only with rollback evidence on', async () => {
    database(() => pgError(500, '55P03'));
    let r = await call('PUT', req('PUT', save()));
    expectContract(r.res, r.body, 503, 'write_rolled_back', 'not_committed', '2');
    vi.stubEnv('PROFILE_ROLLBACK_EVIDENCE', '');
    r = await call('PUT', req('PUT', save()));
    expectContract(r.res, r.body, 503, 'outcome_unknown', 'unknown');
  });
  it('503 outcome_unknown carries basedOn and recheckAfterMs, never Retry-After (T-O2)', async () => {
    database(() => pgError(504, 'PGRST003'));
    const { res, body } = await call('PUT', req('PUT', save()));
    expectContract(res, body, 503, 'outcome_unknown', 'unknown');
    expect(body.basedOn).toEqual({ generation: GEN, revision: 3 });
    expect(body.recheckAfterMs).toBe(15_000);
    expect(rpc).toHaveLength(1); // the server never retries a write
  });
  it('a client timeout is outcome_unknown at 4 s (T-O2)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    database(() => 'hang');
    const pending = call('PUT', req('PUT', save()));
    await vi.advanceTimersByTimeAsync(4_000);
    const { res, body } = await pending;
    expectContract(res, body, 503, 'outcome_unknown', 'unknown');
  });

  describe('refused before any database call', () => {
    const refusals: [string, () => Request, number, string][] = [
      ['missing Origin (T-A4)', () => req('PUT', save(), { origin: null }), 403, 'origin_refused'],
      [
        'foreign Origin (T-A4)',
        () => req('PUT', save(), { origin: 'https://evil.test' }),
        403,
        'origin_refused',
      ],
      [
        'wrong content type (T-V8)',
        () => req('PUT', save(), { 'content-type': 'text/plain' }),
        415,
        'json_required',
      ],
      [
        'declared body over 576 KiB (T-V6)',
        () => req('PUT', save(), { 'content-length': String(576 * 1024 + 1) }),
        413,
        'too_large',
      ],
      [
        'streamed body over 576 KiB (T-V6)',
        () => req('PUT', `{"x":"${'y'.repeat(577 * 1024)}"}`, { 'content-length': null }),
        413,
        'too_large',
      ],
      [
        'parsed state one byte over 512 KiB (T-V6)',
        () => req('PUT', save(documentOfSize(512 * 1024 + 1))),
        413,
        'too_large',
      ],
      ['malformed JSON (T-V1)', () => req('PUT', '{"generation":'), 400, 'invalid_request'],
      [
        'extra envelope key: user_id (T-A5)',
        () => req('PUT', save(undefined, { user_id: USER })),
        400,
        'invalid_request',
      ],
      [
        'extra envelope key: session_id (T-A5)',
        () => req('PUT', save(undefined, { session_id: SESSION })),
        400,
        'invalid_request',
      ],
      [
        'non-UUID generation (T-V1)',
        () => req('PUT', save(undefined, { generation: 'g1' })),
        400,
        'invalid_request',
      ],
      [
        'revision 0 (T-V1)',
        () => req('PUT', save(undefined, { revision: 0 })),
        400,
        'invalid_request',
      ],
      [
        'revision 1.5 (T-V1)',
        () => req('PUT', save(undefined, { revision: 1.5 })),
        400,
        'invalid_request',
      ],
      [
        'unsafe revision (T-V1)',
        () => req('PUT', save(undefined, { revision: 2 ** 53 })),
        400,
        'invalid_request',
      ],
      [
        'revision as a string (T-V1)',
        () => req('PUT', save(undefined, { revision: '3' })),
        400,
        'invalid_request',
      ],
      ['empty body', () => req('PUT', ''), 400, 'invalid_request'],
      [
        'schemaVersion 2 (T-V2)',
        () => req('PUT', save({ ...emptyAppState(), schemaVersion: 2 })),
        422,
        'unsupported_schema',
      ],
      [
        'unknown state key (T-V3)',
        () => req('PUT', save({ ...emptyAppState(), extra: 1 })),
        422,
        'invalid_document',
      ],
      [
        'provider-verified progress (T-V4)',
        () => {
          const doc = retirementAccepted();
          return req(
            'PUT',
            save({
              ...doc,
              progress: [
                {
                  id: 'p',
                  actionId: doc.actions[0].id,
                  at: '2026-11-02T12:00:00.000Z',
                  kind: 'started',
                  provenance: 'provider_verified',
                  aheadOfPlan: false,
                },
              ],
            }),
          );
        },
        422,
        'provider_facts',
      ],
      [
        'SSN-shaped text (T-V5)',
        () =>
          req(
            'PUT',
            save({ ...emptyAppState(), turns: [{ role: 'user', text: 'ssn 123-45-6789' }] }),
          ),
        422,
        'sensitive_content',
      ],
    ];
    it.each(refusals)('%s', async (_, build, status, code) => {
      const { res, body } = await call('PUT', build());
      expectContract(res, body, status, code, 'not_committed');
      expect(rpc).toHaveLength(0);
    });
    it('sensitive content is never logged (T-L1)', async () => {
      await call(
        'PUT',
        req(
          'PUT',
          save({ ...emptyAppState(), turns: [{ role: 'user', text: 'ssn 123-45-6789' }] }),
        ),
      );
      expect(logs.join('\n')).not.toContain('123-45-6789');
    });
  });
});

describe('DELETE', () => {
  it('200 committed: a new generation (T-P3)', async () => {
    database(() => rows({ status: 'ok', generation: NEW_GEN, revision: 5 }));
    const { res, body } = await call('DELETE', req('DELETE', { generation: GEN }));
    expectContract(res, body, 200, undefined, 'committed');
    expect(body).toEqual({ outcome: 'committed', generation: NEW_GEN, revision: 5 });
    expect(rpc[0].body).toEqual({ p_user_id: USER, p_session_id: SESSION, p_generation: GEN });
  });
  it('a committed answer that keeps the requested generation is outcome_unknown, never 200', async () => {
    database(() => rows({ status: 'ok', generation: GEN, revision: 1 }));
    const { res, body } = await call('DELETE', req('DELETE', { generation: GEN }));
    expectContract(res, body, 503, 'outcome_unknown', 'unknown');
    expect(body.basedOn).toEqual({ generation: GEN });
    expect(rpc).toHaveLength(1);
  });
  it('403 reauthenticate when the last sign-in is older than 10 minutes, before any RPC (T-A6)', async () => {
    auth.outcome = signedIn(11 * 60);
    const { res, body } = await call('DELETE', req('DELETE', { generation: GEN }));
    expectContract(res, body, 403, 'reauthenticate', 'not_committed');
    expect(rpc).toHaveLength(0);
  });
  it('409 conflict on a stale generation (T-C3 shape)', async () => {
    database(() => rows({ status: 'conflict', generation: null, revision: null }));
    const { res, body } = await call('DELETE', req('DELETE', { generation: GEN }));
    expectContract(res, body, 409, 'conflict', 'not_committed');
  });
  it('an unknown reset is never repeated, and names the generation it was based on (T-O5)', async () => {
    database(() => 'throw');
    const { res, body } = await call('DELETE', req('DELETE', { generation: GEN }));
    expectContract(res, body, 503, 'outcome_unknown', 'unknown');
    expect(body.basedOn).toEqual({ generation: GEN });
    expect(rpc).toHaveLength(1);
  });
  it.each([
    [
      'declared body over 1 KiB (T-V6)',
      () => req('DELETE', { generation: GEN }, { 'content-length': '1025' }),
      413,
      'too_large',
    ],
    [
      'streamed body over 1 KiB (T-V6)',
      () => req('DELETE', { generation: GEN, pad: 'x'.repeat(1100) }, { 'content-length': null }),
      413,
      'too_large',
    ],
    ['extra key', () => req('DELETE', { generation: GEN, revision: 1 }), 400, 'invalid_request'],
    [
      'foreign Origin',
      () => req('DELETE', { generation: GEN }, { origin: 'https://evil.test' }),
      403,
      'origin_refused',
    ],
  ])('%s', async (_, build, status, code) => {
    const { res, body } = await call('DELETE', build());
    expectContract(res, body, status, code, 'not_committed');
    expect(rpc).toHaveLength(0);
  });
});

describe('a redirecting Data API', () => {
  it.each([302, 307, 308])(
    '%i: PUT and DELETE are outcome_unknown, GET profile_unavailable; one request each, none followed',
    async (status) => {
      const stub = redirectingFetch(status);
      vi.stubGlobal('fetch', stub.fetch);
      let r = await call('PUT', req('PUT', save()));
      expectContract(r.res, r.body, 503, 'outcome_unknown', 'unknown');
      expect(r.body.basedOn).toEqual({ generation: GEN, revision: 3 });
      r = await call('DELETE', req('DELETE', { generation: GEN }));
      expectContract(r.res, r.body, 503, 'outcome_unknown', 'unknown');
      r = await call('GET', req('GET'));
      expectContract(r.res, r.body, 503, 'profile_unavailable', undefined, '2');
      expect(stub.requests).toHaveLength(3);
      expect(stub.requests.every((q) => q.url.startsWith('http://127.0.0.1:54321/'))).toBe(true);
      expect(logs.join('\n')).not.toContain('sb_secret');
    },
  );
});

describe('authentication and configuration for every method (T-A1, T-H2)', () => {
  const requests = {
    GET: () => req('GET'),
    PUT: () => req('PUT', save()),
    DELETE: () => req('DELETE', { generation: GEN }),
  };
  const outcomeFor = (m: string) => (m === 'GET' ? undefined : 'not_committed');
  it.each(Object.keys(requests))('%s: signed out gives 401 sign_in_required', async (m) => {
    auth.outcome = { kind: 'signed_out', reason: 'no_session' } as AuthOutcome<
      Record<string, unknown>
    >;
    const { res, body } = await call(m as 'GET', requests[m as 'GET']());
    expectContract(res, body, 401, 'sign_in_required', outcomeFor(m));
    expect(rpc).toHaveLength(0);
  });
  it.each(Object.keys(requests))(
    '%s: Auth unavailable gives 503 auth_unavailable, cookies kept',
    async (m) => {
      auth.outcome = { kind: 'unavailable', reason: 'auth_deadline' } as AuthOutcome<
        Record<string, unknown>
      >;
      const { res, body } = await call(m as 'GET', requests[m as 'GET']());
      expectContract(res, body, 503, 'auth_unavailable', outcomeFor(m), '2');
      expect(auth.cleared).toBe(0);
      expect(rpc).toHaveLength(0);
    },
  );
  it.each(Object.keys(requests))('%s: a token without a UUID session_id gives 401', async (m) => {
    auth.outcome = { kind: 'signed_in', claims: { sub: USER } } as AuthOutcome<
      Record<string, unknown>
    >;
    const { res, body } = await call(m as 'GET', requests[m as 'GET']());
    expectContract(res, body, 401, 'sign_in_required', outcomeFor(m));
    expect(rpc).toHaveLength(0);
  });
  it.each(
    Object.keys(requests).flatMap((m) => [
      [m, undefined],
      [m, 'sb_publishable_wrong_kind'],
      [m, 'not-a-key'],
    ]),
  )(
    '%s with SUPABASE_SECRET_KEY=%s: 503 profile_unconfigured, no Auth or database call',
    async (m, key) => {
      vi.stubEnv('SUPABASE_SECRET_KEY', key as string);
      let authCalled = false;
      auth.outcome = new Proxy({} as AuthOutcome<Record<string, unknown>>, {
        get: () => {
          authCalled = true;
          return undefined;
        },
      });
      const { res, body } = await call(m as 'GET', requests[m as 'GET']());
      expectContract(res, body, 503, 'profile_unconfigured', outcomeFor(m));
      expect(authCalled).toBe(false);
      expect(rpc).toHaveLength(0);
      expect(logs.join('\n')).not.toContain(String(key));
    },
  );
});

describe('unexpected exceptions (T-O4)', () => {
  it('thrown before the RPC was sent: request_failed, not committed', async () => {
    auth.outcome = null as unknown as AuthOutcome<Record<string, unknown>>; // currentAuth "returns" junk
    const { res, body } = await call('PUT', req('PUT', save()));
    expectContract(res, body, 503, 'request_failed', 'not_committed', '2');
    expect(rpc).toHaveLength(0);
  });
  it('thrown after the RPC was sent: outcome_unknown', async () => {
    database(
      () =>
        new Response('[{"status":"ok","revision":4}]', {
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.spyOn(Response, 'json').mockImplementationOnce(() => {
      throw new Error('fictional failure while answering');
    });
    const { res, body } = await call('PUT', req('PUT', save()));
    expectContract(res, body, 503, 'outcome_unknown', 'unknown');
  });
});

describe('other methods and logging', () => {
  it.each([
    ['POST', POST],
    ['PATCH', PATCH],
  ])('%s: 405 with Allow', async (_, handler) => {
    const res = handler();
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, PUT, DELETE');
    expect(await res.json()).toEqual({ error: 'Method not allowed.', code: 'method_not_allowed' });
  });
  it('logs only method, status, code, outcome and a request id (T-L1)', async () => {
    database(() => rows({ status: 'ok', revision: 4 }));
    const doc = retirementAccepted();
    await call('PUT', req('PUT', save(doc)));
    const line = JSON.parse(logs.find((l) => l.includes('profile_api'))!) as Record<
      string,
      unknown
    >;
    expect(Object.keys(line).sort()).toEqual([
      'code',
      'event',
      'id',
      'method',
      'outcome',
      'status',
    ]);
    const all = logs.join('\n');
    for (const secret of [USER, SESSION, GEN, SECRET, JSON.stringify(doc.ledger[0].value)])
      expect(all).not.toContain(secret);
  });
});
