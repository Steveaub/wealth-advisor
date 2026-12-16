import Link from 'next/link';
import { AuthShell } from '@/components/auth/auth-shell';

export const metadata = { title: 'Check your email — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function CheckEmailPage({ searchParams }: { searchParams: Search }) {
  const reset = (await searchParams).for === 'reset';
  return (
    <AuthShell
      title="Check your email"
      lead={
        reset
          ? 'If that address has an account, a link to choose a new password is on its way. It works once and expires soon.'
          : 'If the address can be used, we sent a confirmation link. Open it on any device to finish creating your account.'
      }
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {null}
    </AuthShell>
  );
}
