import { DEFAULT_ASSUMPTIONS, calculateEmergency, calculateFreedom, percent } from '@/lib/finance';
import { fromIntakeFacts, resolveFacts, toCalculationInputs } from '@/lib/profile';
import type { IntakeState } from './contracts';

/**
 * Intake observations now run through the unified fact model, so the same confirmed facts
 * give the same engine inputs wherever they came from. Intake still shows confirmed facts only.
 */
export function intakeSummary(state: IntakeState, now = new Date()) {
  const confirmedOnly = state.facts.filter((f) => f.status === 'confirmed');
  const resolution = resolveFacts(fromIntakeFacts(confirmedOnly, now));
  const inputs = toCalculationInputs(resolution, DEFAULT_ASSUMPTIONS);
  const value = (f: keyof typeof resolution.fields) => {
    const r = resolution.fields[f];
    return r && r.state !== 'conflict' && typeof r.value === 'number' ? r.value : null;
  };
  const observations: string[] = [];
  let runway: number | null = null,
    funded: number | null = null;
  if (inputs.emergency.status === 'ready') {
    const e = inputs.emergency.input;
    runway = calculateEmergency(e).emergencyRunwayMonths;
    const debt = (e.monthlySeparateDebtPaymentsCents ?? 0) > 0 ? ', separate debt payments,' : '';
    const kept = Math.round(e.retainedDiningFraction * 100);
    observations.push(
      `Preliminary: confirmed fictional emergency cash covers about ${runway.toFixed(1)} months of a reduced budget: necessities and other must-pay bills${debt} plus ${kept === 50 ? 'half' : `${kept}%`} of meals out and fun. Optional travel is excluded. This is cash runway, not investment funding. Confirmed estimates remain estimates.`,
    );
  }
  if (inputs.freedom.status === 'ready') {
    const f = inputs.freedom.input;
    funded = calculateFreedom(f).fundedMonthsPerYear;
    observations.push(
      `Preliminary: investments model ${funded.toFixed(1)} lifestyle months each year at your confirmed monthly retirement spending, using an illustrative ${percent(f.withdrawalRate)}% yearly withdrawal assumption. This is not a return forecast or a guarantee of safety; taxes, fees, inflation, access limits, horizon and market losses matter.`,
    );
  }
  const essentials = value('essentialSpending'),
    committed = value('committedSpending'),
    extras = value('diningEntertainmentSpending'),
    travel = value('discretionaryTravelSpending');
  const separateDebt =
    inputs.emergency.status === 'ready'
      ? (inputs.emergency.input.monthlySeparateDebtPaymentsCents ?? 0)
      : value('debtPayment') !== null &&
          resolution.fields.debtPaymentTreatment?.value === 'separate'
        ? value('debtPayment')!
        : 0;
  const monthlySpending =
    essentials !== null && committed !== null && extras !== null && travel !== null
      ? essentials + committed + extras + travel + separateDebt
      : null;
  return {
    observations,
    runway,
    funded,
    income: value('takeHomeIncome'),
    spending: monthlySpending,
  };
}
