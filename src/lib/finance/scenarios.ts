import { financialProfileSchema, money, months, type FinancialProfile } from './contracts';
import { calculateEmergency } from './emergency';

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
    (profile.monthlySeparateDebtPaymentsCents ?? 0) +
    profile.monthlyDiningEntertainmentCents +
    profile.monthlyDiscretionaryTravelCents;
  money(expenseTotal);
  return profile.monthlySavingsCents > Math.max(0, profile.monthlyIncomeCents - expenseTotal)
    ? [
        'Declared monthly surplus exceeds income minus listed spending. Contributions are hypothetical; review income, all required debt payments and expenses before adopting a plan.',
      ]
    : [];
}
