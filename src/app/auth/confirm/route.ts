import { NextResponse, type NextRequest } from 'next/server';
import { createSupabaseServerClient, requestOrigin } from '@/lib/supabase/server';

/**
 * Email links land here: sign-up confirmation (type=email) and password recovery
 * (type=recovery), using the token-hash flow so links work on any device. The destination is
 * fixed by the link type; no caller-supplied redirect is followed (no open redirect).
 */
const DESTINATION = { email: '/', recovery: '/reset-password' } as const;
type LinkType = keyof typeof DESTINATION;

export async function GET(request: NextRequest) {
  const origin = await requestOrigin();
  const tokenHash = request.nextUrl.searchParams.get('token_hash');
  const type = request.nextUrl.searchParams.get('type');
  const failed = NextResponse.redirect(new URL('/login?error=link_invalid', origin));
  if (
    !tokenHash ||
    !/^[A-Za-z0-9_-]{8,512}$/.test(tokenHash) ||
    !(type === 'email' || type === 'recovery')
  )
    return failed;
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error) return failed;
  return NextResponse.redirect(new URL(DESTINATION[type as LinkType], origin));
}
