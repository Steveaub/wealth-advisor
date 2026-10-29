import { z } from 'zod';

export const FORMULA_VERSION = '2026-10-28.1';
export const MODEL_LIMITATIONS = [
  'Illustrative model, not a guarantee or investment advice.',
  'Taxes, withdrawal horizon, inflation, market and sequence-of-returns risk, and account access affect outcomes.',
  'Emergency cash is separate from eligible investments; future contributions do not imply transfers.',
] as const;
const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const positiveCents = cents.refine((v) => v > 0, 'Spending must be positive');
const rate = z.number().finite().positive().max(1);
const fraction = z.number().finite().min(0).max(1);
export const financialProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  source: z.enum(['fictional', 'manual']),
  annualCurrentSpendingCents: positiveCents,
  annualDesiredSpendingCents: positiveCents,
  eligibleInvestmentsCents: cents,
  emergencySavingsCents: cents,
  monthlyEssentialsCents: positiveCents,
  monthlyCommittedCents: cents,
  monthlyDiningEntertainmentCents: cents,
  monthlyDiscretionaryTravelCents: cents,
  /** Required debt payments NOT already counted in essentials or committed costs. Absent = none outside them. */
  monthlySeparateDebtPaymentsCents: cents.optional(),
  monthlyIncomeCents: cents,
  monthlySavingsCents: cents,
  upcomingCommitmentsCents: cents,
  debtCents: cents,
  emergencyTargetMonths: z.number().finite().positive().max(120),
  retainedDiningFraction: fraction,
  withdrawalRate: rate,
  incomeType: z.enum(['salary', 'variable', 'seasonal', 'mixed']),
  dependents: z.number().int().min(0).max(100),
});
export type FinancialProfile = z.infer<typeof financialProfileSchema>;
export function money(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
    throw new RangeError('Calculation exceeds supported integer-cent range');
  return Math.round(value);
}
export function months(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Duration exceeds supported integer-month range');
  return value;
}
export function ratio(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Calculation exceeds supported numeric range');
  return value;
}
export const freedomInputSchema = z.object({
  annualSpendingCents: positiveCents,
  eligibleInvestmentsCents: cents,
  withdrawalRate: rate,
});
export const emergencyInputSchema = financialProfileSchema.pick({
  monthlyEssentialsCents: true,
  monthlyCommittedCents: true,
  monthlyDiningEntertainmentCents: true,
  monthlyDiscretionaryTravelCents: true,
  monthlySeparateDebtPaymentsCents: true,
  emergencySavingsCents: true,
  emergencyTargetMonths: true,
  retainedDiningFraction: true,
  monthlySavingsCents: true,
});
