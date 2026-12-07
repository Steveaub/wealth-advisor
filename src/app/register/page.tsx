import Link from 'next/link';
import { signUp } from '@/app/auth/actions';
import { authErrorText } from '@/app/auth/messages';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';

export const metadata = { title: 'Create an account — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function RegisterPage({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  return (
    <AuthShell
      title="Create an account"
      lead="We’ll email you a link to confirm your address before you can sign in. Use fictional financial details only."
      error={authErrorText(q.error)}
      footer={
        <span>
          Already have an account? <Link href="/login">Sign in</Link>
        </span>
      }
    >
      <form action={signUp} className={s.form}>
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field
          label="Password (at least 12 characters)"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
        />
        <Field
          label="Confirm password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={12}
        />
        <button type="submit" className={s.primary}>
          Create account
        </button>
      </form>
    </AuthShell>
  );
}
