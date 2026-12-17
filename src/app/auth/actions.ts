'use server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { recentlyAuthenticated } from '@/lib/supabase/access';
import { isServiceFailure } from '@/lib/supabase/auth-outcome';
import { bindingMatches } from '@/lib/supabase/form-binding';
import {
  AuthUnavailableError,
  clearSessionCookies,
  commitStagedSession,
  currentAccessToken,
  currentAuth,
  isSameOriginSubmission,
  requestOrigin,
  retireSession,
  stageSession,
  withDetachedAuth,
  withSessionClient,
} from '@/lib/supabase/server';
import type { AuthError, SignedOutOutcome } from './messages';

/**
 * Server actions for sign-up, sign-in, recovery, password change and sign-out. Next.js checks
 * the Origin of every server action (CSRF); the session-changing actions below also require an
 * exact same-origin Origin header themselves and a form bound to the session it was rendered for
 * (form-binding.ts), both checked before any token, session or account is touched. Messages are fixed codes from messages.ts: nothing a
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

/**
 * The session to retire after a successful sign-in or link switch, read before anything
 * changes. When Auth cannot answer within the budget, nothing is changed.
 */
async function previousAccessToken(path: string): Promise<string | null> {
  try {
    return await currentAccessToken();
  } catch (error) {
    if (error instanceof AuthUnavailableError) fail(path, 'auth_unavailable');
    throw error;
  }
}

/**
 * Password sign-in, including while another session (the same account or another one) is on
 * this device. Defined behavior (docs/AUTH_PERSISTENCE_PLAN.md, "Account switching"):
 * 1. a failed sign-in (wrong password, unconfirmed address, rate limit, outage) changes nothing:
 *    the credentials are checked on a detached client that never touches this browser's cookies;
 * 2. the new session is staged and validated before any cookie changes, as for email links;
 * 3. only then are its cookies committed, replacing whatever session was here;
 * 4. the session that was here before is retired server-side, and a failure is reported honestly.
 *
 * The form is bound to the session (or signed-out state) /login was rendered for. A form left
 * open while another tab signed in, switched or signed out is refused first, before the
 * credentials are even read, so it can neither replace nor retire the session now present.
 */
export async function signIn(form: FormData) {
  // Refuses on a non-same-origin request, an Auth outage, or a stale form; returns the claims
  // of the session present now (null when signed out).
  const before = await requireBoundSubmission(form, 'sign-in', '/login');
  const input = z.object({ email, password: z.string().min(1).max(128) }).safeParse({
    email: form.get('email'),
    password: form.get('password'),
  });
  if (!input.success) fail('/login', 'invalid_credentials');
  // Read before anything changes: this is the session to retire after a successful sign-in.
  const previousToken = before ? await previousAccessToken('/login') : null;

  const checked = await withDetachedAuth((auth) => auth.signInWithPassword(input.data));
  // No answer within the budget: this device is unchanged (the credentials were checked on a
  // detached client), and nothing is claimed about the credentials.
  if (!checked.done) fail('/login', 'auth_unavailable');
  const { data, error } = checked.value;
  if (error) {
    const code = codeOf(error);
    if (code === 'email_not_confirmed') fail('/login', 'email_not_confirmed');
    if (code === 'over_request_rate_limit') fail('/login', 'rate_limited');
    // An outage is not a wrong password.
    if (isServiceFailure(error)) fail('/login', 'auth_unavailable');
    fail('/login', 'invalid_credentials');
  }
  if (!data.session || !data.user) fail('/login', 'signin_incomplete');

  const staged = await stageSession(
    { access_token: data.session.access_token, refresh_token: data.session.refresh_token },
    data.user.id,
  );
  if (!staged) {
    // Nothing changed here; do not leave the unused new session alive on the server.
    await retireSession(data.session.access_token);
    fail('/login', 'signin_incomplete');
  }
  await commitStagedSession(staged);
  if (!before) redirect('/');
  const retired = previousToken !== null && (await retireSession(previousToken));
  redirect(retired ? '/' : '/account?previous=unconfirmed_password');
}

