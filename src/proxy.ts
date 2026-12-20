import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isApiRoute, routeAccess } from '@/lib/supabase/access';
import { createAuthPhase } from '@/lib/supabase/auth-budget';
import { authOutcome, withRefreshRetry, type AuthOutcome } from '@/lib/supabase/auth-outcome';
import { authConfig, enforceCookiePolicy, trustedOrigin } from '@/lib/supabase/config';

/**
 * Runs before every page and API route (static assets excluded by the matcher):
 * 1. refreshes the Supabase session through getClaims and writes refreshed cookies with the
 *    HttpOnly/Secure/SameSite policy, both to the request (for server components) and response;
 * 2. requires a signed-in person for every route except the auth pages, /auth/confirm and
 *    /privacy: pages redirect to /login, API routes answer 401;
 * 3. fails closed (503) when sign-in is not configured or the origin cannot be trusted;
 * 4. keeps a transient Auth failure apart from a sign-out (auth-outcome.ts): when Auth cannot be
 *    reached, answers 5xx, rate-limits, or a same-session refresh collides (HTTP 409, retried
 *    once), protected routes answer 503 with Retry-After and the session cookies are left exactly
 *    as they were. Only an authoritative refusal removes them.
 * 5. bounds the whole check by the authentication response budget (auth-budget.ts, S3.2b-1):
 *    per-attempt timeouts, an 8 s deadline and at most two refresh requests, so a hung Auth
 *    server answers 503 promptly instead of holding the request for auth-js's 30 s backoff.
 */
type Pending = {
  cookies: { name: string; value: string; options: Record<string, unknown> }[];
  headers: Record<string, string>;
};

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const access = routeAccess(pathname);
  const config = authConfig();
  const origin = trustedOrigin(request.headers.get('host'));
  // S3.2b §2.1: an API write the proxy answers never reached its handler, so it says so.
  const write = isApiRoute(pathname) && (request.method === 'PUT' || request.method === 'DELETE');
  if (!config || !origin) {
    if (access === 'public') return NextResponse.next();
    return unavailable(pathname, 'Sign-in is not configured for this deployment.', false, write);
  }

  // Each attempt starts from the browser's cookies as sent and only records what the library
  // wants to write; nothing reaches the request or response until the outcome is known.
  const original = request.cookies.getAll();
  let pending: Pending = { cookies: [], headers: {} };
  const phase = createAuthPhase();
  const outcome: AuthOutcome = await phase.run(() =>
    withRefreshRetry(async () => {
      pending = { cookies: [], headers: {} };
      const supabase = createServerClient(config.url, config.publishableKey, {
        global: { fetch: phase.fetch },
        cookieOptions: enforceCookiePolicy({}, origin),
        cookies: {
          getAll: () => original,
          setAll: (toSet, cacheHeaders) => {
            for (const c of toSet) pending.cookies.push(c as Pending['cookies'][number]);
            Object.assign(pending.headers, cacheHeaders ?? {});
          },
        },
      });
      // getClaims verifies the token and refreshes an expired session; do not run code between
      // creating the client and this call (Supabase SSR guidance).
      try {
        return authOutcome(await supabase.auth.getClaims());
      } catch (thrown) {
        return authOutcome({ thrown });
      }
    }),
  );

  if (outcome.kind === 'unavailable') {
    // The session may still be valid: keep every cookie as it is and fail closed.
    if (access === 'public') return NextResponse.next();
    return unavailable(pathname, SIGN_IN_UNCHECKED, true, write);
  }

  for (const { name, value } of pending.cookies) request.cookies.set(name, value);
  const response = NextResponse.next({ request });
  for (const { name, value, options } of pending.cookies)
    response.cookies.set(name, value, enforceCookiePolicy(options, origin));
  // Refreshed sessions must never be cached by a shared cache.
  for (const [key, value] of Object.entries(pending.headers)) response.headers.set(key, value);

  const signedIn = outcome.kind === 'signed_in';
  if (access === 'protected' && !signedIn) {
    if (isApiRoute(pathname))
      return withCookies(
        json(401, 'Sign in required.', {
          code: 'sign_in_required',
          ...(write ? { outcome: 'not_committed' } : {}),
        }),
        response,
      );
    const login = new URL('/login', origin);
    return withCookies(NextResponse.redirect(login), response);
  }
  if (access === 'signed-out-only' && signedIn)
    return withCookies(NextResponse.redirect(new URL('/', origin)), response);
  return response;
}

/**
 * Said when Auth could not answer. It claims only what this app knows: it did not clear the
 * session. Whether that session is still valid is exactly what could not be checked.
 */
export const SIGN_IN_UNCHECKED =
  'We couldn’t check your sign-in just now. Your session on this device was not cleared. Try again in a moment.';

function json(status: number, message: string, extra: Record<string, string> = {}) {
  return NextResponse.json(
    { error: message, ...extra },
    { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
  );
}

/** 503, never cached. `transient` adds Retry-After and a machine-readable code for APIs. */
function unavailable(pathname: string, message: string, transient = false, write = false) {
  const res = isApiRoute(pathname)
    ? json(503, message, {
        ...(transient ? { code: 'auth_unavailable' } : {}),
        ...(write ? { outcome: 'not_committed' } : {}),
      })
    : new NextResponse(message, {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
  if (transient) res.headers.set('Retry-After', '2');
  return res;
}

/** Carries refreshed session cookies onto a redirect or error response. */
function withCookies(target: NextResponse, source: NextResponse) {
  for (const cookie of source.cookies.getAll()) target.cookies.set(cookie);
  for (const key of ['cache-control', 'expires', 'pragma'])
    if (source.headers.has(key)) target.headers.set(key, source.headers.get(key)!);
  return target;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
