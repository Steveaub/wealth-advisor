import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Binds a sensitive form to the session that was present when the server rendered it, so a form
 * rendered for one account can never act on another account (or on a new sign-in) if the
 * browser's session changes in another tab before the form is submitted.
 *
 * The hidden value is a digest of the purpose and the verified session's `session_id` claim (or a
 * fixed "signed-out" value). It is never used to identify anyone: identity and authorization come
 * only from the verified session cookie at submission. The server recomputes the value from that
 * session and refuses the request when they differ, before any token, session or account is
 * touched. A forged value can therefore only cause a refusal, never grant access.
 */

export type FormPurpose = 'confirm-link' | 'update-password' | 'sign-out' | 'sign-in';

export const SIGNED_OUT_BINDING = 'signed-out';

/** The binding for this session, or null when the session has no usable session id. */
export function formBinding(
  claims: { session_id?: unknown } | null | undefined,
  purpose: FormPurpose,
): string | null {
  if (!claims) return SIGNED_OUT_BINDING;
  const sid = claims.session_id;
  if (typeof sid !== 'string' || !sid) return null;
  return createHash('sha256').update(`wealth-advisor:form:${purpose}:${sid}`).digest('base64url');
}

/** True only when the submitted binding equals the one for the session present now. */
export function bindingMatches(
  submitted: unknown,
  claims: { session_id?: unknown } | null | undefined,
  purpose: FormPurpose,
): boolean {
  const expected = formBinding(claims, purpose);
  if (expected === null || typeof submitted !== 'string') return false;
  const a = Buffer.from(submitted);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
