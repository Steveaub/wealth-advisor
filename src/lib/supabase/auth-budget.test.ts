import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_DEADLINE_MS,
  AUTH_REQUEST_ATTEMPT_MS,
  AUTH_TOKEN_ATTEMPT_MS,
  REFRESH_REQUESTS_PER_PHASE,
  createAuthPhase,
} from './auth-budget';
import { BUDGET_STATUS, classifyAuthError, isServiceFailure } from './auth-outcome';

const AUTH = 'http://127.0.0.1:54321/auth/v1';
const REFRESH = `${AUTH}/token?grant_type=refresh_token`;

/** A fetch that never answers until its signal aborts, like a hung Auth server. */
function hangingFetch() {
  const calls: string[] = [];
  const fn = vi.fn(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        calls.push(String(input));
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      }),
  );
  vi.stubGlobal('fetch', fn);
  return calls;
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Settles `p` while advancing fake time, and reports how long that took. */
async function timed<T>(p: Promise<T>) {
  const start = Date.now();
  let settled: { value?: T; error?: unknown } | undefined;
  p.then(
    (value) => (settled = { value }),
    (error) => (settled = { error }),
  );
  while (!settled) await vi.advanceTimersByTimeAsync(50);
  return { ...settled, ms: Date.now() - start };
}

describe('auth budget: per-attempt timeouts', () => {
  it('a token request is aborted after 6 s, any other Auth request after 3 s', async () => {
    hangingFetch();
    const token = await timed(createAuthPhase().fetch(REFRESH, { method: 'POST' }));
    expect(token.error).toBeDefined();
    expect(token.ms).toBeGreaterThanOrEqual(AUTH_TOKEN_ATTEMPT_MS);
    expect(token.ms).toBeLessThan(AUTH_TOKEN_ATTEMPT_MS + 100);

    const user = await timed(createAuthPhase().fetch(`${AUTH}/user`));
    expect(user.error).toBeDefined();
    expect(user.ms).toBeGreaterThanOrEqual(AUTH_REQUEST_ATTEMPT_MS);
    expect(user.ms).toBeLessThan(AUTH_REQUEST_ATTEMPT_MS + 100);
  });

  it('an attempt never outlives the phase deadline', async () => {
    hangingFetch();
    const phase = createAuthPhase({ deadlineMs: 2_000 });
    const token = await timed(phase.fetch(REFRESH, { method: 'POST' }));
    expect(token.ms).toBeGreaterThanOrEqual(2_000);
    expect(token.ms).toBeLessThan(2_100);
  });

  it("the caller's own abort signal still applies", async () => {
    hangingFetch();
    const caller = new AbortController();
    const pending = timed(createAuthPhase().fetch(`${AUTH}/user`, { signal: caller.signal }));
    caller.abort();
    expect((await pending).ms).toBeLessThan(100);
  });
});

describe('auth budget: one retry budget for the SDK and the app (T-B6)', () => {
  it(`sends at most ${REFRESH_REQUESTS_PER_PHASE} refresh requests per phase, then answers without the network`, async () => {
    const calls = hangingFetch();
    // A long phase, so the cap (not the 8 s deadline) is what stops the third request.
    const phase = createAuthPhase({ deadlineMs: 60_000 });
    await timed(phase.fetch(REFRESH, { method: 'POST' }));
    await timed(phase.fetch(REFRESH, { method: 'POST' }));
    const third = await phase.fetch(REFRESH, { method: 'POST' });
    expect(calls).toHaveLength(REFRESH_REQUESTS_PER_PHASE);
    expect(phase.refreshRequests()).toBe(REFRESH_REQUESTS_PER_PHASE);
    expect(third.status).toBe(BUDGET_STATUS);
    // The first two attempts timed out, so the refusal names that.
    expect(await third.json()).toMatchObject({ error_code: 'auth_attempt_timeout' });
  });

  it('other Auth calls and other grants are not counted as refreshes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    const phase = createAuthPhase();
    await phase.fetch(`${AUTH}/user`);
    await phase.fetch(`${AUTH}/token?grant_type=password`, { method: 'POST' });
    expect(phase.refreshRequests()).toBe(0);
  });

  it('after the deadline no request reaches the network', async () => {
    const calls = hangingFetch();
    const phase = createAuthPhase();
    await vi.advanceTimersByTimeAsync(AUTH_DEADLINE_MS);
    const late = await phase.fetch(`${AUTH}/user`);
    expect(calls).toEqual([]);
    expect(late.status).toBe(BUDGET_STATUS);
    expect(await late.json()).toMatchObject({ error_code: 'auth_deadline' });
  });

  it('after end() no request reaches the network', async () => {
    const calls = hangingFetch();
    const phase = createAuthPhase();
    phase.end();
    expect((await phase.fetch(REFRESH, { method: 'POST' })).status).toBe(BUDGET_STATUS);
    expect(calls).toEqual([]);
  });
});

