import Link from 'next/link';
import { signIn } from '@/app/auth/actions';
import { authErrorText, signedOutMessage } from '@/app/auth/messages';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';

export const metadata = { title: 'Sign in — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  const signedOut = signedOutMessage(q.signed_out);
  return (
    <AuthShell
      title="Sign in"
      error={authErrorText(q.error) ?? (signedOut?.tone === 'error' ? signedOut.text : null)}
      notice={signedOut?.tone === 'notice' ? signedOut.text : null}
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
