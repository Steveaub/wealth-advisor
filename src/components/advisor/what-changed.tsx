'use client';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

export interface Change {
  label: string;
  from: string;
  to: string;
}

/** S9: after a report, correction or new fact, the headline figures that moved, shown once. */
export function WhatChanged({
  changes,
  findings,
  onDismiss,
}: {
  changes: Change[];
  findings: string[];
  onDismiss: () => void;
}) {
  if (!changes.length && !findings.length) return null;
  return (
    <section
      className={styles.card}
      data-testid={TEST_IDS.whatChanged}
      aria-labelledby="changed-title"
    >
      <h3 id="changed-title">What changed</h3>
      <ul className={styles.list}>
        {changes.map((c) => (
          <li key={c.label}>
            {c.label}: {c.from} → <strong>{c.to}</strong>
          </li>
        ))}
        {findings.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <button type="button" className={styles.link} onClick={onDismiss}>
        Got it
      </button>
    </section>
  );
}
