import Link from 'next/link';
import styles from './auth.module.css';

/** A small "Account" link, rendered by the layout for signed-in people only. */
export function AccountLink() {
  return (
    <nav className={styles.accountLink} aria-label="Account">
      <Link href="/account">Account</Link>
    </nav>
  );
}
