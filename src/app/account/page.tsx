import Link from 'next/link';
import { redirect } from 'next/navigation';
import { signOut } from '@/app/auth/actions';
import { PREVIOUS_SESSION_UNCONFIRMED, authErrorText } from '@/app/auth/messages';
import { AuthShell, authStyles as s } from '@/components/auth/auth-shell';
import { formBinding } from '@/lib/supabase/form-binding';
import { currentClaims } from '@/lib/supabase/server';

export const metadata = { title: 'Your account — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function AccountPage({ searchParams }: { searchParams: Search }) {
  const claims = await currentClaims();
  if (!claims) redirect('/login');
  const q = await searchParams;
  const email = typeof claims.email === 'string' ? claims.email : 'your account';
  return (
    <AuthShell
      title="Your account"
      lead={`Signed in as ${email}. For now your plan is kept only in this browser tab: it survives a reload, but it is cleared when you sign out or close the tab, and it is not saved to your account yet.`}
      notice={
        q.updated !== 'password'
          ? null
          : q.others === 'failed'
            ? 'Password changed.'
            : 'Password changed. Other devices were signed out.'
      }
      error={
        q.updated === 'password' && q.others === 'failed'
          ? 'We couldn’t confirm that your other devices were signed out. Choose “Sign out of all devices” below to make sure.'
          : q.previous === 'unconfirmed'
            ? PREVIOUS_SESSION_UNCONFIRMED
            : authErrorText(q.error)
      }
      footer={
        <>
          <Link href="/">Back to your plan</Link>
          <Link href="/reset-password">Change password</Link>
        </>
      }
    >
      <form action={signOut} className={s.form}>
        <input type="hidden" name="binding" value={formBinding(claims, 'sign-out') ?? ''} />
        <button type="submit" name="scope" value="local" className={s.primary}>
          Sign out
        </button>
        <button type="submit" name="scope" value="global" className={s.secondary}>
          Sign out of all devices
        </button>
      </form>
    </AuthShell>
  );
}
