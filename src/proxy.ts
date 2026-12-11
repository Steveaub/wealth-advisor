import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isApiRoute, routeAccess } from '@/lib/supabase/access';
import { authConfig, enforceCookiePolicy, trustedOrigin } from '@/lib/supabase/config';

/**
 * Runs before every page and API route (static assets excluded by the matcher):
 * 1. refreshes the Supabase session through getClaims and writes refreshed cookies with the
 *    HttpOnly/Secure/SameSite policy, both to the request (for server components) and response;
 * 2. requires a signed-in person for every route except the auth pages, /auth/confirm and
 *    /privacy: pages redirect to /login, API routes answer 401;
 * 3. fails closed (503) when sign-in is not configured or the origin cannot be trusted.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const access = routeAccess(pathname);
  const config = authConfig();
  const origin = trustedOrigin(request.headers.get('host'));
  if (!config || !origin) {
    if (access === 'public') return NextResponse.next();
    return unavailable(pathname);
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(config.url, config.publishableKey, {
    cookieOptions: enforceCookiePolicy({}, origin),
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet, cacheHeaders) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet)
          response.cookies.set(name, value, enforceCookiePolicy(options, origin));
        // Refreshed sessions must never be cached by a shared cache.
        for (const [key, value] of Object.entries(cacheHeaders ?? {}))
          response.headers.set(key, value);
      },
    },
  });

  // getClaims verifies the token and refreshes an expired session; do not run code between
  // creating the client and this call (Supabase SSR guidance).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);

  if (access === 'protected' && !signedIn) {
    if (isApiRoute(pathname)) return withCookies(json(401, 'Sign in required.'), response);
    const login = new URL('/login', origin);
    return withCookies(NextResponse.redirect(login), response);
  }
  if (access === 'signed-out-only' && signedIn)
    return withCookies(NextResponse.redirect(new URL('/', origin)), response);
  return response;
}

function json(status: number, message: string) {
  return NextResponse.json(
    { error: message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

function unavailable(pathname: string) {
  if (isApiRoute(pathname)) return json(503, 'Sign-in is not configured.');
  return new NextResponse('Sign-in is not configured for this deployment.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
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
