'use client';
import { useState } from 'react';
import { QUICK_NUMBERS } from '@/lib/golden/jordan';
import type { FactField } from '@/lib/profile/facts';
import type { ManualEntry } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { QUICK_LABELS, quickEntries } from './quick-numbers';

/**
 * S1 finances-first: eight empty fields. Each saved field becomes a confirmed manual fact; a
 * blank stays missing and is never filled with a default.
 */
export function QuickNumbersCard({ onSave }: { onSave: (entries: ManualEntry[]) => void }) {
  const [values, setValues] = useState<Partial<Record<FactField, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<FactField, string>>>({});
  return (
    <form
      className={styles.card}
      aria-labelledby="quick-title"
      onSubmit={(e) => {
        e.preventDefault();
        const result = quickEntries(values);
        if (!result.ok) return setErrors(result.errors);
        setErrors({});
        onSave(result.entries);
        setValues({});
      }}
    >
      <h2 id="quick-title">Quick numbers</h2>
      <p className={styles.muted}>
        Fictional amounts in dollars. Leave anything you don’t know blank; it stays missing.
      </p>
      <div className={styles.fields}>
        {QUICK_NUMBERS.map((field) => {
          const meta = QUICK_LABELS[field]!;
          const id = `quick-${field}`;
          return (
            <label key={field} className={styles.field} htmlFor={id}>
              <span>
                {meta.label} <span className={styles.muted}>({meta.hint})</span>
              </span>
              <input
                id={id}
                inputMode="decimal"
                autoComplete="off"
                data-testid={TEST_IDS.quickNumbersField}
                data-field={field}
                value={values[field] ?? ''}
                aria-invalid={errors[field] ? true : undefined}
                aria-describedby={errors[field] ? `${id}-error` : undefined}
                onChange={(e) => setValues({ ...values, [field]: e.target.value })}
              />
              {errors[field] && (
                <span id={`${id}-error`} className={styles.reason}>
                  {errors[field]}
                </span>
              )}
            </label>
          );
        })}
      </div>
      <div className={styles.row}>
        <button className={styles.primary} data-testid={TEST_IDS.quickNumbersSave}>
          Save numbers
        </button>
      </div>
    </form>
  );
}