describe('auth budget: spent() means terminal exhaustion only (PR #87 correction)', () => {
  it('an attempt that merely timed out does not spend the budget', async () => {
    hangingFetch();
    const phase = createAuthPhase();
    await timed(phase.fetch(REFRESH, { method: 'POST' }).catch(() => undefined));
    expect(phase.spent()).toBe(false);
  });
  it('a budget answer spends it', async () => {
    hangingFetch();
    const phase = createAuthPhase({ deadlineMs: 60_000 });
    await timed(phase.fetch(REFRESH, { method: 'POST' }).catch(() => undefined));
    await timed(phase.fetch(REFRESH, { method: 'POST' }).catch(() => undefined));
    expect(phase.spent()).toBe(false);
    await phase.fetch(REFRESH, { method: 'POST' }); // the third: answered by the budget
    expect(phase.spent()).toBe(true);
  });
  it('the overall deadline spends it', async () => {
    const phase = createAuthPhase();
    await timed(phase.within(() => new Promise<never>(() => {})));
    expect(phase.spent()).toBe(true);
  });
});

describe('auth budget: run()', () => {
  it('answers unavailable (auth_deadline) at the deadline when the work hangs', async () => {
    const phase = createAuthPhase();
    const result = await timed(phase.run(() => new Promise<never>(() => {})));
    expect(result.value).toEqual({ kind: 'unavailable', reason: 'auth_deadline' });
    expect(result.ms).toBeGreaterThanOrEqual(AUTH_DEADLINE_MS);
    expect(result.ms).toBeLessThan(AUTH_DEADLINE_MS + 100);
  });

  it('names an attempt timeout that the library reported as a generic fetch failure', async () => {
    hangingFetch();
    const phase = createAuthPhase();
    const result = await timed(
      phase.run(async () => {
        await phase.fetch(`${AUTH}/user`).catch(() => undefined);
        return { kind: 'unavailable' as const, reason: 'auth_unreachable' as const };
      }),
    );
    expect(result.value).toEqual({ kind: 'unavailable', reason: 'auth_attempt_timeout' });
  });

  it('passes signed_in and signed_out through unchanged and ends the phase', async () => {
    const calls = hangingFetch();
    const phase = createAuthPhase();
    expect(await phase.run(async () => ({ kind: 'signed_out' as const }))).toEqual({
      kind: 'signed_out',
    });
    expect((await phase.fetch(`${AUTH}/user`)).status).toBe(BUDGET_STATUS);
    expect(calls).toEqual([]);
  });
});

describe('budget answers are never a sign-out', () => {
  const budgetError = (code: string) => ({ name: 'AuthApiError', status: BUDGET_STATUS, code });
  it.each(['auth_attempt_timeout', 'auth_deadline', 'auth_unreachable'])(
    '%s classifies as unavailable and as a service failure',
    (code) => {
      expect(classifyAuthError(budgetError(code))).toEqual({ kind: 'unavailable', reason: code });
      expect(isServiceFailure(budgetError(code))).toBe(true);
    },
  );
  it('a real 408 from Auth with any other code stays unavailable, not a sign-out', () => {
    expect(classifyAuthError(budgetError('request_timeout'))).toEqual({
      kind: 'unavailable',
      reason: 'unexpected',
    });
  });
});
