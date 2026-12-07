import { describe, expect, it } from 'vitest';
import { RECENT_AUTH_SECONDS, isApiRoute, recentlyAuthenticated, routeAccess } from './access';
import { authConfig, enforceCookiePolicy, sessionCookieOptions, trustedOrigin } from './config';

describe('authConfig', () => {
  const key = 'sb_publishable_fictional';
  it('accepts HTTPS anywhere and plain HTTP only on loopback', () => {
    expect(
      authConfig({ SUPABASE_URL: 'https://abc.supabase.co/', SUPABASE_PUBLISHABLE_KEY: key }),
    ).toEqual({ url: 'https://abc.supabase.co', publishableKey: key });
    expect(
      authConfig({ SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_PUBLISHABLE_KEY: key }),
    ).not.toBeNull();
    expect(
      authConfig({ SUPABASE_URL: 'http://abc.supabase.co', SUPABASE_PUBLISHABLE_KEY: key }),
    ).toBeNull();
  });
  it('fails closed when missing, malformed or given a secret key', () => {
    expect(authConfig({})).toBeNull();
    expect(authConfig({ SUPABASE_URL: 'https://abc.supabase.co' })).toBeNull();
    expect(authConfig({ SUPABASE_URL: 'not a url', SUPABASE_PUBLISHABLE_KEY: key })).toBeNull();
    expect(
      authConfig({
        SUPABASE_URL: 'https://abc.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x',
      }),
    ).toBeNull();
  });
});

describe('session cookie policy', () => {
  it('is HttpOnly, SameSite=Lax, path / and Secure except on loopback HTTP', () => {
    expect(sessionCookieOptions(new URL('https://app.example.test'))).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(sessionCookieOptions(new URL('http://127.0.0.1:3000')).secure).toBe(false);
    expect(sessionCookieOptions(new URL('http://localhost:3000')).secure).toBe(false);
    expect(sessionCookieOptions(new URL('https://localhost:3000')).secure).toBe(true);
    expect(sessionCookieOptions(new URL('http://app.example.test')).secure).toBe(true);
  });
  it('overrides whatever the library proposes but keeps the lifetime', () => {
    const merged = enforceCookiePolicy(
      { httpOnly: false, secure: false, sameSite: 'none', path: '/x', maxAge: 123, domain: 'evil' },
      new URL('https://app.example.test'),
    );
    expect(merged).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 123,
    });
    expect(enforceCookiePolicy(undefined, new URL('https://a.test')).httpOnly).toBe(true);
  });
});

describe('trustedOrigin', () => {
  it('uses APP_ORIGIN when set, HTTPS only (or loopback HTTP)', () => {
    expect(trustedOrigin('evil.test', 'https://app.example.test/path')?.href).toBe(
      'https://app.example.test/',
    );
    expect(trustedOrigin('127.0.0.1:3000', 'http://app.example.test')).toBeNull();
    expect(trustedOrigin(null, 'nonsense')).toBeNull();
  });
  it('otherwise trusts only a loopback Host header', () => {
    expect(trustedOrigin('127.0.0.1:3000', '')?.origin).toBe('http://127.0.0.1:3000');
    expect(trustedOrigin('localhost:3000', undefined)?.origin).toBe('http://localhost:3000');
    expect(trustedOrigin('[::1]:3000', '')?.origin).toBe('http://[::1]:3000');
    expect(trustedOrigin('app.example.test', '')).toBeNull();
    expect(trustedOrigin('127.0.0.1.evil.test', '')).toBeNull();
    expect(trustedOrigin('127.0.0.1@evil.test', '')).toBeNull();
    expect(trustedOrigin('evil.test/127.0.0.1', '')).toBeNull();
    expect(trustedOrigin('', '')).toBeNull();
    expect(trustedOrigin(null, '')).toBeNull();
  });
});

describe('routeAccess', () => {
  it('protects everything except the sign-in pages, confirmation links and privacy', () => {
    for (const p of ['/', '/account', '/intake', '/prototype', '/reset-password', '/api/advisor'])
      expect(routeAccess(p), p).toBe('protected');
    for (const p of [
      '/login',
      '/login/',
      '/forgot-password',
      '/check-email',
      '/privacy',
      '/auth/confirm',
    ])
      expect(routeAccess(p), p).toBe('public');
    expect(routeAccess('/register')).toBe('signed-out-only');
  });
  it('does not open look-alike paths', () => {
    for (const p of ['/login-admin', '/privacy.json', '/auth/confirmx', '/auth', '/LOGIN'])
      expect(routeAccess(p), p).toBe('protected');
  });
  it('identifies API routes', () => {
    expect(isApiRoute('/api/intake')).toBe(true);
    expect(isApiRoute('/api')).toBe(true);
    expect(isApiRoute('/apix')).toBe(false);
  });
});

describe('recentlyAuthenticated', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const t = Math.floor(now.getTime() / 1000);
  it('accepts an authentication within ten minutes', () => {
    expect(RECENT_AUTH_SECONDS).toBe(600);
    expect(recentlyAuthenticated({ amr: [{ method: 'password', timestamp: t - 600 }] }, now)).toBe(
      true,
    );
    expect(recentlyAuthenticated({ amr: [{ method: 'otp', timestamp: t - 5 }] }, now)).toBe(true);
  });
  it('refuses stale, future, malformed or missing authentication times', () => {
    expect(recentlyAuthenticated({ amr: [{ method: 'password', timestamp: t - 601 }] }, now)).toBe(
      false,
    );
    expect(recentlyAuthenticated({ amr: [{ method: 'password', timestamp: t + 3600 }] }, now)).toBe(
      false,
    );
    expect(
      recentlyAuthenticated({ amr: [{ method: 'password', timestamp: String(t) }] }, now),
    ).toBe(false);
    expect(recentlyAuthenticated({ amr: [{ timestamp: t }] }, now)).toBe(false);
    expect(recentlyAuthenticated({ amr: 'password' }, now)).toBe(false);
    expect(recentlyAuthenticated({}, now)).toBe(false);
    expect(recentlyAuthenticated(null, now)).toBe(false);
  });
  it('can require specific methods', () => {
    const claims = { amr: [{ method: 'otp', timestamp: t }] };
    expect(recentlyAuthenticated(claims, now, 600, ['password'])).toBe(false);
    expect(recentlyAuthenticated(claims, now, 600, ['otp', 'password'])).toBe(true);
  });
});
