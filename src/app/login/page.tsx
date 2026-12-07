import Link from 'next/link';
import { signIn } from '@/app/auth/actions';
import { authErrorText } from '@/app/auth/messages';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';

export const metadata = { title: 'Sign in — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  const notice =
    q.signed_out === 'global'
      ? 'You are signed out on every device.'
      : q.signed_out === 'local'
        ? 'You are signed out.'
        : null;
  return (
    <AuthShell
      title="Sign in"
      error={authErrorText(q.error)}
      notice={notice}
      footer={
        <>
          <Link href="/forgot-password">Forgot your password?</Link>
          <span>
            New here? <Link href="/register">Create an account</Link>
          </span>
        </>
      }
    >
      <form action={signIn} className={s.form}>
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
        <button type="submit" className={s.primary}>
          Sign in
        </button>
      </form>
    </AuthShell>
  );
}
