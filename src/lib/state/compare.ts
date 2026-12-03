import type { Action } from '@/lib/actions/contracts';
import { bucketBalanceCents } from '@/lib/actions/lifecycle';
import type { Finding } from '@/lib/advice/contracts';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type { IncompleteGoal, PlanningInputs } from '@/lib/profile/planning';
import type { Goal } from '@/lib/profile/goals';
import type { Scenario, ScenarioOutcome, ScenarioResult } from '@/lib/scenarios/contracts';
import { calculateEmergency } from '@/lib/finance/emergency';
import { calculateFreedom } from '@/lib/finance/freedom';
import { goalOrder, incompleteBefore } from '@/lib/finance/snapshot';
import { homeScenarios } from '@/lib/scenarios/home';
import {
  RESERVE_ALL,
  RESERVE_PLANNED,
  customReserveScenario,
  isReserveScenario,
  reserveScenario,
  runReserveScenario,
} from '@/lib/scenarios/reserve';
import {
  INVEST_ALL,
  INVEST_PLANNED,
  customInvestScenario,
  investScenario,
  isInvestScenario,
} from '@/lib/scenarios/retirement';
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
  /**
   * Set when another goal comes before the home on the current path (PR #64): option A, which
   * funds only the reserve and the home, is withheld, and the current path is read from the
   * engine timeline Picture shows. null when option A is the current path.
   */
  currentPath: {
    homeMonth: number | null;
    savesFirst: string[];
    /** Earlier goals missing a figure, so the home cannot be timed yet (homeMonth is null). */
    waitingOn: { name: string; missing: IncompleteGoal['missing'] }[];
  } | null;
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

