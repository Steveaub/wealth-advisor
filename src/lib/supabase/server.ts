import { createServerClient } from '@supabase/ssr';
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
