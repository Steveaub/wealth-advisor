import { money } from '@/components/format';
import type { Action } from '@/lib/actions/contracts';
import { buildPlan, type Finding } from '@/lib/advice/contracts';
import type { AppState } from './contracts';
import type { HomeComparison } from './compare';

export type PlanStatus =
  | { status: 'current' }
  /** The chosen scenario no longer fits today's room; accepted steps are kept, not replaced. */
  | { status: 'infeasible'; text: string }
  /** Still feasible, but the amounts or months the person accepted are out of date. */
  | { status: 'changed'; text: string }
  | { status: 'unavailable'; text: string }
  /** Nothing is left to save toward: every contribution target is reached (from reports). */
  | { status: 'complete'; text: string };

const SCHEDULED: readonly Action['kind'][] = ['contribution', 'spending_change'];
const shape = (a: Action) =>
  JSON.stringify([a.amountCents, a.fromMonth, a.throughMonth, a.targetBucket, a.targetCents]);

/**
 * Rechecks an accepted plan against the current inputs (Codex finding 2). Re-runs the chosen
 * scenario through the engine; a plan that no longer fits, or whose scheduled amounts or months
 * would now differ, is flagged for reassessment. Nothing here changes the plan: replacing it
 * needs the person's explicit choice.
 */
export function planStatus(
  app: Pick<AppState, 'actions' | 'selectedScenarioId'>,
  comparison: HomeComparison | null,
  findings: readonly Finding[],
): PlanStatus {
  const accepted = app.actions.filter((a) => a.decision === 'accepted');
  if (!app.selectedScenarioId || !accepted.length) return { status: 'current' };
  const row = comparison?.rows.find((r) => r.scenario.id === app.selectedScenarioId);
  if (!row)
    return {
      status: 'unavailable',
      text: 'This plan can no longer be checked against your numbers. Review your goal and numbers before relying on it.',
    };
  const o = row.outcome;
  if (o.status === 'invalid')
    return {
      status: 'infeasible',
      text: `This plan no longer fits your numbers: in month ${o.month} there is ${money(o.limitCents)} of room for its monthly set-aside. Your accepted steps are kept until you choose a plan that fits.`,
    };
  if (o.status === 'blocked')
    return {
      status: 'unavailable',
      text: 'Some numbers this plan depends on are missing or unconfirmed, so it cannot be checked right now.',
    };
  let fresh: Action[];
  try {
    fresh = buildPlan(row.scenario, o.result, findings);
  } catch {
    // A failed rebuild must never break the plan view; the accepted plan stays on screen.
    return {
      status: 'unavailable',
      text: 'This plan could not be rechecked against your numbers. Your accepted steps are kept.',
    };
  }
  // A shortfall the post-purchase room can never close is infeasible, never complete.
  const after = o.result.postPurchase;
  if (after && after.topUpCents > 0 && after.topUpMonths === null)
    return {
      status: 'infeasible',
      text: `This plan no longer fits your numbers: emergency cash still needs ${money(after.topUpCents)} after the purchase, and there is ${money(Math.max(0, after.roomCents))} of monthly room to add it. Your accepted steps are kept until you choose a plan that fits.`,
    };
  // Complete only when every target is funded: the home now and no reserve shortfall.
  const funded =
    o.result.goalImpacts.every((g) => g.reachedMonth === 0) && (after?.topUpCents ?? 0) === 0;
  if (funded && !fresh.some((a) => a.kind === 'contribution'))
    return {
      status: 'complete',
      text: 'Every savings target in this plan is reached, based on what you reported.',
    };
  const stale = accepted
    .filter((a) => SCHEDULED.includes(a.kind))
    .some((a) => {
      const now = fresh.find((f) => f.id === a.id);
      return !now || shape(now) !== shape(a);
    });
  return stale
    ? {
        status: 'changed',
        text: 'Your numbers changed, so this plan’s amounts or months would now be different. Review the updated plan; nothing changes until you accept it.',
      }
    : { status: 'current' };
}
