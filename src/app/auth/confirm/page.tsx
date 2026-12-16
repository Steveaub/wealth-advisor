import { AuthShell } from '@/components/auth/auth-shell';
import { formBinding } from '@/lib/supabase/form-binding';
import { AUTH_ERRORS } from '@/app/auth/messages';
import { currentAuth } from '@/lib/supabase/server';
import { ConfirmLinkForm } from './confirm-link-form';

/**
 * Where email links land. Opening the link changes nothing: the one-time token stays in the URL
 * fragment (never sent to the server, logs or Referer headers) until the person chooses to
 * continue, which posts it to the confirmEmailLink server action. Works on any device.
 */
export const metadata = {
  title: 'Continue from your email — Wealth Advisor',
  referrer: 'no-referrer',
};

export default async function ConfirmPage() {
  let signedInAs: string | null = null;
  // The form is bound to the session (or signed-out state) present now: if that changes in
  // another tab before the person continues, the server refuses without using the link.
  let binding = '';
  const outcome = await currentAuth().catch(() => ({ kind: 'unavailable' }) as const);
  // Auth could not say who is signed in: offer nothing, so the link stays unused for later.
  if (outcome.kind === 'unavailable')
    return <AuthShell title="Continue from your email" error={AUTH_ERRORS.auth_unavailable} />;
  const claims = outcome.kind === 'signed_in' ? outcome.claims : null;
  if (claims) signedInAs = typeof claims.email === 'string' ? claims.email : 'another account';
  binding = formBinding(claims, 'confirm-link') ?? '';
  return (
    <AuthShell title="Continue from your email">
      <ConfirmLinkForm signedInAs={signedInAs} binding={binding} />
    </AuthShell>
  );
}
