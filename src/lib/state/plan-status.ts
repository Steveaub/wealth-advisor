import { money } from '@/components/format';
import type { Action } from '@/lib/actions/contracts';
import { buildInvestmentPlan, buildPlan, type Finding } from '@/lib/advice/contracts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { ScenarioOutcome } from '@/lib/scenarios/contracts';
import { runReserveScenario } from '@/lib/scenarios/reserve';
import { runHomeScenario } from '@/lib/scenarios/run';
import type { AppState } from './contracts';
import {
  canChooseInvestment,
  planFindings,
  type Comparison,
  type RetirementComparison,
} from './compare';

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
const acceptedAt = (a: Action) => a.history.findLast((h) => h.to === 'accepted')?.at;

/**
 * Contributions reported to each bucket on this plan's accepted steps since each was accepted.
 * Progress is append-only and step ids repeat across rebuilt plans, so earlier reports (already
 * in the balances the plan was built from) are left out.
 */
function reportedSinceAccepted(
  app: Pick<AppState, 'actions' | 'progress'>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of app.progress) {
    const a = app.actions.find((x) => x.id === p.actionId);
    const since = a && a.decision === 'accepted' ? acceptedAt(a) : undefined;
    if (p.kind !== 'contribution' || !a?.targetBucket || !since || p.at < since) continue;
    out[a.targetBucket] = (out[a.targetBucket] ?? 0) + (p.amountCents ?? 0);
  }
  return out;
}

/**
 * Today's inputs without the reported contributions: the balances the accepted plan was built
 * from, if nothing else changed. null when a balance is now below what was reported (a
 * correction or withdrawal), which is a change of numbers.
 */
function withoutReports(
  inputs: PlanningInputs,
  reported: Record<string, number>,
): PlanningInputs | null {
  const less = (cents: number, bucket: string) => cents - (reported[bucket] ?? 0);
  if (
    inputs.emergency.status === 'ready' &&
    less(inputs.emergency.input.emergencySavingsCents, 'reserve') < 0
  )
    return null;
  for (const g of inputs.goals)
    if (g.status === 'ready' && less(g.input.savedCents, g.input.goalId) < 0) return null;
  return {
    ...inputs,
    emergency:
      inputs.emergency.status === 'ready'
        ? {
            ...inputs.emergency,
            input: {
              ...inputs.emergency.input,
              emergencySavingsCents: less(inputs.emergency.input.emergencySavingsCents, 'reserve'),
            },
          }
        : inputs.emergency,
    goals: inputs.goals.map((g) =>
      g.status === 'ready'
        ? { ...g, input: { ...g.input, savedCents: less(g.input.savedCents, g.input.goalId) } }
        : g,
    ),
  };
}

/**
 * Rechecks an accepted plan against the current inputs (Codex finding 2). Re-runs the chosen
 * scenario through the engine; a plan that no longer fits, or whose scheduled amounts or months
 * would now differ, is flagged for reassessment. Nothing here changes the plan: replacing it
 * needs the person's explicit choice.
 */
export function planStatus(
  app: Pick<AppState, 'actions' | 'selectedScenarioId' | 'progress'>,
  comparison: Comparison | null,
  findings: readonly Finding[],
  inputs: PlanningInputs,
): PlanStatus {
  const accepted = app.actions.filter((a) => a.decision === 'accepted');
  if (!app.selectedScenarioId || !accepted.length) return { status: 'current' };
  const expected = expectedPlan(app, comparison, findings, inputs);
  if (!Array.isArray(expected)) return expected;
  const stale = accepted
    .filter((a) => SCHEDULED.includes(a.kind))
    .some((a) => {
      const now = expected.find((f) => f.id === a.id);
      return !now || shape(now) !== shape(a);
    });
  return stale ? CHANGED : { status: 'current' };
}

/** Steps that set money aside, monthly or once. Information and spending cuts need no room. */
const COMMITS_MONEY: readonly Action['kind'][] = ['contribution', 'one_time'];

export const STEP_OUT_OF_DATE =
  'Your numbers changed since this step was proposed, so it may no longer fit. Nothing was added to your plan. Choose an option again in Plan to see it with your current numbers.';

/**
 * Why a proposed step cannot be accepted now (PR #63), or null when it can. A step that sets
 * money aside must be exactly the step the chosen option builds from today's confirmed numbers:
 * one proposed earlier (or by a reply that arrived late) is never accepted just because it once
 * fit. Information requests and spending cuts need no monthly savings, so they stay acceptable.
 * Deterministic: the same engine run and plan builder as the Plan view.
 */
