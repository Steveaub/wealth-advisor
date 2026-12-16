import { describe, expect, it, vi } from 'vitest';
import {
  REFRESH_ATTEMPTS,
  authOutcome,
  classifyAuthError,
  isServiceFailure,
  isRetryableOutcome,
  withRefreshRetry,
  type AuthOutcome,
} from './auth-outcome';

/** Error shapes as @supabase/auth-js 2.120 produces them (name, status, code). */
const err = (name: string, status?: number, code?: string) => ({ name, status, code });

/**
 * Codes as local Supabase Auth actually answers them (probed against the CLI stack):
 * revoked or deleted-user refresh → 400 refresh_token_not_found; ended session → auth-js
 * AuthSessionMissingError; deleted user's access token → 403 user_not_found; malformed refresh
 * token → 400 validation_failed.
 */
describe('classifyAuthError', () => {
  it.each([
    ['no session at all / ended session', err('AuthSessionMissingError', 400)],
    ['revoked refresh token', err('AuthApiError', 400, 'refresh_token_not_found')],
    ['reused refresh token', err('AuthApiError', 400, 'refresh_token_already_used')],
    ['session timed out', err('AuthApiError', 403, 'session_expired')],
    ['session_not_found if not already mapped', err('AuthApiError', 403, 'session_not_found')],
    ['deleted user', err('AuthApiError', 403, 'user_not_found')],
    ['banned user', err('AuthApiError', 403, 'user_banned')],
    ['bad JWT', err('AuthApiError', 401, 'bad_jwt')],
    ['malformed refresh token', err('AuthApiError', 400, 'validation_failed')],
    ['token that fails local verification', err('AuthInvalidJwtError', 400)],
  ])('recognized refusal: %s → signed_out', (_label, e) => {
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

  // Regression (PR #85 review): a 4xx is not a sign-out unless Auth said why.
  it.each([
    ['400 without a code', err('AuthApiError', 400)],
    ['401 without a code', err('AuthApiError', 401)],
    ['403 without a code', err('AuthApiError', 403)],
    ['an unrecognized code', err('AuthApiError', 400, 'some_future_code')],
    ['an unrelated known code', err('AuthApiError', 400, 'invalid_credentials')],
    ['a timeout code', err('AuthApiError', 408, 'request_timeout')],
    ['a hook timeout', err('AuthApiError', 422, 'hook_timeout')],
  ])('unrecognized 4xx: %s → unavailable, session kept', (_label, e) => {
    expect(classifyAuthError(e)).toEqual({ kind: 'unavailable', reason: 'unexpected' });
  });
});

describe('isServiceFailure', () => {
  it('is true only for network failures and 5xx', () => {
    expect(isServiceFailure(err('AuthRetryableFetchError', 0))).toBe(true);
    expect(isServiceFailure(err('AuthApiError', 502))).toBe(true);
    // Answers, not outages: a wrong password must still read as a wrong password.
    expect(isServiceFailure(err('AuthApiError', 400, 'invalid_credentials'))).toBe(false);
    expect(isServiceFailure(err('AuthApiError', 400))).toBe(false);
    expect(isServiceFailure(err('AuthApiError', 429, 'over_request_rate_limit'))).toBe(false);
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