export async function signUp(form: FormData) {
  if (!(await isSameOriginSubmission())) fail('/register', 'request_refused');
  const input = z.object({ email, password, confirm: z.string() }).safeParse({
    email: form.get('email'),
    password: form.get('password'),
    confirm: form.get('confirm'),
  });
  if (!input.success) fail('/register', 'weak_password');
  if (input.data.password !== input.data.confirm) fail('/register', 'password_mismatch');
  const origin = await requestOrigin();
  const result = await withSessionClient((supabase) =>
    supabase.auth.signUp({
      email: input.data.email,
      password: input.data.password,
      options: { emailRedirectTo: new URL('/auth/confirm', origin).toString() },
    }),
  );
  if (!result.done) fail('/register', 'unavailable');
  const { error } = result.value;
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
  if (!(await isSameOriginSubmission())) fail('/forgot-password', 'request_refused');
  const input = email.safeParse(form.get('email'));
  if (input.success) {
    const origin = await requestOrigin();
    // Errors (and an answer that does not arrive in time) are not reported: the answer is the
    // same whether or not the address exists.
    await withSessionClient((supabase) =>
      supabase.auth.resetPasswordForEmail(input.data, {
        redirectTo: new URL('/auth/confirm', origin).toString(),
      }),
    );
  }
  redirect('/check-email?for=reset');
}

/**
 * Refuses a submission that is not exactly same-origin, or whose form was rendered for a
 * different session (or for a signed-out browser) than the one present now. Returns the
 * verified claims of the current session.
 */
async function requireBoundSubmission(
  form: FormData,
  purpose: Parameters<typeof bindingMatches>[2],
  refusedPath: string,
  changedError: AuthError = 'session_changed',
) {
  if (!(await isSameOriginSubmission())) fail(refusedPath, 'request_refused');
  const outcome = await currentAuth();
  // Auth could not answer: refuse before any token, session or account is touched, and keep the
  // session (an outage is never a sign-out).
  if (outcome.kind === 'unavailable') fail(refusedPath, 'auth_unavailable');
  const claims = outcome.kind === 'signed_in' ? outcome.claims : null;
  if (!bindingMatches(form.get('binding'), claims, purpose)) fail(refusedPath, changedError);
  return claims;
}

/** Sensitive: needs a sign-in (or recovery link) from the last ten minutes. */
export async function updatePassword(form: FormData) {
  const claims = await requireBoundSubmission(form, 'update-password', '/reset-password');
  if (!claims) redirect('/login');
  const input = z
    .object({ password, confirm: z.string() })
    .safeParse({ password: form.get('password'), confirm: form.get('confirm') });
  if (!input.success) fail('/reset-password', 'weak_password');
  if (input.data.password !== input.data.confirm) fail('/reset-password', 'password_mismatch');
  if (!recentlyAuthenticated(claims, new Date())) fail('/login', 'reauthenticate');
  const changed = await withSessionClient((supabase) =>
    supabase.auth.updateUser({ password: input.data.password }),
  );
  // No answer in time, or Auth failed mid-request: the change may or may not have been saved.
  if (!changed.done) fail('/reset-password', 'password_unconfirmed');
  const { error } = changed.value;
  if (error) {
    const code = codeOf(error);
    if (code === 'weak_password' || code === 'same_password')
      fail('/reset-password', 'weak_password');
    if (code === 'reauthentication_needed') fail('/login', 'reauthenticate');
    if (isServiceFailure(error)) fail('/reset-password', 'password_unconfirmed');
    fail('/reset-password', 'unavailable');
  }
  // A changed password ends every other session. The two outcomes are reported separately:
  // the password change stands even when revoking the other sessions fails or times out.
  const others = await withSessionClient((supabase) => supabase.auth.signOut({ scope: 'others' }));
  const othersEnded = others.done && !others.value.error;
  redirect(othersEnded ? '/account?updated=password' : '/account?updated=password&others=failed');
}

