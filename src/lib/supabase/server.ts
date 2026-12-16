import { createHash } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import { createClient, type JwtPayload as JwtClaims } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { createAuthPhase } from './auth-budget';
import { authOutcome, withRefreshRetry, type AuthOutcome } from './auth-outcome';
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

export async function createSupabaseServerClient() {
  serverOnly();
  // Read the request first: it marks the route dynamic, so nothing auth-related is prerendered.
  const store = await cookies();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  const origin = await requestOrigin();
  return createServerClient(config.url, config.publishableKey, {
    // Per-attempt timeouts and an 8 s budget for everything this client does (auth-budget.ts).
    global: { fetch: createAuthPhase().fetch },
    cookieOptions: enforceCookiePolicy({}, origin),
    cookies: {
      getAll: () => store.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet)
            store.set(name, value, enforceCookiePolicy(options, origin));
        } catch {
          // Server components cannot write cookies; proxy.ts refreshes sessions instead.
        }
      },
    },
  });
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
 * An Auth client with no cookie storage: verifying an email link with it cannot replace or end
 * the session already on this device. The caller decides what to do with the returned session.
 */
export function createDetachedAuthClient() {
  serverOnly();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  return createClient(config.url, config.publishableKey, {
    global: { fetch: createAuthPhase().fetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * A stable, opaque label for the signed-in account, used only to keep each account's browser
 * state apart (S2 containment). Derived from the verified user id; reveals nothing else.
 */
export function accountMarker(sub: string): string {
  return createHash('sha256').update(`wealth-advisor:account:${sub}`).digest('hex').slice(0, 32);
}

type CookieToSet = { name: string; value: string; options: Record<string, unknown> };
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
  const staging = createServerClient(config.url, config.publishableKey, {
    global: { fetch: createAuthPhase().fetch },
    cookieOptions: enforceCookiePolicy({}, origin),
    cookies: {
      getAll: () => [],
      setAll: (toSet) => {
        for (const c of toSet) collected.push(c as CookieToSet);
      },
    },
  });
  try {
    const { data, error } = await staging.auth.setSession(tokens);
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

/** The access token of the session currently in this browser's cookies, or null. */
export async function currentAccessToken(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Ends one specific session server-side by its access token, without reading or writing this
 * browser's cookies. True only when the Auth server confirmed it.
 */
export async function retireSession(accessToken: string): Promise<boolean> {
  try {
    const { error } = await createDetachedAuthClient().auth.admin.signOut(accessToken, 'local');
    return !error;
  } catch {
    return false;
  }
}
