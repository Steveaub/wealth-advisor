import Link from 'next/link';
import { signIn } from '@/app/auth/actions';
import { authErrorText, signedOutMessage } from '@/app/auth/messages';
import { AuthShell, Field, authStyles as s } from '@/components/auth/auth-shell';
import { authConfig } from '@/lib/supabase/config';
import { formBinding } from '@/lib/supabase/form-binding';
import { currentAuth } from '@/lib/supabase/server';

export const metadata = { title: 'Sign in — Wealth Advisor' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  const signedOut = signedOutMessage(q.signed_out);
  // Signing in while signed in replaces this device's session (signIn in actions.ts): say so.
  const outcome = authConfig() ? await currentAuth().catch(() => null) : null;
  const signedInAs =
    outcome?.kind === 'signed_in'
      ? typeof outcome.claims.email === 'string'
        ? outcome.claims.email
        : 'another account'
      : null;
  // Bound to the session (or signed-out state) this page was rendered for: if another tab signs
  // in, switches or signs out before this form is sent, signIn refuses it unused. Empty when Auth
  // could not answer; the submission is then refused as well.
  const binding =
    outcome && outcome.kind !== 'unavailable'
      ? (formBinding(outcome.kind === 'signed_in' ? outcome.claims : null, 'sign-in') ?? '')
      : '';
  return (
    <AuthShell
      title="Sign in"
      lead={
        signedInAs
          ? `You are signed in as ${signedInAs}. Signing in again, with this or another account, signs ${signedInAs} out on this device first.`
          : undefined
      }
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
        <input type="hidden" name="binding" value={binding} />
        <Field label="Email" name="email" type="email" autoComplete="email" />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
        <button type="submit" className={s.primary}>
          Sign in
        </button>
      </form>
    </AuthShell>
  );
}
