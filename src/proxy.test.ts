import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AUTH_ERRORS } from '@/app/auth/messages';
import { SIGN_IN_UNCHECKED, proxy } from './proxy';

/** No session cookie is sent, so getClaims answers locally and no network call is made. */
function request(path: string, host = '127.0.0.1:3000') {
  return new NextRequest(`http://${host}${path}`, { headers: { host } });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function configure() {
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fictional');
  vi.stubEnv('APP_ORIGIN', '');
}

describe('proxy', () => {
  it('fails closed with 503 when sign-in is not configured, except on public pages', async () => {
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', '');
    const page = await proxy(request('/'));
    expect(page.status).toBe(503);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect((await proxy(request('/api/intake'))).status).toBe(503);
    expect((await proxy(request('/privacy'))).status).toBe(200);
  });
  it('fails closed on an untrusted Host when APP_ORIGIN is unset', async () => {
    configure();
    expect((await proxy(request('/', 'app.example.test'))).status).toBe(503);
  });
  it('sends signed-out people to sign-in and answers 401 on APIs', async () => {
    configure();
    const page = await proxy(request('/account'));
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toBe('http://127.0.0.1:3000/login');
    const api = await proxy(request('/api/advisor'));
    expect(api.status).toBe(401);
    expect(api.headers.get('cache-control')).toBe('no-store');
    expect(await api.json()).toEqual({ error: 'Sign in required.', code: 'sign_in_required' });
  });
  it('S3.2b: proxy answers to API writes say the write never reached its handler', async () => {
    configure();
    for (const method of ['PUT', 'DELETE']) {
      const write = new NextRequest('http://127.0.0.1:3000/api/profile', {
        method,
        headers: { host: '127.0.0.1:3000' },
      });
      const res = await proxy(write);
      expect(res.status).toBe(401);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res.json()).toEqual({
        error: 'Sign in required.',
        code: 'sign_in_required',
        outcome: 'not_committed',
      });
    }
    // Reads never carry an outcome.
    expect(await (await proxy(request('/api/profile'))).json()).not.toHaveProperty('outcome');
    // Unconfigured sign-in: 503, still not_committed for a write.
    vi.stubEnv('SUPABASE_URL', '');
    const res = await proxy(
      new NextRequest('http://127.0.0.1:3000/api/profile', {
        method: 'PUT',
        headers: { host: '127.0.0.1:3000' },
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ outcome: 'not_committed' });
  });
  it('redirects to the configured origin, never the request Host', async () => {
    configure();
    vi.stubEnv('APP_ORIGIN', 'https://app.example.test');
    const page = await proxy(request('/', 'evil.test'));
    expect(page.headers.get('location')).toBe('https://app.example.test/login');
  });
  it('lets public pages through', async () => {
    configure();
    for (const p of ['/login', '/register', '/privacy', '/auth/confirm'])
      expect((await proxy(request(p))).status, p).toBe(200);
  });
});

/**
 * A browser holding an expired session, so the proxy must refresh it through the real
 * @supabase/ssr + auth-js code path; the Auth server's answers are stubbed with fetch.
 */
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (exp: number) =>
  `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1', exp, session_id: 's1' })}.sig`;
const COOKIE = 'sb-127-auth-token';
const now = () => Math.floor(Date.now() / 1000);

function expiredSessionRequest(path: string) {
  const session = {
    access_token: jwt(now() - 60),
    refresh_token: 'fictional-refresh',
    expires_at: now() - 60,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: 'user-1', aud: 'authenticated' },
  };
  const req = request(path);
  req.cookies.set(COOKIE, `base64-${b64(session)}`);
  return req;
}

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const refreshed = () =>
  answer(200, {
    access_token: jwt(now() + 3600),
    refresh_token: 'fictional-refresh-2',
    expires_in: 3600,
    expires_at: now() + 3600,
    token_type: 'bearer',
    user: { id: 'user-1', aud: 'authenticated' },
  });
const user = () => answer(200, { id: 'user-1', aud: 'authenticated' });

