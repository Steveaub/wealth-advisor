'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { confirmEmailLink } from '@/app/auth/actions';
import { authStyles as s } from '@/components/auth/auth-shell';

type EmailLink = { token_hash: string; type: 'email' | 'recovery' };

/** The link's token and type, read from the URL fragment (never sent to the server). */
function readFragment(): EmailLink | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const token_hash = params.get('token_hash') ?? '';
  const type = params.get('type');
  if (!/^[A-Za-z0-9_-]{8,512}$/.test(token_hash) || (type !== 'email' && type !== 'recovery'))
    return null;
  return { token_hash, type };
}

const COPY = {
  email: {
    lead: 'Confirm your email address to finish creating your account.',
    action: 'Confirm my email',
  },
  recovery: {
    lead: 'Continue to choose a new password for the account this link was sent to.',
    action: 'Continue to choose a new password',
  },
} as const;

export function ConfirmLinkForm({
  signedInAs,
  binding,
}: {
  signedInAs: string | null;
  binding: string;
}) {
  const [link, setLink] = useState<EmailLink | null | undefined>(undefined);
  useEffect(() => {
    // The fragment exists only in the browser: read it after hydration (and again if a new link
    // opens in this same tab), then drop it from the address bar so it is not kept in history.
    const read = () => {
      if (!window.location.hash) return;
      setLink(readFragment());
      window.history.replaceState(null, '', window.location.pathname);
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLink(readFragment());
    window.history.replaceState(null, '', window.location.pathname);
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const cancel = signedInAs ? '/' : '/login';

  if (link === undefined) return <p className={s.lead}>Checking your link…</p>;
  if (link === null)
    return (
      <>
        <p className={s.error} role="alert">
          This link is incomplete or invalid. Request a new one.
        </p>
        <Link href={cancel}>{signedInAs ? 'Back to your plan' : 'Back to sign in'}</Link>
      </>
    );
  const copy = COPY[link.type];
  return (
    <form action={confirmEmailLink} className={s.form}>
      <p className={s.lead}>{copy.lead}</p>
      {signedInAs ? (
        <p className={s.error} role="alert">
          You are signed in as {signedInAs}. Continuing signs that account out on this device and
          signs in the account this link was sent to.
        </p>
      ) : null}
      <input type="hidden" name="token_hash" value={link.token_hash} />
      <input type="hidden" name="type" value={link.type} />
      <input type="hidden" name="binding" value={binding} />
      <button type="submit" className={s.primary}>
        {signedInAs ? `Sign out of ${signedInAs} and continue` : copy.action}
      </button>
      <Link href={cancel} className={s.secondary}>
        Cancel
      </Link>
    </form>
  );
}
