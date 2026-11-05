import type { Action } from '@/lib/actions/contracts';
import { bucketBalanceCents } from '@/lib/actions/lifecycle';
import type { Finding } from '@/lib/advice/contracts';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Goal } from '@/lib/profile/goals';
import type { Scenario, ScenarioOutcome, ScenarioResult } from '@/lib/scenarios/contracts';
import { calculateEmergency } from '@/lib/finance/emergency';
import { homeScenarios } from '@/lib/scenarios/home';
import {
  RESERVE_ALL,
  RESERVE_PLANNED,
  isReserveScenario,
  reserveScenario,
  runReserveScenario,
} from '@/lib/scenarios/reserve';
import { runHomeScenario } from '@/lib/scenarios/run';

/**
 * The fixed home comparison (spec §2.3, S6), run through the engine. This module only selects
 * values out of engine results so the compare card can show them; it computes no money.
 */
export interface ScenarioRow {
  scenario: Scenario;
  outcome: ScenarioOutcome;
  /** Present when the outcome is ready. */
  summary?: ScenarioSummary;
}

export interface ScenarioSummary {
  monthlyCents: number;
  reserveMonth: number | null;
  homeMonth: number;
  /** Months after (+) or before (−) the goal's target month; null without a target month. */
  monthsVsTarget: number | null;
  /** Months vs the current path (A); negative is earlier. */
  monthsVsCurrent: number | null;
  finalHomeCents: number;
  finalUnallocatedCents: number;
  unallocatedCents: number;
  reserveAtPurchaseCents: number;
  contributedCents: number;
  toReserveCents: number;
  toHomeCents: number;
  post: NonNullable<ScenarioResult['postPurchase']>;
  windows: ScenarioResult['spendingChangeWindows'];
}

export interface SensitivityRow {
  /** Travel is back to normal from this month. */
  restoredFromMonth: number;
  homeMonth: number | null;
  topUpDoneMonth: number | null;
  topUpMonthCount: number | null;
}

export interface HomeComparison {
  kind: 'home';
  goalId: string;
  deadlineMonth: number | null;
  rows: ScenarioRow[];
  /** Scenario C's travel-cut sensitivity; empty when C is not offered. */
  sensitivity: SensitivityRow[];
}

export function homeGoalId(goals: readonly Goal[], inputs: PlanningInputs): string | null {
  const ready = inputs.goals.flatMap((g) =>
    g.status === 'ready' && g.input.home ? [g.input] : [],
  );
  const confirmed = goals.filter((g) => g.kind === 'home' && g.status === 'confirmed');
  return ready.find((g) => confirmed.some((c) => c.id === g.goalId))?.goalId ?? null;
}

function summarize(
  result: ScenarioResult,
  goalId: string,
  deadline: number | null,
  engine: EngineSnapshot,
): ScenarioSummary | undefined {
  const sim = result.result.goals;
  const impact = result.goalImpacts.find((g) => g.goalId === goalId);
  // Month 0 is a real answer (already funded), not a missing one.
  if (!sim || impact?.reachedMonth == null || !result.postPurchase) return undefined;
  const home = impact.reachedMonth;
  const last = home > 0 ? sim.months[home - 1] : undefined;
  return {
    monthlyCents: sim.months[0]?.contributedCents ?? 0,
    reserveMonth: sim.reachedMonth.reserve ?? null,
    homeMonth: home,
    monthsVsTarget: deadline === null ? null : home - deadline,
    monthsVsCurrent: impact.deltaMonths,
    finalHomeCents: last?.allocatedCents[goalId] ?? 0,
    finalUnallocatedCents: last?.unallocatedCents ?? 0,
    unallocatedCents: result.contributions.unallocatedCents,
    // Without a reserve bucket (B) the reserve stays at today's balance; a ready scenario
    // implies a ready Safety result, so the engine balance is known.
    reserveAtPurchaseCents: last?.balances.reserve ?? bucketBalanceCents(engine, 'reserve')!,
    contributedCents: result.contributions.contributedCents,
    toReserveCents: result.contributions.allocatedCents.reserve ?? 0,
    toHomeCents: result.contributions.allocatedCents[goalId] ?? 0,
    post: result.postPurchase,
    windows: result.spendingChangeWindows,
  };
}

