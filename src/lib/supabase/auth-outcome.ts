/**
 * Typed authentication outcomes (S2 hardening; docs/AUTH_PERSISTENCE_PLAN.md, S3.2b requirements
 * 4 and 5). Every place that reads the session distinguishes three answers instead of
 * "claims or null":
 *
 * - `signed_in`: verified claims.
 * - `signed_out`: authoritative. There is no session, or Auth refused it (revoked, expired,
 *   reused or invalid refresh token, deleted or banned user, invalid token).
 * - `unavailable`: transient. Auth could not be reached or answered with a server error, a
 *   same-session refresh collided with another one (HTTP 409 `conflict`), the request was rate
 *   limited, or something unexpected happened. The person may still be signed in.
 *
 * Only `signed_in` grants access. `unavailable` fails closed (no data) but must never be treated
 * as a sign-out: session cookies and the person's unsaved browser state are kept.
 *
 * Pure: no I/O, so it is unit-tested against the error shapes @supabase/auth-js produces.
 */

export type TransientReason =
  'auth_unreachable' | 'refresh_conflict' | 'rate_limited' | 'unexpected';

export type AuthOutcome<C = Record<string, unknown>> =
  | { kind: 'signed_in'; claims: C }
  | { kind: 'signed_out' }
  | { kind: 'unavailable'; reason: TransientReason };

interface ErrorShape {
  name?: unknown;
  status?: unknown;
  code?: unknown;
}

const shape = (error: unknown): ErrorShape =>
  typeof error === 'object' && error !== null ? (error as ErrorShape) : {};

/** Classifies an error from getClaims/getUser/getSession (or a thrown exception). */
export function classifyAuthError(error: unknown): AuthOutcome<never> {
  const { name, status, code } = shape(error);
  // No session at all: nothing to keep.
  if (name === 'AuthSessionMissingError') return { kind: 'signed_out' };
  // Network failures and 5xx answers (status 0 or 500-599, per auth-js's own classification).
  if (name === 'AuthRetryableFetchError')
    return { kind: 'unavailable', reason: 'auth_unreachable' };
  // Another refresh of the same session won (auth-js's commit guard), or Auth answered 409
  // `conflict` because the session row was locked (for example by an in-flight profile RPC).
  if (name === 'AuthRefreshDiscardedError' || status === 409 || code === 'conflict')
    return { kind: 'unavailable', reason: 'refresh_conflict' };
  if (status === 429 || code === 'over_request_rate_limit')
    return { kind: 'unavailable', reason: 'rate_limited' };
  if (typeof status === 'number' && status >= 500)
    return { kind: 'unavailable', reason: 'auth_unreachable' };
  // An answer from Auth refusing the session or token: authoritative.
  if (name === 'AuthApiError' && typeof status === 'number' && status >= 400 && status < 500)
    return { kind: 'signed_out' };
  // A token that does not verify (bad signature, malformed or expired access token).
  if (name === 'AuthInvalidJwtError') return { kind: 'signed_out' };
  return { kind: 'unavailable', reason: 'unexpected' };
}

/** The outcome of one getClaims call: `{ data, error }` as returned, or a thrown exception. */
export function authOutcome<C extends { sub?: unknown }>(
  result: { data: { claims?: C } | null; error: unknown } | { thrown: unknown },
): AuthOutcome<C> {
  if ('thrown' in result) return classifyAuthError(result.thrown);
  const claims = result.data?.claims;
  if (claims && typeof claims.sub === 'string' && claims.sub) return { kind: 'signed_in', claims };
  if (result.error) return classifyAuthError(result.error);
  return { kind: 'signed_out' };
}

/** A same-session refresh collision is worth one more attempt; nothing else is retried. */
export const isRetryableOutcome = (o: AuthOutcome<unknown>) =>
  o.kind === 'unavailable' && o.reason === 'refresh_conflict';

/** Bounded retry for refresh collisions: total attempts and the pause between them. */
export const REFRESH_ATTEMPTS = 2;
export const REFRESH_RETRY_DELAY_MS = 300;

/** Runs `attempt` until it is not a refresh collision, at most REFRESH_ATTEMPTS times. */
export async function withRefreshRetry<C>(
  attempt: () => Promise<AuthOutcome<C>>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<AuthOutcome<C>> {
  let outcome = await attempt();
  for (let i = 1; i < REFRESH_ATTEMPTS && isRetryableOutcome(outcome); i++) {
    await sleep(REFRESH_RETRY_DELAY_MS);
    outcome = await attempt();
  }
  return outcome;
}
