import { z } from 'zod';

export const FORMULA_VERSION = '2026-10-16.1';
export const MODEL_LIMITATIONS = [
  'Illustrative model, not a guarantee or investment advice.',
  'Taxes, withdrawal horizon, inflation, market and sequence-of-returns risk, and account access affect outcomes.',
  'Emergency cash is separate from eligible investments; future contributions do not imply transfers.',
] as const;
const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const positiveCents = cents.refine((v) => v > 0, 'Spending must be positive');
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
function money(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
    throw new RangeError('Calculation exceeds supported integer-cent range');
  return Math.round(value);
}
function months(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Duration exceeds supported integer-month range');
  return value;
}
function ratio(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Calculation exceeds supported numeric range');
  return value;
}
export const freedomInputSchema = z.object({
  annualSpendingCents: positiveCents,
  eligibleInvestmentsCents: cents,
  withdrawalRate: rate,
});
export function calculateFreedom(input: z.infer<typeof freedomInputSchema>) {
  const { annualSpendingCents, eligibleInvestmentsCents, withdrawalRate } =
    freedomInputSchema.parse(input);
  const annualFunding = eligibleInvestmentsCents * withdrawalRate;
  const target = annualSpendingCents / withdrawalRate;
  const fundedMonthsPerYear = ratio((annualFunding / annualSpendingCents) * 12);
  return {
    formulaVersion: FORMULA_VERSION,
    modeledAnnualFundingCents: money(annualFunding),
    monthlyTargetSpendingCents: money(annualSpendingCents / 12),
    fundedMonthsPerYear,
    cappedFundedMonthsPerYear: Math.min(12, fundedMonthsPerYear),
    targetPortfolioCents: money(target),
    fundingGapCents: money(Math.max(0, target - eligibleInvestmentsCents)),
    assumptions: MODEL_LIMITATIONS,
  };
}
export const emergencyInputSchema = financialProfileSchema.pick({
  monthlyEssentialsCents: true,
  monthlyCommittedCents: true,
  monthlyDiningEntertainmentCents: true,
  monthlyDiscretionaryTravelCents: true,
  emergencySavingsCents: true,
  emergencyTargetMonths: true,
  retainedDiningFraction: true,
  monthlySavingsCents: true,
});
export function calculateEmergency(input: z.infer<typeof emergencyInputSchema>) {
  const p = emergencyInputSchema.parse(input);
  const budget =
    p.monthlyEssentialsCents +
    p.monthlyCommittedCents +
    p.monthlyDiningEntertainmentCents * p.retainedDiningFraction;
  const target = budget * p.emergencyTargetMonths;
  const shortfall = Math.max(0, target - p.emergencySavingsCents);
  return {
    formulaVersion: FORMULA_VERSION,
    monthlyEmergencyBudgetCents: money(budget),
    emergencyRunwayMonths: ratio(p.emergencySavingsCents / budget),
    reserveTargetCents: money(target),
    shortfallCents: money(shortfall),
    excessCents: money(Math.max(0, p.emergencySavingsCents - target)),
    refillMonths:
      shortfall === 0
        ? 0
        : p.monthlySavingsCents > 0
          ? months(Math.ceil(shortfall / p.monthlySavingsCents))
          : null,
  };
}
export function projectSpending(input: {
  annualSpendingCents: number;
  years: number;
  inflationRate: number;
  lifestyleGrowthRate: number;
}) {
  const p = z
    .object({
      annualSpendingCents: positiveCents,
      years: z.number().int().min(0).max(100),
      inflationRate: z.number().finite().min(0).max(1),
      lifestyleGrowthRate: z.number().finite().min(0).max(1),
    })
    .parse(input);
  return {
    formulaVersion: FORMULA_VERSION,
    projectedAnnualSpendingCents: money(
      p.annualSpendingCents * ((1 + p.inflationRate) * (1 + p.lifestyleGrowthRate)) ** p.years,
    ),
    assumptions:
      'Annual compounding of inflation and separate lifestyle growth; no forecast or guarantee.',
  };
}
export function compareReserveScenarios(profile: FinancialProfile) {
  const p = financialProfileSchema.parse(profile);
  const emergency = calculateEmergency(p);
  // Upcoming known costs are earmarked first, separately from the emergency target.
  const earmarkMonths =
    p.upcomingCommitmentsCents === 0
      ? 0
      : p.monthlySavingsCents > 0
        ? months(Math.ceil(p.upcomingCommitmentsCents / p.monthlySavingsCents))
        : null;
  return [1, 0.5, 0].map((reserveFraction) => {
    const reserveContributionCents =
      emergency.shortfallCents === 0 ? 0 : money(p.monthlySavingsCents * reserveFraction);
    const investmentContributionCents = p.monthlySavingsCents - reserveContributionCents;
    const refillMonthsAfterEarmark =
      emergency.shortfallCents === 0
        ? 0
        : reserveContributionCents > 0
          ? months(Math.ceil(emergency.shortfallCents / reserveContributionCents))
          : null;
    return {
      id:
        reserveFraction === 1
          ? 'reserve-first'
          : reserveFraction === 0.5
            ? 'split'
            : 'invest-first',
      reserveFraction,
      reserveContributionCents,
      investmentContributionCents,
      earmarkMonths,
      refillMonthsAfterEarmark,
      refillMonths:
        emergency.shortfallCents === 0
          ? 0
          : refillMonthsAfterEarmark === null || earmarkMonths === null
            ? null
            : months(earmarkMonths + refillMonthsAfterEarmark),
      annualizedSteadyStateInvestmentContributionsCents: money(investmentContributionCents * 12),
      warnings: cashflowWarnings(p),
      assumptions:
        'Annualized investment contributions describe the steady allocation after earmarking, not a first-year projection. Known commitments funded first from surplus; then constant monthly allocation, no returns, interest, inflation or new emergencies. No transfer is executed.',
    };
  });
}
export function cashflowWarnings(profile: FinancialProfile): string[] {
  const expenseTotal =
    profile.monthlyEssentialsCents +
    profile.monthlyCommittedCents +
    profile.monthlyDiningEntertainmentCents +
    profile.monthlyDiscretionaryTravelCents;
  money(expenseTotal);
  return profile.monthlySavingsCents > Math.max(0, profile.monthlyIncomeCents - expenseTotal)
    ? [
        'Declared monthly surplus exceeds income minus listed spending. Contributions are hypothetical; review income, all required debt payments and expenses before adopting a plan.',
      ]
    : [];
}
export function calculateDashboard(profile: FinancialProfile) {
  const p = financialProfileSchema.parse(profile);
  return {
    cashflowWarnings: cashflowWarnings(p),
    current: calculateFreedom({
      annualSpendingCents: p.annualCurrentSpendingCents,
      eligibleInvestmentsCents: p.eligibleInvestmentsCents,
      withdrawalRate: p.withdrawalRate,
    }),
    desired: calculateFreedom({
      annualSpendingCents: p.annualDesiredSpendingCents,
      eligibleInvestmentsCents: p.eligibleInvestmentsCents,
      withdrawalRate: p.withdrawalRate,
    }),
    emergency: calculateEmergency(p),
    scenarios: compareReserveScenarios(p),
  };
}
const base: FinancialProfile = {
  id: 'stable',
  name: 'Jordan',
  description: 'Fictional salaried earner building reserves while managing debt.',
  source: 'fictional',
  annualCurrentSpendingCents: 7200000,
  annualDesiredSpendingCents: 10000000,
  eligibleInvestmentsCents: 9000000,
  emergencySavingsCents: 1200000,
  monthlyEssentialsCents: 400000,
  monthlyCommittedCents: 50000,
  monthlyDiningEntertainmentCents: 100000,
  monthlyDiscretionaryTravelCents: 70000,
  monthlyIncomeCents: 850000,
  monthlySavingsCents: 150000,
  upcomingCommitmentsCents: 0,
  debtCents: 1800000,
  emergencyTargetMonths: 6,
  retainedDiningFraction: 0.5,
  withdrawalRate: 0.04,
  incomeType: 'salary',
  dependents: 1,
};
export const DEMO_PROFILES: readonly FinancialProfile[] = [
  base,
  {
    ...base,
    id: 'commission',
    name: 'Alex',
    description: 'Fictional commission earner with variable income and a planned expense.',
    eligibleInvestmentsCents: 41666667,
    emergencySavingsCents: 3000000,
    monthlySavingsCents: 200000,
    upcomingCommitmentsCents: 300000,
    incomeType: 'variable',
    emergencyTargetMonths: 9,
    debtCents: 0,
  },
  {
    ...base,
    id: 'invested',
    name: 'Taylor',
    description: 'Fictional invested household exploring higher lifestyle spending.',
    annualCurrentSpendingCents: 10000000,
    annualDesiredSpendingCents: 14000000,
    eligibleInvestmentsCents: 250000000,
    emergencySavingsCents: 6000000,
    monthlyEssentialsCents: 600000,
    monthlyDiningEntertainmentCents: 180000,
    monthlyIncomeCents: 1800000,
    monthlySavingsCents: 400000,
    debtCents: 0,
    dependents: 2,
  },
];
