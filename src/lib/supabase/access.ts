/**
 * Which routes need a signed-in person, and what "recently signed in" means for sensitive
 * operations (docs/AUTH_PERSISTENCE_PLAN.md §2, S2). Pure: used by proxy.ts and server actions.
 */

/** Reachable without signing in. Everything else, every API route included, needs a session. */
const PUBLIC_PAGES = new Set([
  '/login',
  '/register',
  '/forgot-password',
  '/check-email',
  '/privacy',
]);
const PUBLIC_PREFIXES = ['/auth/confirm'];
/**
 * Signed-in people are sent home from these. /login stays reachable when signed in, because a
 * sensitive operation can ask a signed-in person to sign in again (recent authentication).
 */
const SIGNED_OUT_ONLY = new Set(['/register']);

export type Access = 'public' | 'signed-out-only' | 'protected';

export function routeAccess(pathname: string): Access {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (SIGNED_OUT_ONLY.has(path)) return 'signed-out-only';
  if (PUBLIC_PAGES.has(path)) return 'public';
  if (PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return 'public';
  return 'protected';
}

export const isApiRoute = (pathname: string) => pathname === '/api' || pathname.startsWith('/api/');

/** Ten minutes, per the plan's recent-authentication rule. */
export const RECENT_AUTH_SECONDS = 10 * 60;

interface AmrEntry {
  method?: unknown;
  timestamp?: unknown;
}

/**
 * True when the session's most recent authentication (any method in `methods`, or any method
 * when omitted) happened within `maxAgeSeconds`. Reads the verified JWT's `amr` claim, which
 * Supabase Auth fills with the method and Unix time of each authentication.
 */
export function recentlyAuthenticated(
  claims: { amr?: unknown } | null | undefined,
  now: Date,
  maxAgeSeconds = RECENT_AUTH_SECONDS,
  methods?: readonly string[],
): boolean {
  if (!claims || !Array.isArray(claims.amr)) return false;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  return (claims.amr as AmrEntry[]).some(
    (a) =>
      typeof a?.method === 'string' &&
      typeof a?.timestamp === 'number' &&
      Number.isFinite(a.timestamp) &&
      (!methods || methods.includes(a.method)) &&
      a.timestamp <= nowSeconds + 60 &&
      nowSeconds - a.timestamp <= maxAgeSeconds,
  );
}
