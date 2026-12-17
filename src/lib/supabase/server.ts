import { createHash } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import {
  createClient,
  type JwtPayload as JwtClaims,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { createAuthPhase } from './auth-budget';
import { authOutcome, isServiceFailure, withRefreshRetry, type AuthOutcome } from './auth-outcome';
import { authConfig, enforceCookiePolicy, isSameOriginRequest, trustedOrigin } from './config';

/**
 * Supabase client for server components, server actions and route handlers, bound to the
 * request's cookies. Session cookies are always written with the HttpOnly/Secure/SameSite policy
 * from config.ts. Server only: the browser has no Supabase client at all.
 */

function serverOnly() {
  if (typeof window !== 'undefined') throw new Error('Supabase server client is server-only');
}

/** The app's trusted origin for this request; throws when it cannot be trusted. */
export async function requestOrigin(): Promise<URL> {
  const origin = trustedOrigin((await headers()).get('host'));
  if (!origin) throw new Error('APP_ORIGIN must be set outside local development');
  return origin;
}

/**
 * True only when this request's Origin header is present and exactly the trusted origin. Auth
 * server actions check it themselves before touching any token, session or account; they do not
 * rely only on the framework's server-action origin check (which tolerates a missing Origin).
 */
export async function isSameOriginSubmission(): Promise<boolean> {
  const h = await headers();
  return isSameOriginRequest(h.get('origin'), h.get('host'));
}

type CookieToSet = { name: string; value: string; options: Record<string, unknown> };

/** The result of Auth work run under the response budget: late results are never returned. */
export type Bounded<T> = { done: true; value: T } | { done: false };

/**
 * Runs cookie-backed Auth work (sign-up, password reset, password change, sign-out, reading the
 * current session) for server actions inside one authentication budget phase (auth-budget.ts).
 * Every cookie write the library wants is buffered, and the buffer is applied only when:
 * - the work finished before the phase deadline (late work can never publish cookies);
 * - the budget was not exhausted (phase.spent()): an answer the budget gave in Auth's place is
 *   not Auth's answer, so the library's conclusion from it, such as "the session is gone", is
 *   not acted on. An earlier attempt that merely timed out does not count: a retry that got
 *   Auth's rotated session within the deadline is stored, or the browser would keep a
 *   superseded refresh token;
 * - the final state holds a session written in this phase (applied together with its chunk
 *   removals, in order).
 *
 * A buffer that only removes the session is never applied implicitly: an intentional sign-out
 * clears this browser's cookies explicitly (clearSessionCookies), and an authoritative refusal
 * is applied by the proxy on the next request. Budget exhaustion therefore never clears cookies.
 */
export async function withSessionClient<T>(
  work: (supabase: SupabaseClient) => Promise<T>,
): Promise<Bounded<T>> {
  serverOnly();
  // Read the request first: it marks the route dynamic, so nothing auth-related is prerendered.
  const store = await cookies();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  const origin = await requestOrigin();
  const original = store.getAll();
  const pending: CookieToSet[] = [];
  // The library sees its own buffered writes within this phase, as it would with real cookies.
  const view = () => {
    const merged = new Map(original.map((c) => [c.name, c.value]));
    for (const c of pending) {
      if (c.value) merged.set(c.name, c.value);
      else merged.delete(c.name);
    }
    return [...merged].map(([name, value]) => ({ name, value }));
  };
  const phase = createAuthPhase();
  const supabase = createServerClient(config.url, config.publishableKey, {
    global: { fetch: phase.fetch },
    cookieOptions: enforceCookiePolicy({}, origin),
    cookies: {
      getAll: view,
      setAll: (toSet) => {
        for (const c of toSet) pending.push(c as CookieToSet);
      },
    },
  });
  const result = await phase.within(() => work(supabase));
  // Judged on the final state: a refresh followed by a sign-out ends with no session, and is
  // not applied; a refresh (with its chunk removals) ends with the new session, and is.
  const written = new Set(pending.map((c) => c.name));
  const establishesSession = view().some((c) => isSessionCookieName(c.name) && written.has(c.name));
  if (result.done && !phase.spent() && establishesSession) {
    try {
      for (const { name, value, options } of pending)
        store.set(name, value, enforceCookiePolicy(options, origin));
    } catch {
      // Server components cannot write cookies; proxy.ts refreshes sessions instead.
    }
  }
  return result;
}

export type Claims = JwtClaims & { sub: string };

/**
 * The typed authentication outcome for this request (auth-outcome.ts). Identity comes only from
 * here. Cookie writes the library wants (a refreshed session, or the removal after an
 * authoritative refusal) are applied only for `signed_in`/`signed_out`: a transient failure never
 * changes this browser's cookies. A same-session refresh collision is retried once, and the whole
 * check runs inside one authentication budget phase (auth-budget.ts).
 */
export async function currentAuth(): Promise<AuthOutcome<Claims>> {
  serverOnly();
  const store = await cookies();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  const origin = await requestOrigin();
  const original = store.getAll();
  let pending: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const phase = createAuthPhase();
  const outcome = await phase.run(() =>
    withRefreshRetry<Claims>(async () => {
      pending = [];
      const supabase = createServerClient(config.url, config.publishableKey, {
        global: { fetch: phase.fetch },
        cookieOptions: enforceCookiePolicy({}, origin),
        cookies: {
          getAll: () => original,
          setAll: (toSet) => {
            for (const c of toSet) pending.push(c as (typeof pending)[number]);
          },
        },
      });
      try {
        return authOutcome<Claims>(
          (await supabase.auth.getClaims()) as { data: { claims?: Claims } | null; error: unknown },
        );
      } catch (thrown) {
        return authOutcome<Claims>({ thrown });
      }
    }),
  );
  if (outcome.kind !== 'unavailable') {
    try {
      for (const { name, value, options } of pending)
        store.set(name, value, enforceCookiePolicy(options, origin));
    } catch {
      // Server components cannot write cookies; proxy.ts refreshes sessions instead.
    }
  }
  return outcome;
}

/**
 * The verified claims of the signed-in person, or null when signed out. Throws
 * AuthUnavailableError when Auth could not answer, so no caller can mistake an outage for a
 * sign-out. Prefer currentAuth() where the three cases are handled separately.
 */
export async function currentClaims(): Promise<Claims | null> {
  const outcome = await currentAuth();
  if (outcome.kind === 'unavailable') throw new AuthUnavailableError(outcome.reason);
  return outcome.kind === 'signed_in' ? outcome.claims : null;
}

export class AuthUnavailableError extends Error {
  constructor(readonly reason: string) {
    super('Authentication is temporarily unavailable');
    this.name = 'AuthUnavailableError';
  }
}

/** Session cookie names written by @supabase/ssr, including every chunk. */
export const isSessionCookieName = (name: string) =>
  /^sb-.+-auth-token(\.\d+)?$/.test(name) || /^sb-.+-auth-token-code-verifier$/.test(name);

/**
 * Expires every Supabase session cookie on this browser, whatever the provider answered. Used
 * when server-side revocation fails: this device is signed out even though the session itself
 * could not be confirmed ended. Server actions and route handlers only.
 */
export async function clearSessionCookies() {
  const store = await cookies();
  const origin = await requestOrigin();
  for (const { name } of store.getAll())
    if (isSessionCookieName(name))
      store.set(name, '', { ...enforceCookiePolicy({}, origin), maxAge: 0 });
}

/**
 * Runs Auth work on a client with no cookie storage (password sign-in, verifying an email link,
 * retiring a session): it cannot replace or end the session already on this device. The work runs
 * inside one authentication budget phase with its deadline enforced; a late result is discarded
 * (`{ done: false }`), so it can never reach a session commit. The caller decides what to do with
 * a returned session.
 */
export async function withDetachedAuth<T>(
  work: (auth: SupabaseClient['auth']) => Promise<T>,
): Promise<Bounded<T>> {
  serverOnly();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  const phase = createAuthPhase();
  const client = createClient(config.url, config.publishableKey, {
    global: { fetch: phase.fetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return phase.within(() => work(client.auth));
}

/**
 * A stable, opaque label for the signed-in account, used only to keep each account's browser
 * state apart (S2 containment). Derived from the verified user id; reveals nothing else.
 */
export function accountMarker(sub: string): string {
  return createHash('sha256').update(`wealth-advisor:account:${sub}`).digest('hex').slice(0, 32);
}

type StagedSession = { userId: string; cookies: CookieToSet[] };

/**
 * Establishes a session for the given tokens WITHOUT touching this browser's cookies: the
 * library validates the access token with the Auth server and the cookies it would write are only
 * collected. Returns null unless the session is valid and belongs to `expectedUserId`.
 */
export async function stageSession(
  tokens: { access_token: string; refresh_token: string },
  expectedUserId: string,
): Promise<StagedSession | null> {
  serverOnly();
  const config = authConfig();
  if (!config) return null;
  const origin = await requestOrigin();
  const collected: CookieToSet[] = [];
  const phase = createAuthPhase();
  const staging = createServerClient(config.url, config.publishableKey, {
    global: { fetch: phase.fetch },
    cookieOptions: enforceCookiePolicy({}, origin),
    cookies: {
      getAll: () => [],
      setAll: (toSet) => {
        for (const c of toSet) collected.push(c as CookieToSet);
      },
    },
  });
  try {
    // Bounded: a validation still running at the deadline is abandoned, and its cookies (which
    // only exist in `collected`) are never returned, so they can never be committed.
    const result = await phase.within(() => staging.auth.setSession(tokens));
    if (!result.done) return null;
    const { data, error } = result.value;
    if (error || !data.session || data.user?.id !== expectedUserId) return null;
  } catch {
    return null;
  }
  const written = collected.filter((c) => c.value);
  if (!written.length || !written.every((c) => isSessionCookieName(c.name))) return null;
  return { userId: expectedUserId, cookies: collected };
}

/**
 * Replaces this browser's session cookies with a staged session in one step: every existing
 * session cookie (and chunk) the staged session does not overwrite is expired, then the staged
 * cookies are written with the cookie policy. Server actions and route handlers only.
 */
export async function commitStagedSession(staged: StagedSession) {
  const store = await cookies();
  const origin = await requestOrigin();
  const incoming = new Set(staged.cookies.map((c) => c.name));
  for (const { name } of store.getAll())
    if (isSessionCookieName(name) && !incoming.has(name))
      store.set(name, '', { ...enforceCookiePolicy({}, origin), maxAge: 0 });
  for (const { name, value, options } of staged.cookies)
    store.set(name, value, enforceCookiePolicy(options, origin));
}

/**
 * The access token of the session currently in this browser's cookies, or null when there is
 * none. Throws AuthUnavailableError when Auth could not answer within the budget (reading the
 * session may need a refresh), so a caller never mistakes an outage for "no session".
 */
export async function currentAccessToken(): Promise<string | null> {
  const result = await withSessionClient((supabase) => supabase.auth.getSession());
  if (!result.done) throw new AuthUnavailableError('auth_deadline');
  const { data, error } = result.value;
  if (error && isServiceFailure(error)) throw new AuthUnavailableError('auth_unreachable');
  return data.session?.access_token ?? null;
}

/**
 * Ends one specific session server-side by its access token, without reading or writing this
 * browser's cookies. True only when the Auth server confirmed it.
 */
export async function retireSession(accessToken: string): Promise<boolean> {
  try {
    const result = await withDetachedAuth((auth) => auth.admin.signOut(accessToken, 'local'));
    return result.done && !result.value.error;
  } catch {
    return false;
  }
}
