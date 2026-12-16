import { describe, expect, it, vi } from 'vitest';
import {
  REFRESH_ATTEMPTS,
  authOutcome,
  classifyAuthError,
  isRetryableOutcome,
  withRefreshRetry,
  type AuthOutcome,
} from './auth-outcome';

/** Error shapes as @supabase/auth-js 2.120 produces them (name, status, code). */
const err = (name: string, status?: number, code?: string) => ({ name, status, code });

describe('classifyAuthError', () => {
  it.each([
    ['no session at all', err('AuthSessionMissingError', 400)],
    ['revoked or unknown refresh token', err('AuthApiError', 400, 'refresh_token_not_found')],
    ['reused refresh token', err('AuthApiError', 400, 'refresh_token_already_used')],
    ['ended session', err('AuthApiError', 403, 'session_not_found')],
    ['deleted user', err('AuthApiError', 403, 'user_not_found')],
    ['bad JWT', err('AuthApiError', 401, 'bad_jwt')],
    ['token that does not verify', err('AuthInvalidJwtError', 400)],
  ])('authoritative refusal: %s → signed_out', (_label, e) => {
    expect(classifyAuthError(e)).toEqual({ kind: 'signed_out' });
  });

  it.each([
    ['network failure', err('AuthRetryableFetchError', 0), 'auth_unreachable'],
    ['5xx from Auth', err('AuthRetryableFetchError', 503), 'auth_unreachable'],
    ['5xx surfaced as an API error', err('AuthApiError', 500), 'auth_unreachable'],
    ['same-session refresh 409', err('AuthApiError', 409, 'conflict'), 'refresh_conflict'],
    [
      'conflict code without status',
      err('AuthApiError', undefined, 'conflict'),
      'refresh_conflict',
    ],
    [
      'refresh discarded by the commit guard',
      err('AuthRefreshDiscardedError', 409),
      'refresh_conflict',
    ],
    ['rate limit', err('AuthApiError', 429, 'over_request_rate_limit'), 'rate_limited'],
    ['unparseable answer', err('AuthUnknownError'), 'unexpected'],
    ['a thrown non-auth error', new TypeError('boom'), 'unexpected'],
    ['nothing at all', undefined, 'unexpected'],
  ])('transient: %s → unavailable (%s)', (_label, e, reason) => {
    expect(classifyAuthError(e)).toEqual({ kind: 'unavailable', reason });
  });
});

describe('authOutcome', () => {
  it('signed in only with a non-empty sub', () => {
    expect(authOutcome({ data: { claims: { sub: 'u1' } }, error: null })).toEqual({
      kind: 'signed_in',
      claims: { sub: 'u1' },
    });
    expect(authOutcome({ data: { claims: { sub: '' } }, error: null })).toEqual({
      kind: 'signed_out',
    });
    expect(authOutcome({ data: null, error: null })).toEqual({ kind: 'signed_out' });
  });
  it('classifies returned errors and thrown exceptions', () => {
    expect(authOutcome({ data: null, error: err('AuthRetryableFetchError', 0) }).kind).toBe(
      'unavailable',
    );
    expect(authOutcome({ thrown: new Error('x') })).toEqual({
      kind: 'unavailable',
      reason: 'unexpected',
    });
  });
});

describe('withRefreshRetry', () => {
  const conflict: AuthOutcome = { kind: 'unavailable', reason: 'refresh_conflict' };
  const down: AuthOutcome = { kind: 'unavailable', reason: 'auth_unreachable' };
  const ok: AuthOutcome = { kind: 'signed_in', claims: { sub: 'u1' } };
  const sleep = () => Promise.resolve();

  it('retries a refresh collision and returns the later answer', async () => {
    const attempt = vi.fn().mockResolvedValueOnce(conflict).mockResolvedValueOnce(ok);
    expect(await withRefreshRetry(attempt, sleep)).toBe(ok);
    expect(attempt).toHaveBeenCalledTimes(2);
  });
  it('is bounded: a persistent collision stays unavailable, never signed out', async () => {
    const attempt = vi.fn().mockResolvedValue(conflict);
    expect(await withRefreshRetry(attempt, sleep)).toEqual(conflict);
    expect(attempt).toHaveBeenCalledTimes(REFRESH_ATTEMPTS);
  });
  it('does not retry anything else', async () => {
    for (const o of [down, ok, { kind: 'signed_out' } as const]) {
      const attempt = vi.fn().mockResolvedValue(o);
      await withRefreshRetry(attempt, sleep);
      expect(attempt).toHaveBeenCalledTimes(1);
    }
    expect(isRetryableOutcome(down)).toBe(false);
  });
});