export function acceptanceProblem(
  app: Pick<AppState, 'actions' | 'selectedScenarioId' | 'progress'>,
  stepId: string,
  comparison: Comparison | null,
  findings: readonly Finding[],
  inputs: PlanningInputs,
): string | null {
  const step = app.actions.find((a) => a.id === stepId);
  if (!step || step.decision !== 'proposed' || !COMMITS_MONEY.includes(step.kind)) return null;
  if (!app.selectedScenarioId || step.scenarioId !== app.selectedScenarioId)
    return STEP_OUT_OF_DATE;
  // An investment commitment never rests on unconfirmed or estimated numbers (AGENTS.md).
  if (comparison?.kind === 'retirement' && !canChooseInvestment(comparison, app.selectedScenarioId))
    return STEP_OUT_OF_DATE;
  const expected = expectedPlan(app, comparison, findings, inputs);
  if (!Array.isArray(expected)) return STEP_OUT_OF_DATE;
  const now = expected.find((a) => a.id === step.id);
  return now && shape(now) === shape(step) && now.title === step.title ? null : STEP_OUT_OF_DATE;
}

/**
 * The chosen option's steps as today's confirmed numbers build them, with contributions
 * reported since acceptance taken out (so the shifts they explain are not changes), or the
 * status saying why the option cannot be rebuilt.
 */
function expectedPlan(
  app: Pick<AppState, 'actions' | 'selectedScenarioId' | 'progress'>,
  comparison: Comparison | null,
  findings: readonly Finding[],
  inputs: PlanningInputs,
): Action[] | PlanStatus {
  if (comparison?.kind === 'retirement') return retirementPlan(app, comparison);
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
      text: `This plan no longer fits your numbers: in month ${o.month} only ${money(o.limitCents)} a month is available to save, less than this plan sets aside. Your accepted steps are kept until you choose a plan that fits.`,
    };
  if (o.status === 'unavailable')
    return {
      status: 'unavailable',
      text:
        o.reason === 'goal_order'
          ? 'Another goal now comes before the home on your current path, so this plan can no longer be checked against it. Your accepted steps are kept; Picture shows the current path.'
          : 'With your housing costs, this plan can no longer be calculated. Your accepted steps are kept; check the housing cost after the purchase in Edit goal details.',
    };
  if (o.status === 'blocked')
    return {
      status: 'unavailable',
      text: 'Some numbers this plan depends on are missing or unconfirmed, so it cannot be checked right now.',
    };
  let fresh: Action[];
  try {
    fresh = buildPlan(row.scenario, o.result, planFindings(comparison!, findings));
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
      text: `This plan no longer fits your numbers: emergency cash still needs ${money(after.topUpCents)} after the purchase, and there is ${money(Math.max(0, after.roomCents))} a month available to save to add it. Your accepted steps are kept until you choose a plan that fits.`,
    };
  // Complete only when every target is funded: the home now and no reserve shortfall.
  const funded =
    o.result.goalImpacts.every((g) => g.reachedMonth === 0) && (after?.topUpCents ?? 0) === 0;
  if (funded && !fresh.some((a) => a.kind === 'contribution'))
    return {
      status: 'complete',
      text: 'Every savings target in this plan is reached, based on what you reported.',
    };
  // Reported contributions move a plan's dates by design (a step finishes sooner, the next one
  // starts sooner). So the accepted steps are compared, months included, with the plan rebuilt
  // from today's numbers minus what was reported since acceptance: only shifts the reports
  // explain are ignored; a correction, withdrawal or any other change is still flagged.
  const reported = reportedSinceAccepted(app);
  let expected = fresh;
  if (Object.keys(reported).length) {
    const base = withoutReports(inputs, reported);
    let outcome: ScenarioOutcome | null = null;
    if (base)
      outcome =
        comparison!.kind === 'home'
          ? runHomeScenario(base, row.scenario, comparison!.goalId)
          : runReserveScenario(base, row.scenario);
    if (outcome?.status !== 'ready') return CHANGED;
    try {
      expected = buildPlan(row.scenario, outcome.result, planFindings(comparison!, findings));
    } catch {
      return CHANGED;
    }
  }
  return expected;
}

/**
 * Retirement plans have one monthly investment step and no months. Reports raise the investments
 * balance but never the step's amount or target, so the step is out of date only when the
 * amount no longer fits or its target (the lifestyle at the withdrawal rate) changed.
 */
function retirementPlan(
  app: Pick<AppState, 'selectedScenarioId'>,
  c: RetirementComparison,
): Action[] | PlanStatus {
  const option = c.options.find((o) => o.id === app.selectedScenarioId);
  const scenario = c.scenarios.find((x) => x.id === app.selectedScenarioId);
  if (!option || !scenario)
    return {
      status: 'unavailable',
      text: 'This plan can no longer be checked against your numbers. Review your goal and numbers before relying on it.',
    };
  if (!option.fits)
    return {
      status: 'infeasible',
      text: `This plan no longer fits your numbers: only ${money(c.availableCents)} a month is available to save, less than this plan invests. Your accepted steps are kept until you choose a plan that fits.`,
    };
  if (c.investmentsCents >= c.targetPortfolioCents)
    return {
      status: 'complete',
      text: 'Your investments reach the amount that would cover 12 of 12 months a year at the illustrative withdrawal rate, based on what you reported.',
    };
  return buildInvestmentPlan(scenario, c);
}

const CHANGED: PlanStatus = {
  status: 'changed',
  text: 'Your numbers changed, so this plan’s amounts or months would now be different. Review the updated plan; nothing changes until you accept it.',
};
