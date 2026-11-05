import { calculateEmergency, calculateFreedom } from '@/lib/finance';
import { confirmed, type IntakeState } from './contracts';
export function intakeSummary(state: IntakeState) {
  const c = confirmed(state);
  const observations: string[] = [];
  const n = (k: keyof typeof c) => (typeof c[k] === 'number' ? (c[k] as number) : null);
  const cash = n('emergencySavingsCents'),
    essentials = n('monthlyEssentialsCents'),
    committed = n('monthlyCommittedCents'),
    extras = n('monthlyDiningEntertainmentCents');
  let runway: number | null = null,
    funded: number | null = null;
  if (cash !== null && essentials !== null && committed !== null && extras !== null) {
    const d = calculateEmergency({
      emergencySavingsCents: cash,
      monthlyEssentialsCents: essentials,
      monthlyCommittedCents: committed,
      monthlyDiningEntertainmentCents: extras,
      monthlyDiscretionaryTravelCents: 0,
      retainedDiningFraction: 0.5,
      emergencyTargetMonths: 6,
      monthlySavingsCents: 0,
    });
    runway = d.emergencyRunwayMonths;
    observations.push(
      `Preliminary: confirmed fictional emergency cash covers about ${runway.toFixed(1)} months of a reduced budget: necessities and other must-pay bills plus half of meals out and fun. Optional travel is excluded. This is cash runway, not investment funding. Confirmed estimates remain estimates.`,
    );
  }
  const spending = n('monthlyRetirementSpendingCents'),
    investments = n('eligibleInvestmentsCents');
  if (spending !== null && investments !== null) {
    const f = calculateFreedom({
      annualSpendingCents: spending * 12,
      eligibleInvestmentsCents: investments,
      withdrawalRate: 0.04,
    });
    funded = f.fundedMonthsPerYear;
    observations.push(
      `Preliminary: investments model ${funded.toFixed(1)} lifestyle months each year at your confirmed monthly retirement spending, using an illustrative 4% yearly withdrawal assumption. This is not a return forecast or a guarantee of safety; taxes, fees, inflation, access limits, horizon and market losses matter.`,
    );
  }
  const travel = n('monthlyDiscretionaryTravelCents');
  const monthlySpending =
    essentials !== null && committed !== null && extras !== null && travel !== null
      ? essentials + committed + extras + travel
      : null;
  return {
    observations,
    runway,
    funded,
    income: n('monthlyIncomeCents'),
    spending: monthlySpending,
  };
}
