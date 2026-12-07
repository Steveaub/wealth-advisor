import { AuthShell } from '@/components/auth/auth-shell';
import { currentClaims } from '@/lib/supabase/server';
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
  try {
    const claims = await currentClaims();
    if (claims) signedInAs = typeof claims.email === 'string' ? claims.email : 'another account';
  } catch {
    signedInAs = null;
  }
  return (
    <AuthShell title="Continue from your email">
      <ConfirmLinkForm signedInAs={signedInAs} />
    </AuthShell>
  );
}
