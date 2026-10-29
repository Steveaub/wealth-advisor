import type { PlanningInputs } from '@/lib/profile/planning';
import type { Prepared } from '@/lib/profile/resolve';
import { calculateCashflow, type CashflowResult } from './cashflow';
import type { calculateEmergency } from './emergency';
import type { calculateFreedom } from './freedom';
import type { SimulateGoalsResult } from './goals';
import type { Trace } from './trace';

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

/** B0 stub: the contract is fixed; B2/B3 implement it. */
export function engineSnapshot(inputs: PlanningInputs): EngineSnapshot {
  const blocked = { status: 'blocked' as const, missing: [], conflicts: [] };
  return {
    assumptionsVersion: inputs.assumptions.version,
    today: calculateCashflow(inputs.cashflow, inputs.setAsideCents),
    safety: blocked,
    freedom: blocked,
    goals: null,
    traces: {},
  };
}
