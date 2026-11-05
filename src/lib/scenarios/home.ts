import type { PlanningInputs } from '@/lib/profile/planning';
import type { Scenario } from './contracts';

/** Tier 1's fixed comparison for a home goal (spec §2.3). The amounts are demo choices. */
export const TRAVEL_CUT_CENTS = 50_000;
export const SMALLER_TARGET_STEP_CENTS = 1_000_000;
const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US')}`;

export function homeScenarios(inputs: PlanningInputs, goalId: string): Scenario[] {
  const goal = inputs.goals.find((g) => g.status === 'ready' && g.input.goalId === goalId);
  const target = goal?.status === 'ready' ? goal.input.targetCents : null;
  const cut = Math.min(TRAVEL_CUT_CENTS, inputs.cashflow.travelCents ?? 0);
  const base = { spendingChanges: [], goalTargetOverrides: {} };
  const scenarios: Scenario[] = [
    {
      id: 'A',
      label: 'Current path: reserve, then home',
      levers: { ...base, order: ['reserve', goalId] },
      createdBy: 'rule',
    },
    {
      id: 'B',
      label: 'Home first, reserve unchanged',
      levers: { ...base, order: [goalId] },
      createdBy: 'rule',
    },
  ];
  if (cut > 0)
    scenarios.push({
      id: 'C',
      label: `Cut travel ${dollars(cut)}; reserve, then home`,
      levers: {
        ...base,
        spendingChanges: [
          {
            field: 'discretionaryTravelSpending',
            deltaCents: -cut,
            fromMonth: 1,
            throughMonth: 'topup_complete',
          },
        ],
        order: ['reserve', goalId],
      },
      createdBy: 'rule',
    });
  if (target !== null && target > SMALLER_TARGET_STEP_CENTS)
    scenarios.push({
      id: 'D',
      label: `Smaller home target (${dollars(target - SMALLER_TARGET_STEP_CENTS)})`,
      levers: {
        ...base,
        goalTargetOverrides: { [goalId]: target - SMALLER_TARGET_STEP_CENTS },
        order: ['reserve', goalId],
      },
      createdBy: 'rule',
    });
  return scenarios;
}
