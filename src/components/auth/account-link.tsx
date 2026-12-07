import Link from 'next/link';
import { cookies } from 'next/headers';
import { authConfig } from '@/lib/supabase/config';
import { currentClaims } from '@/lib/supabase/server';
import styles from './auth.module.css';

/**
 * A small "Account" link for signed-in people, on every page. Renders nothing otherwise.
 * Reading cookies outside the try block keeps every page request-time rendered: pages differ per
 * person now, so none may be prerendered or served from a shared cache.
 */
export async function AccountLink() {
  await cookies();
  if (!authConfig()) return null;
  let signedIn = false;
  try {
    signedIn = Boolean(await currentClaims());
  } catch {
    signedIn = false;
  }
  if (!signedIn) return null;
  return (
    <nav className={styles.accountLink} aria-label="Account">
      <Link href="/account">Account</Link>
    </nav>
  );
}
