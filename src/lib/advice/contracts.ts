import type { Trace } from '@/lib/finance/trace';
import type { FactField } from '@/lib/profile/facts';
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

export { recommend } from './recommend';
export { buildPlan, buildInvestmentPlan, assertAcyclic } from './plan';
