import { redirect } from 'next/navigation';
import { updatePassword } from '@/app/auth/actions';
import { authErrorText } from '@/app/auth/messages';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';
import { recentlyAuthenticated } from '@/lib/supabase/access';
import { currentClaims } from '@/lib/supabase/server';

export const metadata = { title: 'Choose a new password — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function ResetPasswordPage({ searchParams }: { searchParams: Search }) {
  const claims = await currentClaims();
  if (!claims) redirect('/login');
  // Changing a password needs a sign-in or recovery link from the last ten minutes.
  if (!recentlyAuthenticated(claims, new Date())) redirect('/login?error=reauthenticate');
  const q = await searchParams;
  return (
    <AuthShell
      title="Choose a new password"
      lead="Other devices signed in to your account will be signed out."
      error={authErrorText(q.error)}
    >
      <form action={updatePassword} className={s.form}>
        <Field
          label="New password (at least 12 characters)"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
        />
        <Field
          label="Confirm new password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={12}
        />
        <button type="submit" className={s.primary}>
          Save new password
        </button>
      </form>
    </AuthShell>
  );
}
