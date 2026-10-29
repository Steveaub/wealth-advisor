import { QUICK_NUMBERS } from '@/lib/golden/jordan';
import { FIELD_SPECS, type FactField } from '@/lib/profile/facts';
import type { ManualEntry } from '@/lib/state/reducer';

/** Card labels for the eight Quick-numbers fields (spec §2.4 S1), in QUICK_NUMBERS order. */
export const QUICK_LABELS: Partial<Record<FactField, { label: string; hint: string }>> = {
  takeHomeIncome: { label: 'Take-home income', hint: 'per month, after tax' },
  essentialSpending: { label: 'Necessities', hint: 'per month: rent, groceries, utilities' },
  committedSpending: {
    label: 'Other required bills',
    hint: 'per month, including loan payments',
  },
  diningEntertainmentSpending: { label: 'Meals out and fun', hint: 'per month' },
  discretionaryTravelSpending: { label: 'Discretionary travel', hint: 'per month' },
  emergencySavings: { label: 'Emergency cash', hint: 'balance today' },
  eligibleInvestments: { label: 'Investments', hint: 'balance today' },
  savingsContribution: { label: 'Monthly amount to set aside', hint: 'per month' },
};

/** Dollars as typed ("$8,500", "8500.50") to integer cents; null when not a plain amount. */
export function parseDollars(text: string): number | null {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export type QuickResult =
  { ok: true; entries: ManualEntry[] } | { ok: false; errors: Partial<Record<FactField, string>> };

/**
 * Turns the card's text fields into manual entries. A blank stays missing (no entry, never a
 * default); anything else must be a valid amount or the whole save is refused.
 */
export function quickEntries(values: Partial<Record<FactField, string>>): QuickResult {
  const entries: ManualEntry[] = [];
  const errors: Partial<Record<FactField, string>> = {};
  for (const field of QUICK_NUMBERS) {
    const raw = values[field]?.trim() ?? '';
    if (!raw) continue;
    const cents = parseDollars(raw);
    const spec = FIELD_SPECS[field];
    if (cents === null) errors[field] = 'Enter a dollar amount, like 8,500';
    else if (spec.kind === 'flow' && 'positive' in spec && cents === 0)
      errors[field] = 'Must be above $0';
    else
      entries.push(
        spec.kind === 'flow' ? { field, value: cents, period: 'monthly' } : { field, value: cents },
      );
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, entries };
}