/** "Months vs the current path" is measured against option A, so it is dropped while A is withheld. */
const withCurrent = (s: ScenarioSummary | undefined, withheld: number) =>
  s && withheld ? { ...s, monthsVsCurrent: null } : s;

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
  const order = goalOrder(inputs);
  const ahead = order.slice(
    0,
    order.findIndex((g) => g.goalId === goalId),
  );
  const nameOf = (id: string) => goals.find((x) => x.id === id)?.name ?? 'Another goal';
  const savesFirst = ahead.map((g) => nameOf(g.goalId));
  const waitingOn = incompleteBefore(inputs, goalId).map((g) => ({
    name: nameOf(g.goalId),
    missing: g.missing,
  }));
  const rows = homeScenarios(inputs, goalId).map((scenario): ScenarioRow => {
    const outcome: ScenarioOutcome =
      scenario.id === 'A' && ahead.length
        ? { status: 'unavailable', reason: 'goal_order' }
        : runHomeScenario(inputs, scenario, goalId);
    return {
      scenario,
      outcome,
      ...(outcome.status === 'ready'
        ? {
            summary: withCurrent(summarize(outcome.result, goalId, deadline, engine), ahead.length),
          }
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
    currentPath: ahead.length
      ? {
          homeMonth: waitingOn.length ? null : (engine.goals?.reachedMonth[goalId] ?? null),
          savesFirst,
          waitingOn,
        }
      : null,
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

/** One monthly investment amount and what it would add to Lifestyle coverage, in today's terms. */
export interface InvestOption {
  id: string;
  monthlyCents: number;
  /** Within what is available to save each month. */
  fits: boolean;
  keepsCents: number;
  /** Twelve months at this amount, as a plain sum (no growth or interest). */
  yearCents: number;
  /** Lifestyle coverage (months per year at the withdrawal rate) after adding `yearCents`. */
  coverageAfterYearMonths: number;
}

/**
 * Retirement (Guided Experiences R1): today's Freedom figures from calculateFreedom, and monthly
 * investment amounts to choose from. No recommendation (none is approved for R1), no growth,
 * no retirement date: each amount shows only the plain sum of twelve months and the coverage
 * that sum would add at the illustrative withdrawal rate.
 */
export interface RetirementComparison {
  kind: 'retirement';
  goalId: string;
  scenarios: Scenario[];
  options: InvestOption[];
  /** Why the planned amount is not offered as an option, or null when it is. */
  plannedMissing: NoRecommendation | null;
  availableCents: number;
  investmentsCents: number;
  annualSpendingCents: number;
  withdrawalRate: number;
  coverageMonths: number;
  annualFundingCents: number;
  targetPortfolioCents: number;
  gapCents: number;
  /** Emergency savings still needed to reach their target; null when Safety is not ready. */
  reserveShortfallCents: number | null;
  /**
   * 'preliminary' when the lifestyle, investments or cash flow in use are unconfirmed or
   * estimated. Amounts can be compared then, but not chosen (see canChooseInvestment).
   */
  inputsBasis: 'confirmed' | 'preliminary';
}

export type Comparison = HomeComparison | ReserveComparison | RetirementComparison;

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
  c.kind === 'home' ? findings : [];

/** Whether any option can be chosen now (the Plan view appears for it). */
export function hasReadyOption(c: Comparison | null): boolean {
  if (!c) return false;
  return c.kind === 'retirement'
    ? c.options.some((o) => o.fits)
    : c.rows.some((r) => r.outcome.status === 'ready');
}

/**
 * The retirement comparison, when the person has a confirmed retirement goal (and no home goal,
 * whose comparison comes first). Options follow the same shape as emergency savings: confirmed
 * planned monthly savings when positive, within available to save and not committed to another
 * accepted step; everything available to save; and any amount typed (`custom`). An amount above
 * what is available to save is shown as not fitting and cannot be chosen.
 */
export function compareRetirement(
  inputs: PlanningInputs,
  engine: EngineSnapshot,
  goals: readonly Goal[],
  actions: readonly Action[],
  custom: readonly Scenario[],
): RetirementComparison | null {
  const goal = goals.find((g) => g.kind === 'retirement' && g.status === 'confirmed');
  const available = engine.today.roomCents;
  if (
    !goal ||
    inputs.freedom.status !== 'ready' ||
    engine.today.status !== 'complete' ||
    available === null
  )
    return null;
  const base = inputs.freedom.input;
  const now = calculateFreedom(base);
  const coverage = (investments: number) =>
    calculateFreedom({ ...base, eligibleInvestmentsCents: investments }).fundedMonthsPerYear;
  const planned = inputs.setAsideBasis === 'confirmed' ? inputs.setAsideCents : null;
  const committed = actions.some(
    (a) =>
      a.decision === 'accepted' &&
      a.kind === 'contribution' &&
      a.targetBucket !== undefined &&
      a.targetBucket !== 'investments',
  );
  const plannedMissing: NoRecommendation | null =
    planned === null || planned <= 0
      ? 'no_planned_savings'
      : planned > available
        ? 'exceeds_available'
        : committed
          ? 'committed_elsewhere'
          : null;
  const scenarios: Scenario[] = [];
  if (plannedMissing === null) scenarios.push(investScenario(INVEST_PLANNED, planned!));
  if (available > 0 && available !== (plannedMissing === null ? planned : null))
    scenarios.push(investScenario(INVEST_ALL, available));
  for (const sc of custom)
    if (isInvestScenario(sc.id) && !scenarios.some((x) => x.id === sc.id)) scenarios.push(sc);
  const options = scenarios.map((sc): InvestOption => {
    const monthly = sc.levers.monthlySetAsideCents!;
    return {
      id: sc.id,
      monthlyCents: monthly,
      fits: monthly > 0 && monthly <= available,
      keepsCents: Math.max(0, available - monthly),
      yearCents: monthly * 12,
      coverageAfterYearMonths: coverage(base.eligibleInvestmentsCents + monthly * 12),
    };
  });
  return {
    kind: 'retirement',
    goalId: goal.id,
    scenarios,
    options,
    plannedMissing,
    availableCents: available,
    investmentsCents: base.eligibleInvestmentsCents,
    annualSpendingCents: base.annualSpendingCents,
    withdrawalRate: base.withdrawalRate,
    coverageMonths: now.fundedMonthsPerYear,
    annualFundingCents: now.modeledAnnualFundingCents,
    targetPortfolioCents: now.targetPortfolioCents,
    gapCents: now.fundingGapCents,
    reserveShortfallCents:
      inputs.emergency.status === 'ready'
        ? calculateEmergency(inputs.emergency.input).shortfallCents
        : null,
    inputsBasis:
      inputs.freedom.basis === 'confirmed' && inputs.cashflowBasis === 'confirmed'
        ? 'confirmed'
        : 'preliminary',
  };
}

/**
 * Whether an investment amount can be chosen: it fits within what is available to save, and the
 * numbers it rests on are confirmed. An investment commitment never rests on unconfirmed or
 * estimated inputs (verified inputs, AGENTS.md).
 */
export function canChooseInvestment(c: RetirementComparison, scenarioId: string): boolean {
  const option = c.options.find((o) => o.id === scenarioId);
  return option?.fits === true && c.inputsBasis === 'confirmed';
}

/**
 * The one comparison that applies, as the advisor shell shows it: a home goal's, else a
 * retirement goal's, else emergency savings. The chosen option is carried forward so an accepted
 * plan can still be checked, plus any monthly amount the person just typed (`customCents`).
 * Shared by the shell and the server-side advisor context so both always agree.
 */
export function activeComparison(
  app: {
    goals: readonly Goal[];
    actions: readonly Action[];
    scenarios: readonly Scenario[];
    selectedScenarioId?: string;
  },
  derived: { inputs: PlanningInputs; engine: EngineSnapshot },
  customCents: number | null = null,
): Comparison | null {
  const chosen = app.scenarios.filter((s) => s.id === app.selectedScenarioId);
  const typed = (make: (cents: number) => Scenario) => [
    ...chosen,
    ...(customCents ? [make(customCents)] : []),
  ];
  const { inputs, engine } = derived;
  return (
    compareHome(inputs, engine, app.goals) ??
    compareRetirement(inputs, engine, app.goals, app.actions, typed(customInvestScenario)) ??
    compareReserve(inputs, engine, app.goals, app.actions, typed(customReserveScenario))
  );
}
