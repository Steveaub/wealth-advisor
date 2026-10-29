import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type { Trace } from '@/lib/finance/trace';
import type { Action } from '@/lib/actions/contracts';
import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Scenario } from '@/lib/scenarios/contracts';

export const RULES_VERSION = '2026-10-29.1';

/** Listed in tie-break order. */
export const RULE_IDS = [
  'deficit',
  'info_gap',
  'starter_reserve',
  'goal_off_target',
  'reserve_gap',
  'debt_rate_screen',
  'known_commitment',
  'unassigned_room',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export interface Finding {
  id: string;
  rule: RuleId;
  rulesVersion: string;
  severity: 'act_now' | 'soon' | 'consider';
  reasonCodes: string[];
  /** The only numbers the advisor may cite about this finding. */
  figures: Record<string, number>;
  /** Information that would change this finding. */
  gaps: FactField[];
  /** 0–3 alternatives, each with its tradeoffs. */
  options: Scenario[];
  relatedGoalIds: string[];
  trace: Trace;
}

/** B0 stub: the contract is fixed; B4 implements it. Order: severity, goal priority, rule order. */
export function recommend(_inputs: PlanningInputs, _results: EngineSnapshot): Finding[] {
  return [];
}

/** B0 stub: the contract is fixed; B4 implements it. Rejects dependency cycles. */
export function buildPlan(_scenario: Scenario, _findings: readonly Finding[]): Action[] {
  return [];
}
