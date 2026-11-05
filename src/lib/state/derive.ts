import type { ActionView, PlanContext } from '@/lib/actions/contracts';
import { planViews } from '@/lib/actions/lifecycle';
import { recommend, type Finding } from '@/lib/advice/contracts';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { engineSnapshot, type EngineSnapshot } from '@/lib/finance/snapshot';
import { JORDAN_PLAN_START } from '@/lib/golden/jordan';
import type { FinancialFact } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { toPlanningInputs, type PlanningInputs } from '@/lib/profile/planning';
import { resolveFacts, type Resolution } from '@/lib/profile/resolve';
import type { AppState } from './contracts';

/**
 * The single derivation chain (spec §3 step 6): resolveFacts → toPlanningInputs → engine →
 * recommend → action views. Components read figures only from here; nothing computes money in
 * the UI.
 */
export interface Derived {
  resolution: Resolution;
  inputs: PlanningInputs;
  engine: EngineSnapshot;
  findings: Finding[];
  plan: PlanContext;
  views: Map<string, ActionView>;
}

/** The demo has no passing time; "Simulate next month" (P1) would advance this. */
export const DEMO_PLAN_MONTH = 1;
/** Plan month 1 for the fictional demo, so goal deadlines match the golden scenario. */
export const DEMO_PLAN_START = JORDAN_PLAN_START;

export function snapshotOf(s: { ledger: readonly FinancialFact[]; goals: readonly Goal[] }) {
  const resolution = resolveFacts(s.ledger);
  const inputs = toPlanningInputs(resolution, s.goals, DEFAULT_ASSUMPTIONS, {
    planStart: DEMO_PLAN_START,
  });
  return { resolution, inputs, engine: engineSnapshot(inputs) };
}

export function derive(app: AppState, planMonth = DEMO_PLAN_MONTH): Derived {
  const { resolution, inputs, engine } = snapshotOf(app);
  const plan: PlanContext = { actions: app.actions, engine, planMonth };
  return {
    resolution,
    inputs,
    engine,
    findings: recommend(inputs, engine),
    plan,
    views: planViews(plan),
  };
}
