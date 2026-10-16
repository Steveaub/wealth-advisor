import { financialProfileSchema, type FinancialProfile } from './contracts';
import { calculateFreedom } from './freedom';
import { calculateEmergency } from './emergency';
import { cashflowWarnings, compareReserveScenarios } from './scenarios';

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
