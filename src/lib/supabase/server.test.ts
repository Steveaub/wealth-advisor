import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S3.2b-1 review regression (PR #87): every cookie-backed, detached and staged Auth operation in
 * server actions runs inside one budget phase with its deadline enforced, budget exhaustion never
 * clears this browser's session cookies, and late results never publish cookies or reach a
 * session commit. The real @supabase/ssr + auth-js code runs; Auth answers are stubbed via fetch
 * and the request's cookie jar is in memory.
 */
const jar = new Map<string, string>();
const writes: [string, string][] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      writes.push([name, value]);
      if (value) jar.set(name, value);
      else jar.delete(name);
    },
  }),
  headers: async () => new Headers({ host: '127.0.0.1:3000' }),
}));

const {
  AuthUnavailableError,
  clearSessionCookies,
  currentAccessToken,
  stageSession,
  withDetachedAuth,
  withSessionClient,
} = await import('./server');

const COOKIE = 'sb-127-auth-token';
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);
const jwt = (exp: number) =>
  `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1', exp, session_id: 's1' })}.sig`;
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refreshed = () =>
  answer(200, {
    access_token: jwt(now() + 3600),
    refresh_token: 'fictional-refresh-2',
    expires_in: 3600,
    expires_at: now() + 3600,
    token_type: 'bearer',
    user: { id: 'user-1', aud: 'authenticated' },
  });

/** This browser holds a fictional session whose access token has expired. */
function expiredSessionCookie() {
  jar.set(
    COOKIE,
    `base64-${b64({
      access_token: jwt(now() - 60),
      refresh_token: 'fictional-refresh',
      expires_at: now() - 60,
      expires_in: 3600,
      token_type: 'bearer',
      user: { id: 'user-1', aud: 'authenticated' },
    })}`,
  );
  return jar.get(COOKIE);
}

/** Routes stubbed Auth calls; a handler returning undefined hangs until the budget aborts it. */
function stubAuth(route: (url: string) => (() => Response) | undefined) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      const handler = route(url);
      if (handler) return Promise.resolve(handler());
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }),
      );
    }),
  );
  return calls;
}
const refreshCalls = (calls: string[]) => calls.filter((u) => u.includes('refresh_token'));

/** Settles `p` while advancing fake time; reports the outcome and how long it took. */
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

