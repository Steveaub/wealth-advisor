/** Fixed, app-authored messages for auth outcomes. Only these codes are ever shown. */
export const AUTH_ERRORS = {
  invalid_credentials: 'That email and password don’t match an account we can sign in.',
  email_not_confirmed: 'Confirm your email first: use the link we sent you.',
  weak_password: 'Use a password of at least 12 characters that you don’t use elsewhere.',
  password_mismatch: 'The two passwords don’t match.',
  rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  link_invalid: 'That link has expired or was already used. Request a new one.',
  // Auth did not answer in time: the link may or may not have been used. Never "invalid".
  link_unconfirmed:
    'We couldn’t check this link just now, so nothing changed on this device. Open the link from your email again in a moment; if it no longer works, request a new one.',
  reauthenticate: 'For your security, sign in again to continue.',
  unavailable: 'That didn’t work. Try again in a moment.',
  // Auth did not answer in time: the change may or may not have been saved.
  password_unconfirmed:
    'We couldn’t confirm whether your new password was saved. Try again in a moment; if signing in with your new password works, it was saved.',
  auth_unavailable:
    'We couldn’t check your sign-in just now, so nothing was changed and your session on this device was not cleared. Try again in a moment.',
  signin_incomplete:
    'We couldn’t finish signing you in, so nothing changed on this device. Try again in a moment.',
  request_refused:
    'That request couldn’t be verified, so nothing was changed. Reload the page and try again.',
  session_changed:
    'You signed in or out in another tab or window, so nothing was changed. Check which account is signed in and try again.',
  link_session_changed:
    'You signed in or out in another tab or window, so the link was not used. Open the link from your email again.',
  link_confirmed_signin:
    'Your email address is confirmed, but we couldn’t sign you in with the link. Nothing else changed on this device. Sign in with your password.',
  link_used_retry:
    'This reset link was used, but we couldn’t sign you in with it. Nothing else changed on this device. Request a new reset link.',
} as const;
export type AuthError = keyof typeof AUTH_ERRORS;

export function authErrorText(code: string | string[] | undefined): string | null {
  return typeof code === 'string' && code in AUTH_ERRORS ? AUTH_ERRORS[code as AuthError] : null;
}

/**
 * What a sign-out actually achieved. Failures say exactly what was and wasn't done: the cookies
 * on this device are always removed, but a server-side revocation is never claimed unconfirmed.
 */
export const SIGNED_OUT = {
  local: { tone: 'notice', text: 'You are signed out.' },
  global: { tone: 'notice', text: 'You are signed out on every device.' },
  local_unconfirmed: {
    tone: 'error',
    text: 'You are signed out on this device, but we couldn’t confirm that your session was ended on our server. Sign in and sign out again, or change your password if this was a shared device.',
  },
  global_failed: {
    tone: 'error',
    text: 'You are signed out on this device, but we couldn’t sign out your other devices. Sign in and choose “Sign out of all devices” again, or change your password.',
  },
} as const;
export type SignedOutOutcome = keyof typeof SIGNED_OUT;

export function signedOutMessage(value: string | string[] | undefined) {
  return typeof value === 'string' && value in SIGNED_OUT
    ? SIGNED_OUT[value as SignedOutOutcome]
    : null;
}

/**
 * Shown after an account switch from an email link when the previous account's session could
 * not be confirmed ended on the server. Its cookies are gone from this device either way.
 */
export const PREVIOUS_SESSION_UNCONFIRMED =
  'You are now signed in with the account from your email link. We couldn’t confirm that the previous account’s session was ended on our server, though it is signed out on this device. Sign in to that account and choose “Sign out of all devices” to make sure.';

/** The same, after signing in with a password while another session was on this device. */
export const PREVIOUS_SESSION_UNCONFIRMED_PASSWORD =
  'You are now signed in. We couldn’t confirm that the session previously on this device was ended on our server, though it is signed out here. Sign in to that account and choose “Sign out of all devices” to make sure.';

/** The message for the `previous` query value an account switch redirects with, if any. */
export function previousSessionMessage(value: string | string[] | undefined): string | null {
  if (value === 'unconfirmed') return PREVIOUS_SESSION_UNCONFIRMED;
  if (value === 'unconfirmed_password') return PREVIOUS_SESSION_UNCONFIRMED_PASSWORD;
  return null;
}
