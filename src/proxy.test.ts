import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from './proxy';

/** No session cookie is sent, so getClaims answers locally and no network call is made. */
function request(path: string, host = '127.0.0.1:3000') {
  return new NextRequest(`http://${host}${path}`, { headers: { host } });
}

afterEach(() => vi.unstubAllEnvs());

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
    expect(await api.json()).toEqual({ error: 'Sign in required.' });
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