export async function signOut(form: FormData) {
  const claims = await requireBoundSubmission(form, 'sign-out', '/account');
  if (!claims) redirect('/login');
  const scope = form.get('scope') === 'global' ? 'global' : 'local';
  // Revokes the refresh token(s) server-side, within the authentication budget.
  const revoked = await withSessionClient((supabase) => supabase.auth.signOut({ scope }));
  // Signing out is intentional: this device's cookies are always removed explicitly, whatever
  // the provider answered (the bounded runner never applies a removal by itself).
  await clearSessionCookies();
  // Never report a revocation the server did not confirm in time.
  const confirmed = revoked.done && !revoked.value.error;
  const outcome: SignedOutOutcome = confirmed
    ? scope
    : scope === 'global'
      ? 'global_failed'
      : 'local_unconfirmed';
  redirect(`/login?signed_out=${outcome}`);
}

const LINK_DESTINATION = { email: '/', recovery: '/reset-password' } as const;
/** Where the honest "previous session not confirmed ended" message is shown. */
const LINK_DESTINATION_PREVIOUS_UNCONFIRMED = {
  email: '/account?previous=unconfirmed',
  recovery: '/reset-password?previous=unconfirmed',
} as const;
/** When the link's token was used but its session could not be established. */
const LINK_RECOVERY: Record<'email' | 'recovery', AuthError> = {
  email: 'link_confirmed_signin',
  recovery: 'link_used_retry',
};

/**
 * Consumes an email link's one-time token. Only reachable as an exact same-origin POST from the
 * /auth/confirm page after the person clicks, with a form bound to the session (or signed-out
 * state) that page was rendered for; opening the link itself changes nothing. The destination is
 * fixed by the link type.
 *
 * Order matters, so a failure never leaves the browser worse off than before:
 * 1. origin and session binding are checked before the token is consumed;
 * 2. the token is verified on a detached client (no cookies), so a bad link changes nothing;
 * 3. the new session is staged and validated with the Auth server without touching cookies;
 *    if that fails, the browser's existing session is kept and the page says what to do next;
 * 4. only then are the new session's cookies committed, replacing the previous ones;
 * 5. the previous account's session is retired separately, and a failure is reported honestly.
 */
export async function confirmEmailLink(form: FormData) {
  const before = await requireBoundSubmission(
    form,
    'confirm-link',
    '/login',
    'link_session_changed',
  );
  const input = z
    .object({
      token_hash: z.string().regex(/^[A-Za-z0-9_-]{8,512}$/),
      type: z.enum(['email', 'recovery']),
    })
    .safeParse({ token_hash: form.get('token_hash'), type: form.get('type') });
  if (!input.success) fail('/login', 'link_invalid');
  // Read before anything changes: this is the session to retire after a successful switch.
  const previousToken = before ? await previousAccessToken('/login') : null;

  const verified = await withDetachedAuth((auth) => auth.verifyOtp(input.data));
  // Auth did not answer in time, or failed itself: the link may or may not have been used, so
  // this is never reported as an invalid link. Nothing changed on this device.
  if (!verified.done || (verified.value.error && isServiceFailure(verified.value.error)))
    fail('/login', 'link_unconfirmed');
  const { data, error } = verified.value;
  if (error || !data.session || !data.user) fail('/login', 'link_invalid');

  // The token is used from here on. Stage the replacement without touching this browser.
  const staged = await stageSession(
    { access_token: data.session.access_token, refresh_token: data.session.refresh_token },
    data.user.id,
  );
  if (!staged) fail(before ? '/account' : '/login', LINK_RECOVERY[input.data.type]);

  await commitStagedSession(staged);
  // Whoever was signed in before (another account, or the same one) is replaced: retire it.
  const retired = !before || (previousToken !== null && (await retireSession(previousToken)));
  redirect(
    retired
      ? LINK_DESTINATION[input.data.type]
      : LINK_DESTINATION_PREVIOUS_UNCONFIRMED[input.data.type],
  );
}
