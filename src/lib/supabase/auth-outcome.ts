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
  | 'auth_unreachable'
  | 'refresh_conflict'
  | 'rate_limited'
  | 'unexpected'
  // S3.2b-1 response budget (auth-budget.ts): an attempt or the whole phase ran out of time.
  | 'auth_attempt_timeout'
  | 'auth_deadline';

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

/**
 * Auth error codes that end a session: the server itself said this refresh token or session is
 * no longer valid. Only these, plus a missing session and a token that fails local
 * verification, sign anyone out. Every other answer, including an unrecognized 4xx, fails
 * closed as `unavailable` and keeps the session.
 */
export const SESSION_ENDING_CODES: ReadonlySet<string> = new Set([
  'refresh_token_not_found', // revoked (sign-out, password change) or never existed
  'refresh_token_already_used', // reused outside the reuse window
  'session_expired', // session timebox or inactivity timeout
  'session_not_found', // auth-js maps this to AuthSessionMissingError; kept for safety
  'user_not_found', // account deleted
  'user_banned',
  'bad_jwt', // Auth rejected the access token
  // A malformed refresh token in the cookie: deterministic for that token, never transient.
  // Without it a corrupted cookie would lock the person out (sign-in and sign-out both refuse
  // while the session state is unknown).
  'validation_failed',
]);

/**
 * The answer auth-budget.ts gives in place of a network request once a phase's budget is spent.
 * It is a synthetic, non-retryable response (auth-js stops retrying, exactly as on a 409), and it
 * is never mistaken for Auth refusing the session: it maps to `unavailable` below.
 */
export const BUDGET_STATUS = 408;
export const BUDGET_CODES: ReadonlySet<string> = new Set([
  'auth_attempt_timeout',
  'auth_deadline',
  'auth_unreachable',
]);

const isBudgetAnswer = ({ name, status, code }: ErrorShape) =>
  name === 'AuthApiError' &&
  status === BUDGET_STATUS &&
  typeof code === 'string' &&
  BUDGET_CODES.has(code);

/** Classifies an error from getClaims/getUser/getSession (or a thrown exception). */
export function classifyAuthError(error: unknown): AuthOutcome<never> {
  const { name, status, code } = shape(error);
  // The app's own response budget stopped the request: no answer from Auth at all.
  if (isBudgetAnswer({ name, status, code }))
    return { kind: 'unavailable', reason: code as TransientReason };
  // No session at all, or Auth said the session is gone (auth-js maps `session_not_found` here).
  if (name === 'AuthSessionMissingError') return { kind: 'signed_out' };
  // The token in the cookie fails local verification: malformed, not base64url, expired, or a
  // signature that does not match a key Auth published. A JWKS fetch failure is not this error
  // (it surfaces as a fetch error, below), so key-rotation outages are not mistaken for it.
  if (name === 'AuthInvalidJwtError') return { kind: 'signed_out' };
  // An explicit, recognized refusal from Auth.
  if (name === 'AuthApiError' && typeof code === 'string' && SESSION_ENDING_CODES.has(code))
    return { kind: 'signed_out' };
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
  // Anything else, including a 4xx without a recognized code: fail closed, keep the session.
  return { kind: 'unavailable', reason: 'unexpected' };
}

/**
 * True when a call failed because Auth could not be reached or failed itself (network, 5xx,
 * timeout), as opposed to answering. Used where an answer (such as wrong credentials) must not
 * be reported as an outage, and an outage must not be reported as an answer.
 */
export function isServiceFailure(error: unknown): boolean {
  const { name, status } = shape(error);
  return (
    name === 'AuthRetryableFetchError' ||
    isBudgetAnswer(shape(error)) ||
    (typeof status === 'number' && status >= 500)
  );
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
