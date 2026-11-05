import type { FinancialProfile } from '@/lib/finance';
import { capacity, picture } from './model';
export type Goal = { name: string; target: number; saved: number };
export type Allocation = { reserve: number; investments: number; goals: number[] };
export function amount(raw: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(raw.trim()))
    throw new Error('Use a number with up to two decimal places.');
  const cents = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(cents) || cents > 10000000000)
    throw new Error('Use an amount up to $100 million.');
  return cents;
}
export function recommend(
  profile: FinancialProfile,
  plan: string,
  reached: boolean,
  goals: Goal[],
): Allocation {
  const { scenario } = picture(profile, plan, reached);
  let remaining = scenario.investmentContributionCents;
  const contributions = goals.map((g) => {
    // A transparent illustrative priority: finish smaller cash goals in the order entered.
    const contribution = Math.min(remaining, Math.max(0, g.target - g.saved));
    remaining -= contribution;
    return contribution;
  });
  return {
    reserve: scenario.reserveContributionCents,
    investments: remaining,
    goals: contributions,
  };
}
export function allocationTotal(a: Allocation) {
  return a.reserve + a.investments + a.goals.reduce((sum, n) => sum + n, 0);
}
export function validateAllocation(a: Allocation, profile: FinancialProfile) {
  if (
    ![a.reserve, a.investments, ...a.goals].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    allocationTotal(a) > Math.min(capacity(profile), profile.monthlySavingsCents)
  )
    throw new Error(
      'Keep the total within the monthly amount you chose to set aside. Reduce another amount first.',
    );
  return a;
}
export function goalDuration(g: Goal, monthly: number) {
  return g.saved >= g.target ? 0 : monthly > 0 ? Math.ceil((g.target - g.saved) / monthly) : null;
}
