'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { recentlyAuthenticated } from '@/lib/supabase/access';
import {
  clearSessionCookies,
  createDetachedAuthClient,
  createSupabaseServerClient,
  currentClaims,
  requestOrigin,
} from '@/lib/supabase/server';
import type { AuthError, SignedOutOutcome } from './messages';

/**
 * Server actions for sign-up, sign-in, recovery, password change and sign-out. Next.js checks
 * the Origin of every server action (CSRF). Messages are fixed codes from messages.ts: nothing a
 * person typed or the provider returned is reflected back.
 */

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(12).max(128);

function fail(path: string, error: AuthError): never {
  redirect(`${path}?error=${error}`);
}

function codeOf(error: unknown): string {
  return typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
}

export async function signIn(form: FormData) {
  const input = z.object({ email, password: z.string().min(1).max(128) }).safeParse({
    email: form.get('email'),
    password: form.get('password'),
  });
  if (!input.success) fail('/login', 'invalid_credentials');
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword(input.data);
  if (error) {
    const code = codeOf(error);
    if (code === 'email_not_confirmed') fail('/login', 'email_not_confirmed');
    if (code === 'over_request_rate_limit') fail('/login', 'rate_limited');
    fail('/login', 'invalid_credentials');
  }
  redirect('/');
}

export async function signUp(form: FormData) {
  const input = z.object({ email, password, confirm: z.string() }).safeParse({
    email: form.get('email'),
    password: form.get('password'),
    confirm: form.get('confirm'),
  });
  if (!input.success) fail('/register', 'weak_password');
  if (input.data.password !== input.data.confirm) fail('/register', 'password_mismatch');
  const origin = await requestOrigin();
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signUp({
    email: input.data.email,
    password: input.data.password,
    options: { emailRedirectTo: new URL('/auth/confirm', origin).toString() },
  });
  if (error) {
    const code = codeOf(error);
    if (code === 'weak_password') fail('/register', 'weak_password');
    if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit')
      fail('/register', 'rate_limited');
    fail('/register', 'unavailable');
  }
  // The same answer whether or not the address already has an account (no enumeration).
  redirect('/check-email');
}

export async function requestPasswordReset(form: FormData) {
  const input = email.safeParse(form.get('email'));
  if (input.success) {
    const origin = await requestOrigin();
    const supabase = await createSupabaseServerClient();
    // Errors are not reported: the answer is the same whether or not the address exists.
    await supabase.auth.resetPasswordForEmail(input.data, {
      redirectTo: new URL('/auth/confirm', origin).toString(),
    });
  }
  redirect('/check-email?for=reset');
}

/** Sensitive: needs a sign-in (or recovery link) from the last ten minutes. */
export async function updatePassword(form: FormData) {
  const input = z
    .object({ password, confirm: z.string() })
    .safeParse({ password: form.get('password'), confirm: form.get('confirm') });
  if (!input.success) fail('/reset-password', 'weak_password');
  if (input.data.password !== input.data.confirm) fail('/reset-password', 'password_mismatch');
  const claims = await currentClaims();
  if (!claims) redirect('/login');
  if (!recentlyAuthenticated(claims, new Date())) fail('/login', 'reauthenticate');
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password: input.data.password });
  if (error) {
    const code = codeOf(error);
    if (code === 'weak_password' || code === 'same_password')
      fail('/reset-password', 'weak_password');
    if (code === 'reauthentication_needed') fail('/login', 'reauthenticate');
    fail('/reset-password', 'unavailable');
  }
  // A changed password ends every other session. The two outcomes are reported separately:
  // the password change stands even when revoking the other sessions fails.
  const { error: othersError } = await supabase.auth.signOut({ scope: 'others' });
  redirect(othersError ? '/account?updated=password&others=failed' : '/account?updated=password');
}

export async function signOut(form: FormData) {
  const scope = form.get('scope') === 'global' ? 'global' : 'local';
  const supabase = await createSupabaseServerClient();
  // Revokes the refresh token(s) server-side; on success the library expires every cookie chunk.
  const { error } = await supabase.auth.signOut({ scope });
  let outcome: SignedOutOutcome = scope;
  if (error) {
    // Never report a revocation the server did not confirm. This device is still signed out:
    // its cookies are removed here, and the page says what could not be confirmed.
    await clearSessionCookies();
    outcome = scope === 'global' ? 'global_failed' : 'local_unconfirmed';
  }
  redirect(`/login?signed_out=${outcome}`);
}

const LINK_DESTINATION = { email: '/', recovery: '/reset-password' } as const;

/**
 * Consumes an email link's one-time token. Only reachable as a same-origin POST from the
 * /auth/confirm page after the person clicks (Next.js checks the Origin of server actions);
 * opening the link itself changes nothing. The destination is fixed by the link type.
 *
 * The token is verified on a detached client first, so an invalid, expired or reused link leaves
 * the current session untouched. Only then is any previous session on this device ended and the
 * link's account signed in: switching accounts is explicit on the page that posts here.
 */
export async function confirmEmailLink(form: FormData) {
  const input = z
    .object({
      token_hash: z.string().regex(/^[A-Za-z0-9_-]{8,512}$/),
      type: z.enum(['email', 'recovery']),
    })
    .safeParse({ token_hash: form.get('token_hash'), type: form.get('type') });
  if (!input.success) fail('/login', 'link_invalid');
  const { data, error } = await createDetachedAuthClient().auth.verifyOtp(input.data);
  if (error || !data.session) fail('/login', 'link_invalid');

  const supabase = await createSupabaseServerClient();
  if (await currentClaims()) {
    // End the previous account's session on this device before signing the new one in.
    const { error: outError } = await supabase.auth.signOut({ scope: 'local' });
    if (outError) await clearSessionCookies();
  }
  const { error: setError } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (setError) fail('/login', 'unavailable');
  redirect(LINK_DESTINATION[input.data.type]);
}
