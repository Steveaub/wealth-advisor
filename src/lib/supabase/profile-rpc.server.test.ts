import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RPC_TIMEOUT_MS,
  ROLLBACK_ALLOW_LIST,
  classifyRead,
  classifyReset,
  classifySave,
  readProfile,
  resetProfile,
  saveProfile,
  type RpcAnswer,
} from './profile-rpc.server';
import { redirectingFetch } from '@/test/redirecting-fetch';

const JSON_TYPE = 'application/json; charset=utf-8';
const GEN = '0b6c6f7e-3f4a-4d55-9c1e-2a7b8c9d0e1f';
const answered = (status: number, body: unknown, contentType = JSON_TYPE): RpcAnswer => ({
  kind: 'answered',
  status,
  contentType,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const pgError = (code: string) => ({ code, message: 'fictional', details: null, hint: null });

describe('write outcome classification: every §2.5 row (T-O1)', () => {
  type Row = [string, RpcAnswer, string, string?];
  const save: Row[] = [
    ['ok row', answered(200, [{ status: 'ok', revision: 4 }]), 'committed'],
    [
      'conflict row',
      answered(200, [{ status: 'conflict', revision: null }]),
      'not_committed',
      'conflict',
    ],
    [
      'session_inactive row',
      answered(200, [{ status: 'session_inactive', revision: null }]),
      'not_committed',
      'session_inactive',
    ],
    ...Object.entries(ROLLBACK_ALLOW_LIST).map(([code, status]): Row => [
      `allow-listed ${code} at ${status}`,
      answered(status, pgError(code)),
      'not_committed',
      'rolled_back',
    ]),
    ['allow-listed code with a mismatched status', answered(502, pgError('57014')), 'unknown'],
    [
      'allow-listed code, not JSON content type',
      answered(500, pgError('57014'), 'text/plain'),
      'unknown',
    ],
    [
      'allow-listed code with an extra field',
      answered(500, { ...pgError('57014'), extra: 1 }),
      'unknown',
    ],
    [
      'allow-listed code with a missing field',
      answered(500, { code: '57014', message: 'x' }),
      'unknown',
    ],
    ['42501 (no reproducible evidence)', answered(403, pgError('42501')), 'unknown'],
    ['40001', answered(500, pgError('40001')), 'unknown'],
    ['40P01', answered(500, pgError('40P01')), 'unknown'],
    ['P0001', answered(400, pgError('P0001')), 'unknown'],
    ['PGRST003', answered(504, pgError('PGRST003')), 'unknown'],
    ['08006', answered(503, pgError('08006')), 'unknown'],
    ['57P01', answered(503, pgError('57P01')), 'unknown'],
    ['XX000', answered(500, pgError('XX000')), 'unknown'],
    ['HTML 502', answered(502, '<html>Bad gateway</html>', 'text/html'), 'unknown'],
    ['text 504', answered(504, 'upstream timeout', 'text/plain'), 'unknown'],
    ['empty body 200', answered(200, ''), 'unknown'],
    ['zero rows', answered(200, []), 'unknown'],
    [
      'two rows',
      answered(200, [
        { status: 'ok', revision: 4 },
        { status: 'ok', revision: 5 },
      ]),
      'unknown',
    ],
    ['unknown status value', answered(200, [{ status: 'maybe', revision: null }]), 'unknown'],
    [
      'ok row with an unsafe revision',
      answered(200, [{ status: 'ok', revision: 2 ** 60 }]),
      'unknown',
    ],
    [
      'ok row with an extra column',
      answered(200, [{ status: 'ok', revision: 4, x: 1 }]),
      'unknown',
    ],
    [
      '2xx that is not JSON',
      answered(200, '[{"status":"ok","revision":4}]', 'text/plain'),
      'unknown',
    ],
    ['abort, network error or reset', { kind: 'failed' }, 'unknown'],
  ];
  it.each(save)('save, evidence on: %s', (_, answer, outcome, reason) => {
    const result = classifySave(answer, true);
    expect(result.outcome).toBe(outcome);
    if (reason) expect(result).toMatchObject({ reason });
  });
  it.each(save)(
    'save, evidence off: %s (every database error is unknown)',
    (_, answer, outcome, reason) => {
      const result = classifySave(answer, false);
      expect(result.outcome).toBe(reason === 'rolled_back' ? 'unknown' : outcome);
    },
  );

  it('reset rows', () => {
    expect(
      classifyReset(answered(200, [{ status: 'ok', generation: GEN, revision: 3 }]), true),
    ).toEqual({
      outcome: 'committed',
      generation: GEN,
      revision: 3,
    });
    expect(
      classifyReset(
        answered(200, [{ status: 'conflict', generation: null, revision: null }]),
        true,
      ),
    ).toEqual({ outcome: 'not_committed', reason: 'conflict' });
    expect(
      classifyReset(answered(200, [{ status: 'ok', generation: 'x', revision: 3 }]), true),
    ).toEqual({
      outcome: 'unknown',
    });
    expect(classifyReset(answered(500, pgError('55P03')), true)).toEqual({
      outcome: 'not_committed',
      reason: 'rolled_back',
    });
  });

  it('the allow-list holds only codes T-O6 reproduces; 42501 was removed', () => {
    expect(Object.keys(ROLLBACK_ALLOW_LIST).sort()).toEqual([
      '22023',
      '22P02',
      '23514',
      '55P03',
      '57014',
    ]);
  });
});

describe('read classification', () => {
  it.each([
    ['ok', answered(200, [{ status: 'ok', generation: GEN, revision: 1, state: {} }]), 'ok'],
    [
      'session_inactive',
      answered(200, [
        { status: 'session_inactive', generation: null, revision: null, state: null },
      ]),
      'session_inactive',
    ],
    [
      'revision 0',
      answered(200, [{ status: 'ok', generation: GEN, revision: 0, state: {} }]),
      'unavailable',
    ],
    ['database error', answered(500, pgError('57014')), 'unavailable'],
    ['gateway HTML', answered(502, '<html/>', 'text/html'), 'unavailable'],
    ['failed', { kind: 'failed' } as RpcAnswer, 'unavailable'],
  ])('%s', (_, answer, kind) => expect(classifyRead(answer).kind).toBe(kind));
});

describe('the RPC client (T-O2, T-O3)', () => {
  const config = {
    url: 'http://127.0.0.1:54321',
    secretKey: 'sb_secret_fictional',
    rollbackEvidence: true,
  };
  const who = { userId: '11111111-1111-4111-8111-111111111111', sessionId: GEN };
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a request that never answers is aborted at 4 s and classified unknown (T-O2)', async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        calls.push(init);
        return new Promise((_, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        );
      }),
    );
    let sent = false;
    const pending = saveProfile(
      config,
      who,
      { generation: GEN, revision: 3 },
      {},
      () => (sent = true),
    );
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS - 1);
    expect(sent).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ outcome: 'unknown' });
    expect(calls).toHaveLength(1); // never retried
  });

  it('a response lost after the database committed is unknown (T-O3)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        // The stub "commits", then the connection drops before the answer arrives.
        throw new TypeError('socket hang up');
      }),
    );
    expect(await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () => {})).toEqual({
      outcome: 'unknown',
    });
  });

  it('a committed answer whose revision is not base + 1 is not well-formed: unknown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('[{"status":"ok","revision":9}]', {
            headers: { 'content-type': JSON_TYPE },
          }),
      ),
    );
    expect(await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () => {})).toEqual({
      outcome: 'unknown',
    });
  });

  const answering = (body: unknown) =>
    vi.fn(
      async () => new Response(JSON.stringify(body), { headers: { 'content-type': JSON_TYPE } }),
    );
  const NEW_GEN = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

  it('a valid save is committed at base + 1', async () => {
    vi.stubGlobal('fetch', answering([{ status: 'ok', revision: 4 }]));
    expect(await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () => {})).toEqual({
      outcome: 'committed',
      revision: 4,
    });
  });

  it('a valid reset is committed with a new generation', async () => {
    vi.stubGlobal('fetch', answering([{ status: 'ok', generation: NEW_GEN, revision: 1 }]));
    expect(await resetProfile(config, who, GEN, () => {})).toEqual({
      outcome: 'committed',
      generation: NEW_GEN,
      revision: 1,
    });
  });

  it('a committed reset that names the requested generation is not well-formed: unknown', async () => {
    vi.stubGlobal('fetch', answering([{ status: 'ok', generation: GEN, revision: 1 }]));
    let sent = false;
    expect(await resetProfile(config, who, GEN, () => (sent = true))).toEqual({
      outcome: 'unknown',
    });
    expect(sent).toBe(true);
  });

  it('every request refuses redirects', async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        seen.push(init);
        return new Response('[]', { headers: { 'content-type': JSON_TYPE } });
      }),
    );
    await readProfile(config, who);
    await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () => {});
    await resetProfile(config, who, GEN, () => {});
    expect(seen.map((i) => i.redirect)).toEqual(['error', 'error', 'error']);
  });

  it('sends exactly one fixed RPC with identity only from the caller, and the key only as headers', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return new Response('[]', { headers: { 'content-type': JSON_TYPE } });
      }),
    );
    await readProfile(config, who);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('http://127.0.0.1:54321/rest/v1/rpc/get_financial_profile');
    expect(JSON.parse(String(seen[0].init.body))).toEqual({
      p_user_id: who.userId,
      p_session_id: who.sessionId,
    });
    expect(seen[0].url).not.toContain('sb_secret');
  });
});

