/** Fixed, app-authored messages for auth outcomes. Only these codes are ever shown. */
export const AUTH_ERRORS = {
  invalid_credentials: 'That email and password don’t match an account we can sign in.',
  email_not_confirmed: 'Confirm your email first: use the link we sent you.',
  weak_password: 'Use a password of at least 12 characters that you don’t use elsewhere.',
  password_mismatch: 'The two passwords don’t match.',
  rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  link_invalid: 'That link has expired or was already used. Request a new one.',
  reauthenticate: 'For your security, sign in again to continue.',
  unavailable: 'That didn’t work. Try again in a moment.',
} as const;
export type AuthError = keyof typeof AUTH_ERRORS;

export function authErrorText(code: string | string[] | undefined): string | null {
  return typeof code === 'string' && code in AUTH_ERRORS ? AUTH_ERRORS[code as AuthError] : null;
}
