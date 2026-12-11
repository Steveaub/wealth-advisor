import { describe, expect, it, vi } from 'vitest';
import { localOrigin, resolveLocalSupabase } from '../../tests/support/local-supabase';

const LOCAL_STATUS = [
  'API_URL="http://127.0.0.1:54321"',
  'PUBLISHABLE_KEY="sb_publishable_fictional"',
  'SECRET_KEY="sb_secret_fictional"',
  'MAILPIT_URL="http://127.0.0.1:54324"',
].join('\n');

describe('localOrigin', () => {
  it.each([
    ['http://127.0.0.1:54321', 'http://127.0.0.1:54321'],
    ['http://127.0.0.1:54321/', 'http://127.0.0.1:54321'],
    ['http://localhost:54321', 'http://localhost:54321'],
    ['http://[::1]:54321', 'http://[::1]:54321'],
  ])('accepts the local origin %s', (value, origin) => {
    expect(localOrigin('SUPABASE_URL', value)).toBe(origin);
  });

  it.each([
    undefined,
    '',
    'not a url',
    'https://abcdefghijklmnop.supabase.co',
    'http://abcdefghijklmnop.supabase.co',
    'https://127.0.0.1:54321',
    'http://localhost.example.com:54321',
    'http://127.0.0.1.nip.io:54321',
    'http://127.0.0.1@example.com:54321',
    'http://user:pass@127.0.0.1:54321',
    'http://127.0.0.1:54321/rest/v1',
    'http://127.0.0.1:54321?next=https://example.com',
    'http://127.0.0.1:54321#x',
    'http://10.0.0.5:54321',
  ])('rejects %s', (value) => {
    expect(() => localOrigin('SUPABASE_URL', value)).toThrow(/local Supabase URL/);
  });
});

describe('resolveLocalSupabase', () => {
  it('rejects a cloud URL supplied through the environment without reading status', () => {
    const readStatus = vi.fn(() => LOCAL_STATUS);
    const env = {
      SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fictional',
    };
    expect(() => resolveLocalSupabase(env, readStatus)).toThrow(/SUPABASE_URL/);
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('rejects a non-local mail catcher supplied through the environment', () => {
    const env = {
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fictional',
      E2E_MAILPIT_URL: 'https://mail.example.com',
    };
    expect(() => resolveLocalSupabase(env, () => LOCAL_STATUS)).toThrow(/E2E_MAILPIT_URL/);
  });

  it('accepts a local environment as given', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'http://127.0.0.1:54321/',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fictional',
    };
    resolveLocalSupabase(env, () => {
      throw new Error('status must not be read');
    });
    expect(env.SUPABASE_URL).toBe('http://127.0.0.1:54321');
    expect(env.E2E_MAILPIT_URL).toBe('http://127.0.0.1:54324');
  });

  it('reads status when the environment is incomplete, replacing a partial cloud URL', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
    };
    resolveLocalSupabase(env, () => LOCAL_STATUS);
    expect(env).toMatchObject({
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fictional',
      E2E_SUPABASE_SECRET_KEY: 'sb_secret_fictional',
      E2E_MAILPIT_URL: 'http://127.0.0.1:54324',
    });
  });

  it('rejects a non-local URL reported by status', () => {
    const status = LOCAL_STATUS.replace(
      'http://127.0.0.1:54321',
      'https://abcdefghijklmnop.supabase.co',
    );
    expect(() => resolveLocalSupabase({}, () => status)).toThrow(/SUPABASE_URL/);
  });

  it('rejects when status reports no URL', () => {
    expect(() => resolveLocalSupabase({}, () => '')).toThrow(/SUPABASE_URL/);
  });
});
