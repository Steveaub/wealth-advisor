import Link from 'next/link';
import { redirect } from 'next/navigation';
import { signOut } from '@/app/auth/actions';
import { AuthShell, authStyles as s } from '@/components/auth/auth-shell';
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
      lead={`Signed in as ${email}.`}
      notice={q.updated === 'password' ? 'Password changed. Other devices were signed out.' : null}
      footer={
        <>
          <Link href="/">Back to your plan</Link>
          <Link href="/reset-password">Change password</Link>
        </>
      }
    >
      <form action={signOut} className={s.form}>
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
