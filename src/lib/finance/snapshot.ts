import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Basis, Prepared } from '@/lib/profile/resolve';
import { calculateCashflow, type CashflowResult } from './cashflow';
import { FORMULA_VERSION } from './contracts';
import { calculateEmergency } from './emergency';
import { calculateFreedom } from './freedom';
import { simulateGoals, type SimulateGoalsResult } from './goals';
import type { Trace, TraceBasis } from './trace';

/** Every engine result for one profile state; the UI renders only from this. */
export interface EngineSnapshot {
  assumptionsVersion: string;
  today: CashflowResult;
  safety: Prepared<ReturnType<typeof calculateEmergency>>;
  freedom: Prepared<ReturnType<typeof calculateFreedom>>;
  /** Today's basis: 'preliminary' unless the cash flow is complete and every input is confirmed. */
  todayBasis: Basis;
  /**
   * The current-path timeline, or null until a set-aside, a complete cash flow, Safety and at
   * least one goal are known, and whenever the set-aside does not fit the monthly room.
   */
  goals: SimulateGoalsResult | null;
  goalsBasis: Basis;
  /** Whether the set-aside fits today's room; 'unknown' until both are known. */
  feasibility:
    | { status: 'feasible' | 'unknown' }
    | { status: 'infeasible'; setAsideCents: number; roomCents: number };
  /** Current balance of each bucket ('reserve' and each ready goal), independent of the timeline. */
  balances: Record<string, number>;
  /** Keyed by headline figure id, e.g. 'safety.runway'. */
  traces: Record<string, Trace>;
}

/**
 * Every confirmed goal in current-path order: priority (1 first), ties by id. A goal missing a
 * figure keeps its place with `input: null`. Shared by the timeline, Picture and the home
 * comparison (PR #64).
 */
export function goalOrder(inputs: PlanningInputs) {
  const ready = inputs.goals.flatMap((g) =>
    g.status === 'ready'
      ? [{ goalId: g.input.goalId, priority: g.input.priority, input: g.input }]
      : [],
  );
  const incomplete = inputs.incompleteGoals.map((g) => ({ ...g, input: null }));
  return [...ready, ...incomplete].sort(
    (a, b) => a.priority - b.priority || (a.goalId < b.goalId ? -1 : 1),
  );
}

/**
 * The goals the current path funds after the reserve, in order. It stops at the first goal
 * missing a figure: what comes after cannot be timed until that figure is known, and an unknown
 * amount is never treated as $0.
 */
export function currentPathGoals(inputs: PlanningInputs) {
  const order = goalOrder(inputs);
  const stop = order.findIndex((g) => g.input === null);
  return (stop < 0 ? order : order.slice(0, stop)).map((g) => g.input!);
}

/** Goals before `goalId` on the current path that are missing a figure; [] when none. */
export function incompleteBefore(inputs: PlanningInputs, goalId: string) {
  const order = goalOrder(inputs);
  const at = order.findIndex((g) => g.goalId === goalId);
  return order
    .slice(0, at < 0 ? 0 : at)
    .flatMap((g) =>
      g.input === null ? inputs.incompleteGoals.filter((x) => x.goalId === g.goalId) : [],
    );
}

/** Runs a prepared input through its calculation, keeping the readiness envelope. */
function run<I, O>(prepared: Prepared<I>, calc: (input: I) => O): Prepared<O> {
  return prepared.status === 'ready' ? { ...prepared, input: calc(prepared.input) } : prepared;
}

const TODAY_FIELDS: FactField[] = [
  'takeHomeIncome',
  'essentialSpending',
  'committedSpending',
  'debtPayment',
  'debtPaymentTreatment',
  'diningEntertainmentSpending',
  'discretionaryTravelSpending',
  'savingsContribution',
];

function trace<T>(
  inputs: PlanningInputs,
  prepared: Prepared<T>,
  method: string,
  extra: Partial<Trace> = {},
  fields: FactField[] = prepared.status === 'ready' ? prepared.fieldsUsed : [],
): Trace {
  const basis: TraceBasis = prepared.status === 'ready' ? prepared.basis : 'preliminary';
  const sources = fields.flatMap((f) => (inputs.sources[f] ? [inputs.sources[f]] : []));
  return {
    formulaVersion: FORMULA_VERSION,
    assumptionsVersion: inputs.assumptions.version,
    factIds: [...new Set(sources.flatMap((s) => s.factIds))].sort(),
    goalIds: [],
    assumptionsUsed: prepared.status === 'ready' ? prepared.assumptionsUsed : [],
    provenance: [...new Set(sources.flatMap((s) => s.provenance))].sort(),
    basis,
    missing:
      prepared.status === 'blocked'
        ? [...prepared.missing, ...prepared.conflicts]
        : prepared.status === 'invalid'
          ? prepared.fields
          : [],
    method,
    ...extra,
  };
}

