import { calculateDashboard, DEMO_PROFILES, type FinancialProfile } from '@/lib/finance';

export const questions = [
  {
    key: 'monthlyIncomeCents',
    label: 'About how much comes in each month, after tax?',
    hint: 'For changing income, try a cautious monthly amount.',
  },
  {
    key: 'monthlyEssentialsCents',
    label: 'How much goes to must-pay bills each month?',
    hint: 'Include housing, food, minimum debt payments, and necessary travel.',
  },
  {
    key: 'monthlyDiningEntertainmentCents',
    label: 'How much goes to meals out and fun each month?',
    hint: 'For this small prototype, include all other regular lifestyle spending here.',
  },
  {
    key: 'emergencySavingsCents',
    label: 'How much cash is set aside for emergencies?',
    hint: 'Keep this separate from investments and money for planned purchases.',
  },
  {
    key: 'eligibleInvestmentsCents',
    label: 'How much is invested for your future?',
    hint: 'Exclude emergency cash, your home, and investments you cannot use for this goal.',
  },
  {
    key: 'annualDesiredSpendingCents',
    label: 'What would a year of life without work cost?',
    hint: 'Use today’s dollars, including taxes and costs you expect to pay.',
  },
  {
    key: 'emergencyTargetMonths',
    label: 'How many months of backup cash would feel right?',
    hint: 'Your choice, not a rule. Unsteady income or people relying on you may call for more.',
  },
  {
    key: 'monthlySavingsCents',
    label: 'How much of what is left would you like to set aside monthly?',
    hint: 'Leave room for costs we have not covered. You can change this later.',
  },
] as const;
export type AnswerKey = (typeof questions)[number]['key'];
export const initialProfile: FinancialProfile = {
  ...DEMO_PROFILES[1],
  monthlyEssentialsCents: 450000,
  monthlyCommittedCents: 0,
  monthlyDiscretionaryTravelCents: 0,
  upcomingCommitmentsCents: 0,
};
export function propose(profile: FinancialProfile, key: AnswerKey, raw: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(raw.trim()))
    throw new Error('Enter a positive number or zero, with up to two decimal places.');
  const value = Number(raw);
  if (!Number.isFinite(value) || value > 100000000)
    throw new Error('Try a smaller hypothetical amount (up to $100 million).');
  const next = {
    ...profile,
    [key]: key === 'emergencyTargetMonths' ? value : Math.round(value * 100),
  };
  // An edit can reduce capacity. Clamp the draft only and require explicit confirmation.
  next.monthlySavingsCents = Math.min(next.monthlySavingsCents, capacity(next));
  calculateDashboard(next);
  return next;
}
export function capacity(p: FinancialProfile) {
  return Math.max(
    0,
    p.monthlyIncomeCents - p.monthlyEssentialsCents - p.monthlyDiningEntertainmentCents,
  );
}
export function picture(profile: FinancialProfile, plan: string, reached: boolean) {
  const current = calculateDashboard(profile);
  const modeled = reached
    ? { ...profile, emergencySavingsCents: current.emergency.reserveTargetCents }
    : profile;
  const dashboard = calculateDashboard(modeled);
  const scenario = dashboard.scenarios.find((s) => s.id === plan) ?? dashboard.scenarios[0];
  return {
    dashboard,
    scenario,
    unallocated: capacity(profile) - profile.monthlySavingsCents,
    deficit: Math.max(
      0,
      profile.monthlyEssentialsCents +
        profile.monthlyDiningEntertainmentCents -
        profile.monthlyIncomeCents,
    ),
  };
}