describe('redirects are refused, never followed', () => {
  afterEach(() => vi.unstubAllGlobals());
  const who = { userId: '11111111-1111-4111-8111-111111111111', sessionId: GEN };
  const config = {
    url: 'http://127.0.0.1:54321',
    secretKey: 'sb_secret_fictional_redirect_check',
    rollbackEvidence: true,
  };

  it.each([301, 302, 303, 307, 308])(
    '%i: one request each, none to the destination; writes are unknown, reads unavailable',
    async (status) => {
      const stub = redirectingFetch(status);
      vi.stubGlobal('fetch', stub.fetch);
      const sent: string[] = [];
      expect(
        await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () =>
          sent.push('save'),
        ),
      ).toEqual({ outcome: 'unknown' });
      expect(await resetProfile(config, who, GEN, () => sent.push('reset'))).toEqual({
        outcome: 'unknown',
      });
      expect(await readProfile(config, who)).toEqual({ kind: 'unavailable' });
      expect(sent).toEqual(['save', 'reset']);
      expect(stub.requests.map((r) => r.url)).toEqual([
        'http://127.0.0.1:54321/rest/v1/rpc/save_financial_profile',
        'http://127.0.0.1:54321/rest/v1/rpc/reset_financial_profile',
        'http://127.0.0.1:54321/rest/v1/rpc/get_financial_profile',
      ]);
    },
  );
});
