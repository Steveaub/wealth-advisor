import Link from 'next/link';
import { requestPasswordReset } from '@/app/auth/actions';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';

export const metadata = { title: 'Reset your password — Wealth Advisor' };

export default function ForgotPasswordPage() {
  return (
    <AuthShell
      title="Reset your password"
      lead="Enter your email. If it belongs to an account, we’ll send a link to choose a new password."
      footer={<Link href="/login">Back to sign in</Link>}
    >
      <form action={requestPasswordReset} className={s.form}>
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <button type="submit" className={s.primary}>
          Send reset link
        </button>
      </form>
    </AuthShell>
  );
}
