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
  // Each calculation is isolated: an engine rejection in one never hides the other.
  if (inputs.emergency.status === 'ready') {
    const e = inputs.emergency.input;
    try {
      runway = calculateEmergency(e).emergencyRunwayMonths;
      const debt = (e.monthlySeparateDebtPaymentsCents ?? 0) > 0 ? ', separate debt payments,' : '';
      const kept = Math.round(e.retainedDiningFraction * 100);
      observations.push(
        `Preliminary: confirmed fictional emergency cash covers about ${runway.toFixed(1)} months of a reduced budget: necessities and other must-pay bills${debt} plus ${kept === 50 ? 'half' : `${kept}%`} of meals out and fun. Optional travel is excluded. This is cash runway, not investment funding. Confirmed estimates remain estimates.`,
      );
    } catch {
      runway = null;
    }
  }
  if (inputs.freedom.status === 'ready') {
    const f = inputs.freedom.input;
    try {
      funded = calculateFreedom(f).fundedMonthsPerYear;
      observations.push(
        `Preliminary: investments model ${funded.toFixed(1)} lifestyle months each year at your confirmed monthly retirement spending, using an illustrative ${percent(f.withdrawalRate)}% yearly withdrawal assumption. This is not a return forecast or a guarantee of safety; taxes, fees, inflation, access limits, horizon and market losses matter.`,
      );
    } catch {
      funded = null;
    }
  }
  const { spending, cashflow } = spendingAndCashflow(
    value,
    resolution.fields.debtPaymentTreatment?.value,
  );
  return {
    observations,
    runway,
    funded,
    income: value('takeHomeIncome'),
    spending,
    cashflow,
  };
}

export type Cashflow =
  { status: 'within' } | { status: 'exceeds' } | { status: 'incomplete'; missing: string[] };

/**
 * Total monthly spending and whether it fits take-home income. A reported debt payment whose
 * place in the bills is unknown makes the total unknown: it is never assumed to be zero,
 * because counting it could reverse the comparison.
 */
function spendingAndCashflow(
  value: (
    f:
      | 'takeHomeIncome'
      | 'essentialSpending'
      | 'committedSpending'
      | 'diningEntertainmentSpending'
      | 'discretionaryTravelSpending'
      | 'debtPayment',
  ) => number | null,
  treatment: number | string | undefined,
): { spending: number | null; cashflow: Cashflow } {
  const parts = [
    'essentialSpending',
    'committedSpending',
    'diningEntertainmentSpending',
    'discretionaryTravelSpending',
  ] as const;
  const missing: string[] = parts.filter((p) => value(p) === null);
  const payment = value('debtPayment');
  if (payment !== null && treatment === undefined) missing.push('debtPaymentTreatment');
  if (payment === null && treatment === 'separate') missing.push('debtPayment');
  const spending = missing.length
    ? null
    : parts.reduce((sum, p) => sum + value(p)!, 0) + (treatment === 'separate' ? payment! : 0);
  const income = value('takeHomeIncome');
  if (income === null) missing.unshift('takeHomeIncome');
  if (spending === null || income === null)
    return { spending, cashflow: { status: 'incomplete', missing } };
  return { spending, cashflow: { status: income >= spending ? 'within' : 'exceeds' } };
}
