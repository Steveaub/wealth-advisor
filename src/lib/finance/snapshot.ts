import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Prepared } from '@/lib/profile/resolve';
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
  /** null until a set-aside, a complete cash flow and at least one goal are confirmed. */
  goals: SimulateGoalsResult | null;
  /** Keyed by headline figure id, e.g. 'safety.runway'. */
  traces: Record<string, Trace>;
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
  const todayPrepared: Prepared<CashflowResult> =
    today.status === 'blocked'
      ? { status: 'blocked', missing: [], conflicts: [] }
      : {
          status: 'ready',
          input: today,
          basis: today.status === 'complete' ? 'confirmed' : 'preliminary',
          fieldsUsed: [],
          assumptionsUsed: [],
        };
  // Current path: the confirmed set-aside fills the reserve, then goals by priority.
  const goals = inputs.goals
    .flatMap((g) => (g.status === 'ready' ? [g.input] : []))
    .sort((a, b) => a.priority - b.priority || (a.goalId < b.goalId ? -1 : 1));
  const setAside = inputs.setAsideCents;
  const timeline =
    today.status === 'complete' &&
    setAside !== null &&
    safety.status === 'ready' &&
    inputs.emergency.status === 'ready' &&
    goals.length
      ? simulateGoals({
          monthlyCents: () => setAside,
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
    safety,
    freedom,
    goals: timeline,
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
