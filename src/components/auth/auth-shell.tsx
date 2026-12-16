import Link from 'next/link';
import styles from './auth.module.css';

/** Shared frame for the sign-in, sign-up and recovery pages. Server component; no client JS. */
export function AuthShell({
  title,
  lead,
  error,
  notice,
  children,
  footer,
}: {
  title: string;
  lead?: string;
  error?: string | null;
  notice?: string | null;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="auth-title">
        <p className={styles.brand}>Wealth Advisor</p>
        <h1 id="auth-title">{title}</h1>
        {lead ? <p className={styles.lead}>{lead}</p> : null}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        ) : null}
        {children}
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </section>
      <p className={styles.legal}>
        <Link href="/privacy">Demo data and limitations</Link>
      </p>
    </main>
  );
}

export function Field({
  label,
  name,
  type,
  autoComplete,
  minLength,
}: {
  label: string;
  name: string;
  type: 'email' | 'password';
  autoComplete: string;
  minLength?: number;
}) {
  return (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        name={name}
        type={type}
        autoComplete={autoComplete}
        required
        minLength={minLength}
        maxLength={type === 'email' ? 254 : 128}
      />
    </label>
  );
}

export const authStyles = styles;