function sensitivity(
  inputs: PlanningInputs,
  c: Scenario,
  goalId: string,
  reserveMonth: number | null,
): SensitivityRow[] {
  const cut = c.levers.spendingChanges[0];
  if (!cut) return [];
  type Through = Scenario['levers']['spendingChanges'][number]['throughMonth'];
  const withCut = (throughMonth: Through | null): Scenario => ({
    ...c,
    levers: {
      ...c.levers,
      spendingChanges: throughMonth === null ? [] : [{ ...cut, throughMonth }],
    },
  });
  // Golden order (spec §2.3): after the top-up, at purchase, after the reserve is full, never.
  const variants: (Through | null)[] = ['topup_complete', 'purchase'];
  if (reserveMonth) variants.push(reserveMonth);
  variants.push(null);
  return variants.map((through) => {
    const o = runHomeScenario(inputs, withCut(through), goalId);
    if (o.status !== 'ready')
      return { restoredFromMonth: 1, homeMonth: null, topUpDoneMonth: null, topUpMonthCount: null };
    const top = o.result.postPurchase?.topUpMonths ?? null;
    const window = o.result.spendingChangeWindows[0];
    return {
      restoredFromMonth: window ? window.throughMonth + 1 : 1,
      homeMonth: o.result.goalImpacts[0]?.reachedMonth ?? null,
      topUpDoneMonth: top?.through ?? null,
      topUpMonthCount: top ? top.through - top.from + 1 : null,
    };
  });
}

/** null until a confirmed home goal with all its details exists. */
export function compareHome(
  inputs: PlanningInputs,
  engine: EngineSnapshot,
  goals: readonly Goal[],
): HomeComparison | null {
  const goalId = homeGoalId(goals, inputs);
  if (!goalId) return null;
  const input = inputs.goals.find((g) => g.status === 'ready' && g.input.goalId === goalId);
  const deadline = input?.status === 'ready' ? input.input.deadlineMonth : null;
  const rows = homeScenarios(inputs, goalId).map((scenario): ScenarioRow => {
    const outcome = runHomeScenario(inputs, scenario, goalId);
    return {
      scenario,
      outcome,
      ...(outcome.status === 'ready'
        ? { summary: summarize(outcome.result, goalId, deadline, engine) }
        : {}),
    };
  });
  const c = rows.find((r) => r.scenario.id === 'C');
  return {
    kind: 'home',
    goalId,
    deadlineMonth: deadline,
    rows,
    sensitivity: c?.summary ? sensitivity(inputs, c.scenario, goalId, c.summary.reserveMonth) : [],
  };
}

/** One emergency-savings option, read from its engine result. */
export interface ReserveOption {
  id: string;
  monthlyCents: number;
  /** Month the reserve target is reached; 0 = already there. Null when not ready. */
  reachedMonth: number | null;
  /** What stays available each month for other goals. */
  keepsCents: number;
  recommended: boolean;
}

/**
 * Why there is no recommended amount; the advisor then asks instead of choosing one:
 * no confirmed planned savings, planned savings above what is available, or planned savings
 * already going to another goal or accepted plan step.
 */
export type NoRecommendation = 'no_planned_savings' | 'exceeds_available' | 'committed_elsewhere';

export interface ReserveComparison {
  kind: 'reserve';
  rows: ScenarioRow[];
  options: ReserveOption[];
  recommendedId: string | null;
  noRecommendation: NoRecommendation | null;
  availableCents: number;
  reserveCents: number;
  targetCents: number;
  shortfallCents: number;
  /** Months of the hard-month budget the target covers (the person's choice or the default). */
  targetMonths: number;
}

