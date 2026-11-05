import type { z } from 'zod';
import { FORMULA_VERSION, emergencyInputSchema, money, months, ratio } from './contracts';

export function calculateEmergency(input: z.infer<typeof emergencyInputSchema>) {
  const p = emergencyInputSchema.parse(input);
  const budget =
    p.monthlyEssentialsCents +
    p.monthlyCommittedCents +
    (p.monthlySeparateDebtPaymentsCents ?? 0) +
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