/** Routes stubbed Auth calls: refresh answers come from the queue, /user always succeeds. */
function stubAuth(...refreshAnswers: (() => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('grant_type=refresh_token')) {
        calls.push('refresh');
        const next = refreshAnswers.shift();
        if (!next) throw new Error('unexpected extra refresh');
        return next();
      }
      if (url.endsWith('/auth/v1/user')) return user();
      throw new Error(`unexpected call ${url}`);
    }),
  );
  return calls;
}

const sessionCookieWrites = (res: Response) =>
  (res.headers.getSetCookie?.() ?? []).filter((c) => c.startsWith('sb-'));

describe('proxy: typed refresh outcomes', () => {
  const conflict = () =>
    answer(409, {
      code: 'conflict',
      message: 'Too many concurrent token refresh requests on the same session',
    });

  it('a same-session refresh 409 is retried once and then succeeds', async () => {
    configure();
    const calls = stubAuth(conflict, refreshed);
    const res = await proxy(expiredSessionRequest('/account'));
    expect(res.status).toBe(200);
    expect(calls).toEqual(['refresh', 'refresh']);
    expect(sessionCookieWrites(res).some((c) => c.startsWith(`${COOKIE}=base64-`))).toBe(true);
  });

  it('a persistent 409 answers 503 and never clears or rewrites the session cookies', async () => {
    configure();
    const calls = stubAuth(conflict, conflict);
    const page = await proxy(expiredSessionRequest('/account'));
    expect(page.status).toBe(503);
    expect(page.headers.get('retry-after')).toBe('2');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('location')).toBeNull();
    expect(sessionCookieWrites(page)).toEqual([]);
    expect(calls).toHaveLength(2);
    // Regression (PR #85 review): claim only what is known — the session was not cleared.
    const text = await page.text();
    expect(text).toBe(SIGN_IN_UNCHECKED);
    expect(text).not.toMatch(/still signed in/i);

    stubAuth(conflict, conflict);
    const api = await proxy(expiredSessionRequest('/api/advisor'));
    expect(api.status).toBe(503);
    expect(await api.json()).toEqual({ error: SIGN_IN_UNCHECKED, code: 'auth_unavailable' });
    expect(sessionCookieWrites(api)).toEqual([]);
  });

  /** Runs the proxy while auth-js's own backoff (up to 30 s for network/5xx) plays out. */
  async function withLibraryBackoff(run: () => Promise<Response>) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const pending = run();
      await vi.advanceTimersByTimeAsync(60_000);
      return await pending;
    } finally {
      vi.useRealTimers();
    }
  }
  const repeat = (fail: () => Response) => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls.push('refresh');
        return fail();
      }),
    );
    return calls;
  };

  it.each([
    ['Auth answers 500', () => answer(500, { code: 'unexpected_failure', message: 'x' })],
    ['Auth answers 503 without a body', () => new Response('', { status: 503 })],
    [
      'Auth cannot be reached',
      (): Response => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('%s: 503, not a sign-out, cookies kept', async (_label, fail) => {
    configure();
    const calls = repeat(fail);
    const res = await withLibraryBackoff(() => proxy(expiredSessionRequest('/')));
    expect(res.status).toBe(503);
    expect(sessionCookieWrites(res)).toEqual([]);
    // auth-js retries these itself; the response budget caps SDK and app retries together
    // at two refresh requests per check (S3.2b-1, T-B6).
    expect(calls).toHaveLength(2);
  });

  /** A refresh request that never answers until the budget aborts it (a hung Auth server). */
  const hangs = (input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }),
    );

  it('a hung refresh answers 503 within the 8 s budget, with at most two refresh requests (T-B1, T-B3)', async () => {
    configure();
    const calls: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(Date.now());
        return hangs(input, init);
      }),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const start = Date.now();
      let res: Response | undefined;
      void proxy(expiredSessionRequest('/api/advisor')).then((r) => (res = r));
      while (!res) await vi.advanceTimersByTimeAsync(50);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(6_000);
      expect(elapsed).toBeLessThanOrEqual(8_500);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: SIGN_IN_UNCHECKED, code: 'auth_unavailable' });
      expect(sessionCookieWrites(res)).toEqual([]);
      expect(calls.length).toBeLessThanOrEqual(2);
      // Nothing is sent after the phase ended, however long the library keeps retrying.
      const sent = calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toHaveLength(sent);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a first refresh attempt that hangs and a second that answers: signed in (best-effort recovery, T-B4)', async () => {
    configure();
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/auth/v1/user')) return Promise.resolve(user());
        return ++n === 1 ? hangs(input, init) : Promise.resolve(refreshed());
      }),
    );
    const res = await withLibraryBackoff(() => proxy(expiredSessionRequest('/account')));
    expect(res.status).toBe(200);
    expect(n).toBe(2);
    expect(sessionCookieWrites(res).some((c) => c.startsWith(`${COOKIE}=base64-`))).toBe(true);
  });

  it('a transient failure on a public page lets it through without touching cookies', async () => {
    configure();
    repeat(() => answer(500, { message: 'x' }));
    const res = await withLibraryBackoff(() => proxy(expiredSessionRequest('/login')));
    expect(res.status).toBe(200);
    expect(sessionCookieWrites(res)).toEqual([]);
  });

  it.each([
    ['400 without an error code', () => answer(400, { code: 400, msg: 'Bad request' })],
    [
      '403 with an unrecognized code',
      () => answer(403, { code: 403, error_code: 'some_future_code', msg: 'x' }),
    ],
  ])(
    'an unrecognized refusal (%s) fails closed: 503, cookies kept, never a sign-out',
    async (_label, refusal) => {
      configure();
      const calls = stubAuth(refusal);
      const page = await proxy(expiredSessionRequest('/account'));
      expect(page.status).toBe(503);
      expect(page.headers.get('location')).toBeNull();
      expect(sessionCookieWrites(page)).toEqual([]);
      expect(calls).toHaveLength(1);
    },
  );

  it('an authoritative refusal signs out: redirect or 401, and the cookies are removed', async () => {
    configure();
    // The body local Supabase Auth actually sends for a revoked refresh token.
    const revoked = () =>
      answer(400, {
        code: 400,
        error_code: 'refresh_token_not_found',
        msg: 'Invalid Refresh Token: Refresh Token Not Found',
      });
    stubAuth(revoked);
    const page = await proxy(expiredSessionRequest('/account'));
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toBe('http://127.0.0.1:3000/login');
    const cleared = sessionCookieWrites(page);
    expect(cleared.length).toBeGreaterThan(0);
    for (const c of cleared) expect(c).toMatch(/Max-Age=0/i);

    stubAuth(revoked);
    const api = await proxy(expiredSessionRequest('/api/advisor'));
    expect(api.status).toBe(401);
  });
});

describe('transient-failure wording (PR #85 review)', () => {
  it('never claims the person is still signed in, only that nothing was cleared', () => {
    for (const text of [SIGN_IN_UNCHECKED, AUTH_ERRORS.auth_unavailable]) {
      expect(text).not.toMatch(/still (signed in|are)/i);
      expect(text).toMatch(/session on this device was not cleared/);
    }
  });
  it('an unanswered link check or password change is never reported as definite (PR #87 review)', () => {
    // The link may or may not have been used: never "expired" or "already used".
    expect(AUTH_ERRORS.link_unconfirmed).not.toMatch(/expired|already used|invalid/i);
    expect(AUTH_ERRORS.link_unconfirmed).toMatch(/couldn’t check/);
    expect(AUTH_ERRORS.link_unconfirmed).not.toBe(AUTH_ERRORS.link_invalid);
    // The password may or may not have been saved: never "didn't work" or "not changed".
    expect(AUTH_ERRORS.password_unconfirmed).toMatch(/couldn’t confirm whether/);
    expect(AUTH_ERRORS.password_unconfirmed).not.toMatch(/didn’t work|not changed|was not saved/i);
  });
});