/**
 * Today, Safety and Freedom for one profile state, each with a trace for "How this was
 * calculated". Fact ids and provenance are filled in by the caller that holds the resolution.
 */
export function engineSnapshot(inputs: PlanningInputs): EngineSnapshot {
  const today = calculateCashflow(inputs.cashflow, inputs.setAsideCents);
  const safety = run(inputs.emergency, calculateEmergency);
  const freedom = run(inputs.freedom, calculateFreedom);
  const todayBasis: Basis =
    today.status === 'complete' &&
    inputs.cashflowBasis === 'confirmed' &&
    inputs.setAsideBasis !== 'preliminary'
      ? 'confirmed'
      : 'preliminary';
  const todayPrepared: Prepared<CashflowResult> =
    today.status === 'blocked'
      ? { status: 'blocked', missing: [], conflicts: [] }
      : { status: 'ready', input: today, basis: todayBasis, fieldsUsed: [], assumptionsUsed: [] };
  // Current path: the set-aside fills the reserve, then goals by priority.
  const goals = currentPathGoals(inputs);
  const setAside = inputs.setAsideCents;
  const feasibility: EngineSnapshot['feasibility'] =
    setAside === null || today.roomCents === null
      ? { status: 'unknown' }
      : setAside > today.roomCents
        ? { status: 'infeasible', setAsideCents: setAside, roomCents: today.roomCents }
        : { status: 'feasible' };
  const balances: Record<string, number> = {};
  if (inputs.emergency.status === 'ready')
    balances.reserve = inputs.emergency.input.emergencySavingsCents;
  if (inputs.freedom.status === 'ready')
    balances.investments = inputs.freedom.input.eligibleInvestmentsCents;
  // Today's balances come from every goal whose figures are known. The current path above may
  // stop at an earlier goal missing a figure; that limits the forecast, never what is saved now.
  for (const g of inputs.goals)
    if (g.status === 'ready') balances[g.input.goalId] = g.input.savedCents;
  const goalsBasis: Basis =
    todayBasis === 'confirmed' && safety.status === 'ready' && safety.basis === 'confirmed'
      ? 'confirmed'
      : 'preliminary';
  const timeline =
    feasibility.status === 'feasible' &&
    safety.status === 'ready' &&
    inputs.emergency.status === 'ready' &&
    goals.length
      ? simulateGoals({
          monthlyCents: () => setAside!,
          buckets: [
            {
              id: 'reserve',
              kind: 'reserve',
              startCents: inputs.emergency.input.emergencySavingsCents,
              targetCents: safety.input.reserveTargetCents,
            },
            ...goals.map((g) => ({
              id: g.goalId,
              kind: 'goal' as const,
              startCents: g.savedCents,
              targetCents: g.targetCents,
              ...(g.deadlineMonth ? { deadlineMonth: g.deadlineMonth } : {}),
            })),
          ],
          horizonMonths: inputs.assumptions.simulationHorizonMonths,
        })
      : null;
  return {
    assumptionsVersion: inputs.assumptions.version,
    today,
    todayBasis,
    safety,
    freedom,
    goals: timeline,
    goalsBasis,
    feasibility,
    balances,
    traces: {
      'today.room': trace(
        inputs,
        todayPrepared,
        'Take-home income − all listed monthly spending',
        { missing: today.missing },
        TODAY_FIELDS,
      ),
      'safety.runway': trace(inputs, inputs.emergency, 'Emergency cash ÷ monthly emergency budget'),
      'safety.target': trace(
        inputs,
        inputs.emergency,
        'Monthly emergency budget × chosen reserve months',
      ),
      'freedom.funded': trace(
        inputs,
        inputs.freedom,
        'Eligible investments × withdrawal rate ÷ desired yearly lifestyle × 12',
      ),
    },
  };
}
