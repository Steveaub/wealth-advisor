'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import type { FinancialFact } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { factValue, fieldLabel, goalDetails } from './labels';

/**
 * S2/S3 batch review: one "Looks right" confirms every noted fact and goal; "Edit" lets the person
 * drop single items or correct them in words. Nothing here is used as confirmed until then.
 */
export function ReviewCard({
  ledger,
  goals,
  revisions = [],
  onConfirm,
  onDiscard,
}: {
  ledger: readonly FinancialFact[];
  goals: readonly Goal[];
  /** Proposed changes to confirmed goals; the confirmed goal stays in use until accepted. */
  revisions?: readonly Goal[];
  onConfirm: (factIds: string[], goalIds: string[]) => void;
  onDiscard: (factIds: string[], goalIds: string[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const facts = ledger.filter((f) => f.status === 'provisional');
  const noted = [...goals.filter((g) => g.status === 'provisional'), ...revisions];
  const count = facts.length + noted.length;
  if (!count) return null;
  return (
    <section
      className={styles.card}
      data-testid={TEST_IDS.reviewCard}
      aria-labelledby="review-title"
    >
      <h3 id="review-title">
        I noted {count} {count === 1 ? 'thing' : 'things'}
      </h3>
      <ul className={styles.list}>
        {noted.map((g) => {
          const current = revisions.includes(g) ? goals.find((x) => x.id === g.id) : undefined;
          return (
            <li key={g.id}>
              <strong>
                {current ? 'Change to goal' : 'Goal'}: {g.name}
              </strong>
              {g.targetCents !== null && ` · ${money(g.targetCents)}`}
              {goalDetails(g) && (
                <span data-testid={TEST_IDS.goalDetails}> · {goalDetails(g)}</span>
              )}
              {current && (
                <div className={styles.pending} data-testid={TEST_IDS.pendingChange}>
                  Pending change. Your confirmed goal
                  {current.targetCents !== null && ` (${money(current.targetCents)})`}
                  {goalDetails(current) && ` (${goalDetails(current)})`} stays in use until you
                  confirm.
                </div>
              )}
              {g.evidence && <span className={styles.muted}> — “{g.evidence}”</span>}
              {editing && (
                <button type="button" className={styles.link} onClick={() => onDiscard([], [g.id])}>
                  {' '}
                  Not right
                </button>
              )}
            </li>
          );
        })}
        {facts.map((f) => {
          const current = ledger.find((x) => x.field === f.field && x.status === 'confirmed');
          // The unconfirmed note this one replaced (P1b); it stays in the ledger, unused.
          const replaced = ledger.find(
            (x) => x.supersededBy === f.id && x.status === 'superseded' && !x.confirmedAt,
          );
          return (
            <li key={f.id}>
              <strong>
                {fieldLabel(f.field)}: {factValue(f)}
              </strong>
              {f.estimated && ' (estimate)'}
              {f.evidence && <span className={styles.muted}> — “{f.evidence}”</span>}
              {current && (
                <div className={styles.pending} data-testid={TEST_IDS.pendingChange}>
                  Pending change: {factValue(current)} → {factValue(f)}. Your current value stays in
                  use until you confirm.
                </div>
              )}
              {!current && replaced && (
                <div className={styles.pending} data-testid={TEST_IDS.replacedNote}>
                  {fieldLabel(f.field)}: {factValue(replaced)} → {factValue(f)}. Replaces your
                  earlier note; awaiting your confirmation.
                </div>
              )}
              {editing && (
                <button type="button" className={styles.link} onClick={() => onDiscard([f.id], [])}>
                  Not right
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.primary}
          data-testid={TEST_IDS.reviewConfirmAll}
          onClick={() =>
            onConfirm(
              facts.map((f) => f.id),
              noted.map((g) => g.id),
            )
          }
        >
          Looks right
        </button>
        <button type="button" className={styles.button} onClick={() => setEditing(!editing)}>
          {editing ? 'Done editing' : 'Edit'}
        </button>
      </div>
      {editing && (
        <p className={styles.muted}>Drop anything that’s wrong, or correct it in words below.</p>
      )}
    </section>
  );
}
