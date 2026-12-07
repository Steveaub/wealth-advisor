'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { recentlyAuthenticated } from '@/lib/supabase/access';
import { createSupabaseServerClient, currentClaims, requestOrigin } from '@/lib/supabase/server';
import type { AuthError } from './messages';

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
  // A changed password ends every other session.
  await supabase.auth.signOut({ scope: 'others' });
  redirect('/account?updated=password');
}

export async function signOut(form: FormData) {
  const scope = form.get('scope') === 'global' ? 'global' : 'local';
  const supabase = await createSupabaseServerClient();
  // Revokes the refresh token(s) server-side and expires every session cookie chunk.
  await supabase.auth.signOut({ scope });
  redirect(`/login?signed_out=${scope}`);
}