beforeEach(() => {
  jar.clear();
  writes.length = 0;
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fictional');
  vi.stubEnv('APP_ORIGIN', '');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('cookie-backed operations (withSessionClient)', () => {
  it('a hung refresh: returns within the budget, reports unavailable, and keeps the cookies', async () => {
    const before = expiredSessionCookie();
    const calls = stubAuth(() => undefined);
    const result = await timed(currentAccessToken());
    expect(result.error).toBeInstanceOf(AuthUnavailableError);
    expect(result.ms).toBeLessThanOrEqual(8_500);
    // The defect: auth-js gives up on the refresh and removes the session; that removal is
    // never applied, because it is not Auth's answer.
    expect(writes).toEqual([]);
    expect(jar.get(COOKIE)).toBe(before);
    expect(refreshCalls(calls).length).toBeLessThanOrEqual(2);
    // Nothing more is sent after the phase ended.
    const sent = calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(sent);
  });

  it('repeated 5xx: at most two refresh requests, and the cookies are kept', async () => {
    const before = expiredSessionCookie();
    const calls = stubAuth((url) =>
      url.includes('refresh_token') ? () => answer(500, { code: 'unexpected_failure' }) : undefined,
    );
    const result = await timed(currentAccessToken());
    expect(result.error).toBeInstanceOf(AuthUnavailableError);
    expect(refreshCalls(calls)).toHaveLength(2);
    expect(jar.get(COOKIE)).toBe(before);
    expect(writes).toEqual([]);
  });

  it('a same-session 409 on refresh never clears the cookies', async () => {
    const before = expiredSessionCookie();
    stubAuth((url) =>
      url.includes('refresh_token')
        ? () => answer(409, { code: 'conflict', message: 'Too many concurrent token refreshes' })
        : undefined,
    );
    await timed(currentAccessToken().catch(() => null));
    expect(jar.get(COOKIE)).toBe(before);
    expect(writes).toEqual([]);
  });

  it('a successful refresh writes the rotated session', async () => {
    expiredSessionCookie();
    stubAuth((url) => (url.includes('refresh_token') ? refreshed : undefined));
    const result = await timed(currentAccessToken());
    expect(typeof result.value).toBe('string');
    expect(writes.some(([name, value]) => name.startsWith(COOKIE) && value)).toBe(true);
    expect(jar.get(COOKIE)).toContain('base64-');
    expect(Buffer.from(jar.get(COOKIE)!.slice(7), 'base64url').toString()).toContain(
      'fictional-refresh-2',
    );
  });

  it('work still running at the deadline is abandoned: done=false, no cookie writes', async () => {
    const before = expiredSessionCookie();
    stubAuth((url) => (url.includes('refresh_token') ? refreshed : undefined));
    const result = await timed(
      withSessionClient(async (supabase) => {
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        // Too late: by now the phase has ended, so this cannot refresh or write anything.
        return supabase.auth.getSession();
      }),
    );
    expect(result.value).toEqual({ done: false });
    expect(result.ms).toBeLessThanOrEqual(8_100);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes).toEqual([]);
    expect(jar.get(COOKIE)).toBe(before);
  });

  it('a library-initiated removal is never applied implicitly (sign-out clears explicitly)', async () => {
    const before = expiredSessionCookie();
    stubAuth((url) =>
      url.includes('refresh_token')
        ? refreshed
        : url.includes('/logout')
          ? () => new Response(null, { status: 204 })
          : undefined,
    );
    const result = await timed(
      withSessionClient((supabase) => supabase.auth.signOut({ scope: 'local' })),
    );
    expect(result.value).toMatchObject({ done: true, value: { error: null } });
    // The buffer only removed the session: not applied here. The signOut action calls
    // clearSessionCookies() itself, whatever the provider answered.
    expect(writes).toEqual([]);
    expect(jar.get(COOKIE)).toBe(before);
  });
});

/** The session stored in this browser's cookie, decoded. */
const storedSession = () =>
  JSON.parse(Buffer.from(jar.get(COOKIE)!.slice('base64-'.length), 'base64url').toString()) as {
    access_token: string;
    refresh_token: string;
  };

describe('refresh outcomes and cookies, together (PR #87 correction)', () => {
  it('first attempt succeeds: the replacement session is stored', async () => {
    expiredSessionCookie();
    const calls = stubAuth((url) => (url.includes('refresh_token') ? refreshed : undefined));
    const result = await timed(currentAccessToken());
    expect(refreshCalls(calls)).toHaveLength(1);
    expect(storedSession().refresh_token).toBe('fictional-refresh-2');
    expect(storedSession().access_token).toBe(result.value);
  });

  it('first attempt times out, second succeeds within the deadline: the recovered session is stored', async () => {
    const before = expiredSessionCookie();
    let attempt = 0;
    const calls = stubAuth((url) =>
      url.includes('refresh_token') ? (++attempt === 1 ? undefined : refreshed) : undefined,
    );
    const result = await timed(currentAccessToken());
    // The 6 s attempt timeout, auth-js's 200 ms backoff, then Auth's answer: inside 8 s.
    expect(result.ms).toBeGreaterThanOrEqual(6_000);
    expect(result.ms).toBeLessThan(8_000);
    expect(refreshCalls(calls)).toHaveLength(2);
    // Auth rotated the refresh token: the browser must now hold the recovered session, or its
    // next request would present the superseded token.
    expect(jar.get(COOKIE)).not.toBe(before);
    expect(storedSession().refresh_token).toBe('fictional-refresh-2');
    expect(storedSession().access_token).toBe(result.value);
  });

  it('all attempts fail: the original cookies are preserved', async () => {
    const before = expiredSessionCookie();
    stubAuth(() => undefined);
    expect((await timed(currentAccessToken())).error).toBeInstanceOf(AuthUnavailableError);
    expect(jar.get(COOKIE)).toBe(before);
    expect(writes).toEqual([]);
  });

  it('the overall deadline expires: the original cookies are preserved', async () => {
    const before = expiredSessionCookie();
    stubAuth(() => undefined);
    const result = await timed(
      withSessionClient(async (supabase) => {
        await new Promise((resolve) => setTimeout(resolve, 8_500));
        return supabase.auth.getSession();
      }),
    );
    expect(result.value).toEqual({ done: false });
    expect(jar.get(COOKIE)).toBe(before);
  });

  it('a successful result that arrives after the deadline is discarded', async () => {
    const before = expiredSessionCookie();
    stubAuth((url) => (url.includes('refresh_token') ? refreshed : undefined));
    const result = await timed(
      withSessionClient(async (supabase) => {
        const session = await supabase.auth.getSession(); // refreshes at once
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        return session;
      }),
    );
    expect(result.value).toEqual({ done: false });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes).toEqual([]);
    expect(jar.get(COOKIE)).toBe(before);
  });

  it('intentional sign-out clears this device’s cookies explicitly, every chunk', async () => {
    jar.set(`${COOKIE}.0`, 'base64-part-one');
    jar.set(`${COOKIE}.1`, 'part-two');
    jar.set('unrelated', 'kept');
    await clearSessionCookies();
    expect([...jar.keys()]).toEqual(['unrelated']);
  });
});

describe('detached and staged operations', () => {
  it('detached work is bounded by the phase deadline; a late result is discarded', async () => {
    stubAuth(() => undefined);
    const result = await timed(
      withDetachedAuth(async (auth) => {
        // `/verify` has a 3 s attempt timeout; 6 s more and the work is still running at 8 s.
        await auth.verifyOtp({ token_hash: 'fictional-hash', type: 'email' });
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        return 'late result';
      }),
    );
    expect(result.value).toEqual({ done: false });
    expect(result.ms).toBeGreaterThanOrEqual(7_900);
    expect(result.ms).toBeLessThanOrEqual(8_100);
  });

  it('a timed-out verification is a service failure, never an authoritative refusal', async () => {
    const { isServiceFailure } = await import('./auth-outcome');
    stubAuth(() => undefined);
    const result = await timed(
      withDetachedAuth((auth) => auth.verifyOtp({ token_hash: 'fictional-hash', type: 'email' })),
    );
    expect(result.value).toMatchObject({ done: true });
    const error = (result.value as { done: true; value: { error: unknown } }).value.error;
    // confirmEmailLink maps this to `link_unconfirmed`, never `link_invalid`.
    expect(isServiceFailure(error)).toBe(true);
  });

  it('staging that cannot validate within the budget returns null: nothing to commit', async () => {
    stubAuth(() => undefined);
    const result = await timed(
      stageSession({ access_token: jwt(now() + 3600), refresh_token: 'fictional-r' }, 'user-1'),
    );
    expect(result.value).toBeNull();
    expect(result.ms).toBeLessThanOrEqual(8_100);
    expect(writes).toEqual([]);
  });
});
