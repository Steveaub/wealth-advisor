import { z } from 'zod';
import {
  FORMULA_VERSION,
  MODEL_LIMITATIONS,
  freedomInputSchema,
  money,
  positiveCents,
  ratio,
} from './contracts';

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