export type Comparison = HomeComparison | ReserveComparison;

/**
 * Emergency-savings options (Guided Experiences E1) when there is no other goal: the person's
 * confirmed planned monthly savings (recommended when it fits and is not committed elsewhere),
 * everything available to save, and any amount they typed (`custom`, previously chosen or new).
 * Amounts above what is available to save run as invalid; nothing is assumed beyond the
 * person's own numbers. null while there is a goal (its comparison applies) or Safety and
 * Today are not complete.
 */
export function compareReserve(
  inputs: PlanningInputs,
  engine: EngineSnapshot,
  goals: readonly Goal[],
  actions: readonly Action[],
  custom: readonly Scenario[],
): ReserveComparison | null {
  if (goals.some((g) => g.status !== 'discarded')) return null;
  const available = engine.today.roomCents;
  if (
    inputs.emergency.status !== 'ready' ||
    engine.today.status !== 'complete' ||
    available === null
  )
    return null;
  const safety = calculateReserve(inputs);
  const planned = inputs.setAsideBasis === 'confirmed' ? inputs.setAsideCents : null;
  const committed = actions.some(
    (a) =>
      a.decision === 'accepted' &&
      a.kind === 'contribution' &&
      a.targetBucket !== undefined &&
      a.targetBucket !== 'reserve',
  );
  const noRecommendation: NoRecommendation | null =
    planned === null || planned <= 0
      ? 'no_planned_savings'
      : planned > available
        ? 'exceeds_available'
        : committed
          ? 'committed_elsewhere'
          : null;
  const scenarios: Scenario[] = [];
  if (noRecommendation === null) scenarios.push(reserveScenario(RESERVE_PLANNED, planned!));
  if (available > 0 && available !== (noRecommendation === null ? planned : null))
    scenarios.push(reserveScenario(RESERVE_ALL, available));
  for (const s of custom)
    if (isReserveScenario(s.id) && !scenarios.some((x) => x.id === s.id)) scenarios.push(s);
  const rows = scenarios.map((scenario) => ({
    scenario,
    outcome: runReserveScenario(inputs, scenario),
  }));
  const options = rows.map(({ scenario, outcome }): ReserveOption => {
    const monthly = scenario.levers.monthlySetAsideCents!;
    return {
      id: scenario.id,
      monthlyCents: monthly,
      reachedMonth:
        outcome.status === 'ready'
          ? (outcome.result.result.goals?.reachedMonth.reserve ?? null)
          : null,
      keepsCents: Math.max(0, available - monthly),
      // A previously chosen 'planned' option is kept for plan checks, but recommended only when
      // it meets every condition today (F-21).
      recommended: scenario.id === RESERVE_PLANNED && noRecommendation === null,
    };
  });
  return {
    kind: 'reserve',
    rows,
    options,
    recommendedId: noRecommendation === null ? RESERVE_PLANNED : null,
    noRecommendation,
    availableCents: available,
    ...safety,
  };
}

function calculateReserve(inputs: PlanningInputs) {
  if (inputs.emergency.status !== 'ready') throw new Error('Safety is not ready');
  const e = calculateEmergency(inputs.emergency.input);
  return {
    reserveCents: inputs.emergency.input.emergencySavingsCents,
    targetCents: e.reserveTargetCents,
    shortfallCents: e.shortfallCents,
    targetMonths: inputs.emergency.input.emergencyTargetMonths,
  };
}

/**
 * Findings a plan carries as information steps. Emergency-savings plans carry none: their
 * single step depends only on Safety, and unrelated gaps (investments, a debt rate) would only
 * add noise to it.
 */
export const planFindings = (c: Comparison, findings: readonly Finding[]) =>
  c.kind === 'reserve' ? [] : findings;
