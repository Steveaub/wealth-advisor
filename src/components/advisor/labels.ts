import type { FactField, FinancialFact } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { money } from '@/components/format';

/** Plain-language names for every fact field, used in "Needs: …" and review cards. */
export const FIELD_LABELS: Record<FactField, string> = {
  takeHomeIncome: 'take-home income',
  incomeLow: 'lowest monthly income',
  incomeHigh: 'highest monthly income',
  incomeType: 'income type',
  essentialSpending: 'necessities',
  committedSpending: 'other required bills',
  diningEntertainmentSpending: 'meals out and fun',
  discretionaryTravelSpending: 'travel',
  savingsContribution: 'planned monthly savings',
  debtPayment: 'debt payment',
  debtPaymentTreatment: 'whether the debt payment is in your bills',
  currentLifestyleSpending: 'current yearly lifestyle',
  desiredLifestyleSpending: 'desired lifestyle',
  emergencySavings: 'emergency cash',
  eligibleInvestments: 'investments',
  debtBalance: 'debt balance',
  upcomingCommitments: 'upcoming known costs',
  debtInterestRate: 'debt interest rate',
  emergencyTargetMonths: 'reserve months',
  dependents: 'dependents',
  retirementAge: 'retirement age',
};

/** Cash-flow parts the engine reports as missing, in its own vocabulary. */
export const CASHFLOW_PART_LABELS: Record<string, string> = {
  committed: 'other required bills',
  separateDebtPayments: 'debt payment',
  dining: 'meals out and fun',
  travel: 'travel',
};

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field as FactField] ?? CASHFLOW_PART_LABELS[field] ?? field;
}

export function needs(fields: readonly string[]): string {
  const names = [...new Set(fields.map(fieldLabel))];
  return names.length ? `Needs: ${names.join(', ')}` : 'Needs more information';
}

const PERIOD: Record<string, string> = {
  weekly: '/wk',
  biweekly: ' every 2 wks',
  semimonthly: ' twice a month',
  monthly: '/mo',
  annual: '/yr',
};

/** A fact's value as the person stated it (no conversion). */
export function factValue(f: Pick<FinancialFact, 'field' | 'value' | 'period'>): string {
  if (typeof f.value === 'string') return f.value;
  if (f.field === 'debtInterestRate') return `${f.value}%`;
  if (['emergencyTargetMonths', 'dependents', 'retirementAge'].includes(f.field))
    return String(f.value);
  return `${money(f.value)}${f.period ? PERIOD[f.period] : ''}`;
}

/** One decimal, as the spec displays runway and funded months. */
export const oneDecimal = (n: number) => n.toFixed(1);

/**
 * A goal's saved amount and home costs in words, for review: "saved $20,000 · rent $2,000/mo ·
 * housing after buying $2,600/mo (estimate)". The after-purchase cost is always the person's
 * estimate. Empty when none is set.
 */
export function goalDetails(g: Pick<Goal, 'savedCents' | 'home'>): string {
  return [
    g.savedCents !== null ? `saved ${money(g.savedCents)}` : '',
    g.home?.currentHousingCents != null ? `rent ${money(g.home.currentHousingCents)}/mo` : '',
    g.home?.ownerHousingCents != null
      ? `housing after buying ${money(g.home.ownerHousingCents)}/mo (estimate)`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
