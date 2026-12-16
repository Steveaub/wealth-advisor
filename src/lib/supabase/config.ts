/**
 * Supabase Auth configuration and the session-cookie policy (docs/AUTH_PERSISTENCE_PLAN.md §2).
 *
 * The browser never talks to Supabase: every call goes through server code (route handlers,
 * server actions and proxy.ts). So the project URL and publishable key are read at runtime on
 * the server only, never as NEXT_PUBLIC_ build-time values, and session cookies can be HttpOnly.
 */

export interface AuthConfig {
  url: string;
  publishableKey: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopback(hostname: string): boolean {
  return LOOPBACK.has(hostname.toLowerCase());
}

/**
 * The app's trusted public origin: APP_ORIGIN when set (deployments), otherwise only a loopback
 * Host header (local development). Forwarded headers are never trusted. Null means untrusted.
 */
export function trustedOrigin(
  host: string | null | undefined,
  configured: string | undefined = process.env.APP_ORIGIN,
): URL | null {
  const fixed = configured?.trim();
  if (fixed) {
    try {
      const url = new URL(fixed);
      return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname))
        ? new URL(url.origin)
        : null;
    } catch {
      return null;
    }
  }
  if (!host || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return null;
  try {
    const url = new URL(`http://${host}`);
    return isLoopback(url.hostname) ? new URL(url.origin) : null;
  } catch {
    return null;
  }
}

/**
 * The server's Supabase settings, or null when sign-in is not configured. Fails closed on a
 * plain-HTTP non-loopback URL and on a secret key placed where the publishable key belongs.
 */
export function authConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig | null {
  const url = env.SUPABASE_URL?.trim();
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !publishableKey) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.hostname)))
    return null;
  // A privileged key must never be used as the request key.
  if (/^sb_secret_/.test(publishableKey)) return null;
  return { url: parsed.origin, publishableKey };
}

export interface SessionCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
}

/**
 * Attributes for every session cookie and chunk. HttpOnly always; SameSite=Lax; Secure on any
 * HTTPS origin and on any non-loopback origin (so a plain-HTTP deployment fails closed instead
 * of sending sessions in clear). Only local development over http://localhost omits Secure.
 */
export function sessionCookieOptions(origin: URL): SessionCookieOptions {
  const localHttp = origin.protocol === 'http:' && isLoopback(origin.hostname);
  return { httpOnly: true, secure: !localHttp, sameSite: 'lax', path: '/' };
}

/** Overrides whatever the library proposes with the policy above (maxAge and expiry are kept). */
export function enforceCookiePolicy<T extends Record<string, unknown>>(
  options: T | undefined,
  origin: URL,
): T & SessionCookieOptions {
  return { ...(options ?? ({} as T)), ...sessionCookieOptions(origin) };
}

/**
 * Strict same-origin check for state-changing requests: the Origin header must be present and
 * exactly equal to the trusted origin. A missing, "null" or different Origin is refused. Used by
 * the auth server actions in addition to (not instead of) Next.js's own server-action check.
 */
export function isSameOriginRequest(
  originHeader: string | null | undefined,
  host: string | null | undefined,
  configured: string | undefined = process.env.APP_ORIGIN,
): boolean {
  const trusted = trustedOrigin(host, configured);
  return Boolean(trusted && originHeader && originHeader === trusted.origin);
}
