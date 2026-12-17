import { BUDGET_STATUS, type AuthOutcome, type TransientReason } from './auth-outcome';

/**
 * Authentication response budget (S3.2b-1; docs/specs/S3_2B_PROFILE_API.md §3.1, founder
 * decision D1). Every server-side Auth request runs inside a *phase* (one proxy pass, one
 * currentAuth() call, or one server-made client), and:
 *
 * - each attempt has its own timeout: 6 s for `/token` (longer than Auth's own 5 s same-session
 *   lock wait, so Auth normally answers first), 3 s for every other Auth call;
 * - the phase has an overall deadline of 8 s; once it passes, no further Auth request is made;
 * - refresh-token requests are capped at two per phase, counting auth-js's own retries and the
 *   S2 409 retry together, so the SDK and the app never build an uncontrolled retry sequence.
 *
 * When the budget is spent, the fetch answers with a synthetic, non-retryable 408 carrying a
 * budget code instead of making a request. auth-js stops retrying on it (as on a 409), and
 * classifyAuthError maps it to `unavailable`, never `signed_out`: running out of time is not
 * an authoritative refusal. Recovery after an interrupted refresh is best-effort, never assumed.
 *
 * No new dependency: AbortSignal.any (Node 20+) and timers around the global fetch.
 */
export const AUTH_TOKEN_ATTEMPT_MS = 6_000;
export const AUTH_REQUEST_ATTEMPT_MS = 3_000;
export const AUTH_DEADLINE_MS = 8_000;
export const REFRESH_REQUESTS_PER_PHASE = 2;

type BudgetCode = Extract<
  TransientReason,
  'auth_attempt_timeout' | 'auth_deadline' | 'auth_unreachable'
>;

export interface AuthPhase {
  /** Pass as `global.fetch` to every Supabase client created for this phase. */
  readonly fetch: typeof fetch;
  /** Refresh-token requests actually sent in this phase (tests and diagnostics). */
  readonly refreshRequests: () => number;
  /**
   * Runs the phase's work, answering `unavailable` (`auth_deadline`) if it has not finished by
   * the deadline. Late results are ignored; their held cookie writes are never applied because
   * every caller applies cookies only for a non-`unavailable` outcome.
   */
  run<C>(work: () => Promise<AuthOutcome<C>>): Promise<AuthOutcome<C>>;
  /**
   * Runs any Auth work under the phase deadline: `{ done: true, value }` when it finished in
   * time, `{ done: false }` otherwise. A late result is discarded, never returned, so it can
   * never reach a cookie write or a session commit. The phase ends either way.
   */
  within<T>(work: () => Promise<T>): Promise<{ done: true; value: T } | { done: false }>;
  /**
   * True once the budget was exhausted in this phase: the overall deadline passed, or a request
   * was answered by the budget instead of Auth. Whatever the library concluded from such a phase
   * (for example, that the session is gone) is not Auth's answer.
   *
   * An earlier attempt that merely timed out does not count: the library treats it as a
   * retryable failure (it never ends the session on one), and when a later attempt in the same
   * phase gets Auth's answer, that answer stands, including a rotated session that must be stored.
   */
  spent(): boolean;
  /** Ends the phase: anything still running makes no further Auth request. */
  end(): void;
}

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const isTokenRequest = (url: string) => /\/auth\/v1\/token(?:\?|$)/.test(url);
const isRefreshRequest = (url: string) =>
  isTokenRequest(url) && /[?&]grant_type=refresh_token(?:&|$)/.test(url);

function budgetAnswer(code: BudgetCode): Response {
  // Shaped like an Auth error body so auth-js reads `error_code` (no API-version header).
  return new Response(
    JSON.stringify({
      code: BUDGET_STATUS,
      error_code: code,
      msg: 'Authentication budget exhausted',
    }),
    { status: BUDGET_STATUS, headers: { 'content-type': 'application/json' } },
  );
}

/**
 * Aborts after `ms`. A plain timer rather than AbortSignal.timeout, so the budget runs on the same
 * clock as everything else (and under test fake timers). Left to fire after a fast answer, it
 * bounds reading the body too; unref'd, so it never keeps the process alive.
 */
function attemptSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Auth attempt timed out', 'TimeoutError')),
    ms,
  );
  (timer as { unref?: () => void }).unref?.();
  return controller.signal;
}

export function createAuthPhase(
  options: { deadlineMs?: number; now?: () => number } = {},
): AuthPhase {
  const deadlineMs = options.deadlineMs ?? AUTH_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const phase = new AbortController();
  let refreshes = 0;
  let lastFailure: BudgetCode = 'auth_unreachable';
  let spent = false;
  const budget = (code: BudgetCode) => {
    spent = true;
    return budgetAnswer(code);
  };

  const budgeted = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    const remaining = deadlineMs - (now() - startedAt);
    if (phase.signal.aborted || remaining <= 0) {
      phase.abort();
      return budget('auth_deadline');
    }
    if (isRefreshRequest(url)) {
      if (refreshes >= REFRESH_REQUESTS_PER_PHASE) return budget(lastFailure);
      refreshes++;
    }
    const attempt = attemptSignal(
      Math.min(isTokenRequest(url) ? AUTH_TOKEN_ATTEMPT_MS : AUTH_REQUEST_ATTEMPT_MS, remaining),
    );
    const signals = [phase.signal, attempt, ...(init?.signal ? [init.signal] : [])];
    try {
      // Looked up per call, so a test's stubbed global fetch is used.
      return await globalThis.fetch(input, { ...init, signal: AbortSignal.any(signals) });
    } catch (error) {
      lastFailure = phase.signal.aborted
        ? 'auth_deadline'
        : attempt.aborted
          ? 'auth_attempt_timeout'
          : 'auth_unreachable';
      throw error;
    }
  }) as typeof fetch;

  async function within<T>(
    work: () => Promise<T>,
  ): Promise<{ done: true; value: T } | { done: false }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<{ done: false }>((resolve) => {
      timer = setTimeout(
        () => {
          spent = true;
          phase.abort();
          resolve({ done: false });
        },
        Math.max(0, deadlineMs - (now() - startedAt)),
      );
    });
    try {
      const finished = work().then((value) => ({ done: true as const, value }));
      // A late failure of abandoned work is expected and must not surface as unhandled.
      finished.catch(() => {});
      return await Promise.race([finished, deadline]);
    } finally {
      clearTimeout(timer);
      phase.abort();
    }
  }

  return {
    fetch: budgeted,
    refreshRequests: () => refreshes,
    spent: () => spent,
    end: () => phase.abort(),
    within,
    async run<C>(work: () => Promise<AuthOutcome<C>>): Promise<AuthOutcome<C>> {
      const result = await within(work);
      if (!result.done) return { kind: 'unavailable', reason: 'auth_deadline' };
      const outcome = result.value;
      // An attempt that timed out surfaces from auth-js as a generic fetch failure; name it.
      if (
        outcome.kind === 'unavailable' &&
        outcome.reason === 'auth_unreachable' &&
        lastFailure !== 'auth_unreachable'
      )
        return { kind: 'unavailable', reason: lastFailure };
      return outcome;
    },
  };
}
