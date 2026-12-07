import { createHash } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { authConfig, enforceCookiePolicy, trustedOrigin } from './config';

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

export async function createSupabaseServerClient() {
  serverOnly();
  // Read the request first: it marks the route dynamic, so nothing auth-related is prerendered.
  const store = await cookies();
  const config = authConfig();
  if (!config) throw new Error('Sign-in is not configured');
  const origin = await requestOrigin();
  return createServerClient(config.url, config.publishableKey, {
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

/** The verified claims of the signed-in person, or null. Identity comes only from here. */
export async function currentClaims() {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return data.claims;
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
