import { calculateCashflow } from '@/lib/finance/cashflow';
import { FORMULA_VERSION } from '@/lib/finance/contracts';
import { calculateEmergency } from '@/lib/finance/emergency';
import { simulateGoals } from '@/lib/finance/goals';
import { engineSnapshot } from '@/lib/finance/snapshot';
import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Scenario, ScenarioOutcome } from './contracts';

/** The person's own confirmed planned monthly savings, all to emergency savings. */
export const RESERVE_PLANNED = 'planned';
/** Everything available to save each month, all to emergency savings. */
export const RESERVE_ALL = 'all';
const CUSTOM = 'custom-';

export const isReserveScenario = (id: string) =>
  id === RESERVE_PLANNED || id === RESERVE_ALL || id.startsWith(CUSTOM);

const dollars = (cents: number) =>
  `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

export function reserveScenario(id: string, monthlyCents: number): Scenario {
  const label =
    id === RESERVE_PLANNED
      ? `Your planned ${dollars(monthlyCents)} a month`
      : id === RESERVE_ALL
        ? `All ${dollars(monthlyCents)} available to save`
        : `${dollars(monthlyCents)} a month`;
  return {
    id,
    label,
    levers: {
      monthlySetAsideCents: monthlyCents,
      spendingChanges: [],
      goalTargetOverrides: {},
      order: ['reserve'],
    },
    createdBy: id.startsWith(CUSTOM) ? 'user' : 'rule',
  };
}

export const customReserveScenario = (monthlyCents: number) =>
  reserveScenario(`${CUSTOM}${monthlyCents}`, monthlyCents);

/**
 * Runs one emergency-savings option: a fixed monthly amount goes to the reserve until the
 * existing reserve target (calculateEmergency) is reached. The amount must fit within what is
 * available to save; nothing else changes. Months come from the same simulateGoals used by the
 * home comparison, so the plan builder and progress tracking work unchanged.
 */
export function runReserveScenario(inputs: PlanningInputs, scenario: Scenario): ScenarioOutcome {
  const monthly = scenario.levers.monthlySetAsideCents ?? inputs.setAsideCents;
  const today = calculateCashflow(inputs.cashflow, monthly);
  const missing: FactField[] = [];
  if (monthly === null) missing.push('savingsContribution');
  if (inputs.emergency.status === 'blocked') missing.push(...inputs.emergency.missing);
  if (today.status !== 'complete') missing.push('discretionaryTravelSpending');
  if (
    missing.length ||
    monthly === null ||
    today.roomCents === null ||
    inputs.emergency.status !== 'ready'
  )
    return { status: 'blocked', missing: [...new Set(missing)] };
  // Never more than is available to save: no spending capacity is assumed.
  if (monthly > today.roomCents)
    return { status: 'invalid', month: 1, limitCents: today.roomCents };

  const horizon = inputs.assumptions.simulationHorizonMonths;
  const reserve0 = inputs.emergency.input.emergencySavingsCents;
  const target = calculateEmergency(inputs.emergency.input).reserveTargetCents;
  const bucket = {
    id: 'reserve',
    kind: 'reserve' as const,
    startCents: reserve0,
    targetCents: target,
  };
  const sim = simulateGoals({
    monthlyCents: () => monthly,
    buckets: [bucket],
    horizonMonths: horizon,
  });
  const reached = sim.reachedMonth.reserve;
  if (reached === null || reached === undefined) return { status: 'blocked', missing: [] };
  const baseline = simulateGoals({
    monthlyCents: () => inputs.setAsideCents ?? 0,
    buckets: [bucket],
    horizonMonths: horizon,
  }).reachedMonth.reserve;
  const label = (m: number | null | undefined) =>
    m === null || m === undefined ? 'not reached' : m === 0 ? 'already funded' : `month ${m}`;

  const snapshot = engineSnapshot(inputs);
  const t = snapshot.traces;
  const assumptionsUsed = [
    'Income and spending stay constant; no returns, interest, taxes or inflation.',
    'The whole monthly amount goes to emergency savings until the target is reached.',
  ];
  return {
    status: 'ready',
    result: {
      scenarioId: scenario.id,
      baseline: snapshot,
      result: { ...snapshot, goals: sim },
      changes: [
        { label: 'Emergency savings at target', from: label(baseline), to: label(reached) },
      ],
      goalImpacts: [],
      contributions: {
        contributedCents: sim.totals.contributedCents,
        allocatedCents: sim.totals.allocatedCents,
        unallocatedCents: sim.totals.unallocatedCents,
      },
      spendingChangeWindows: [],
      tradeoffs: [],
      assumptionsUsed,
      limitations: [],
      basis: 'simulated',
      inputsBasis:
        inputs.emergency.basis === 'confirmed' && inputs.cashflowBasis === 'confirmed'
          ? 'confirmed'
          : 'preliminary',
      trace: {
        formulaVersion: FORMULA_VERSION,
        assumptionsVersion: inputs.assumptions.version,
        factIds: [...new Set([...t['today.room'].factIds, ...t['safety.runway'].factIds])].sort(),
        goalIds: [],
        assumptionsUsed,
        basis: 'simulated',
        missing: [],
        provenance: t['safety.runway'].provenance,
        method: 'Month-by-month allocation of a fixed monthly amount to emergency savings',
      },
    },
  };
}
