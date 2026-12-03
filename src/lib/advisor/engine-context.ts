import { bucketBalanceCents } from '@/lib/actions/lifecycle';
import { GOAL_FIGURE_LABEL } from '@/lib/profile/planning';
import type { Prepared } from '@/lib/profile/resolve';
import { activeComparison, type Comparison, type ScenarioRow } from '@/lib/state/compare';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { planStatus } from '@/lib/state/plan-status';
import { advisorStateSchema, withoutEvidence, type AdvisorState } from './state-wire';

/**
 * The advisor's view of the person's finances for one turn, rebuilt on the server from the
 * validated state with the same engine the app uses: Today, Safety, Freedom, goals, the options
 * that apply and the plan. Only engine outputs and the person's own records appear here; the
 * model may restate these figures and nothing else it did not hear from the person.
 */
export interface AdvisorContext {
  today: {
    status: 'complete' | 'preliminary' | 'blocked';
    basis: 'confirmed' | 'preliminary';
    incomeCents: number | null;
    spendingCents: number | null;
    availableToSaveCents: number | null;
    plannedMonthlySavingsCents: number | null;
    notYetAllocatedCents: number | null;
    missing: string[];
  };
  safety: Section<{
    emergencySavingsCents: number;
    monthsCovered: number;
    hardMonthBudgetCents: number;
    reserveTargetCents: number;
    targetMonths: number;
    stillNeededCents: number;
  }>;
  freedom: Section<{
    eligibleInvestmentsCents: number;
    lifestyleCostPerYearCents: number;
    lifestyleCoverageMonthsPerYear: number;
    yearlyAmountAtRateCents: number;
    wholeYearCoveredAtCents: number;
    stillNeededCents: number;
  }>;
  withdrawalRatePercent: number;
  goals: {
    id: string;
    kind: string;
    name: string;
    status: string;
    targetCents: number | null;
    savedCents: number | null;
    targetMonth: string | null;
  }[];
  options: ContextOptions | null;
  plan: {
    chosenOptionId: string | null;
    status: string;
    steps: {
      id: string;
      kind: string;
      title: string;
      decision: string;
      progress: string | null;
      amountCents: number | null;
      /** Where a contribution goes: 'reserve', 'investments' or a goal id; null otherwise. */
      targetBucket: string | null;
      targetCents: number | null;
      balanceCents: number | null;
      fromMonth: number | null;
      throughMonth: number | null;
    }[];
  } | null;
}

type Section<T> =
  | ({ status: 'ready'; basis: 'confirmed' | 'preliminary' } & T)
  | { status: 'needs'; missing: string[] };

type ContextOptions =
  | {
      kind: 'home';
      options: {
        id: string;
        label: string;
        status: string;
        /** 'preliminary' when the row uses unconfirmed or estimated numbers; null when not ready. */
        basis: 'confirmed' | 'preliminary' | null;
        monthlyCents: number | null;
        homeCashReadyMonth: number | null;
        monthsVsTarget: number | null;
        reserveFullMonth: number | null;
        monthsCoveredAfterPurchase: number | null;
        topUpCents: number | null;
        /** Why a row cannot be calculated (PR #64); null otherwise. */
        unavailableReason: 'goal_order' | 'post_purchase_budget' | null;
      }[];
      /**
       * When another goal comes before the home, option A is withheld and the current path is
       * the engine timeline Picture shows (PR #64); null when option A is the current path.
       */
      currentPath: {
        homeCashReadyMonth: number | null;
        savesFirst: string[];
        /** Earlier goals missing a figure; the home cannot be timed until they are known. */
        waitingOn: { name: string; missing: string[] }[];
        basis: 'confirmed' | 'preliminary';
      } | null;
    }
  | {
      kind: 'emergency';
      recommendedId: string | null;
      options: {
        id: string;
        label: string;
        status: string;
        basis: 'confirmed' | 'preliminary' | null;
        monthlyCents: number;
        targetReachedInMonths: number | null;
        stillAvailableMonthlyCents: number;
      }[];
    }
  | {
      kind: 'retirement';
      basis: 'confirmed' | 'preliminary';
      options: {
        id: string;
        label: string;
        fits: boolean;
        monthlyCents: number;
        addedOverTwelveMonthsCents: number;
        coverageWithThatAddedMonthsPerYear: number;
        stillAvailableMonthlyCents: number;
      }[];
    };

const oneDecimal = (n: number) => Math.round(n * 10) / 10;
const needs = <T>(p: Prepared<T>): { status: 'needs'; missing: string[] } => ({
  status: 'needs',
  missing:
    p.status === 'blocked'
      ? [...p.missing, ...p.conflicts]
      : p.status === 'invalid'
        ? [...p.fields]
        : [],
});
/** The basis the Plan view labels a row with ("Preliminary — these comparisons use…"). */
const rowBasis = (r: ScenarioRow) =>
  r.outcome.status === 'ready' ? r.outcome.result.inputsBasis : null;

function options(
  c: Comparison | null,
  goalsBasis: 'confirmed' | 'preliminary',
): ContextOptions | null {
  if (!c) return null;
  if (c.kind === 'home')
    return {
      kind: 'home',
      options: c.rows.map((r) => ({
        id: r.scenario.id,
        label: r.scenario.label,
        status: r.outcome.status,
        basis: rowBasis(r),
        monthlyCents: r.summary?.monthlyCents ?? null,
        homeCashReadyMonth: r.summary?.homeMonth ?? null,
        monthsVsTarget: r.summary?.monthsVsTarget ?? null,
        reserveFullMonth: r.summary?.reserveMonth ?? null,
        monthsCoveredAfterPurchase: r.summary ? oneDecimal(r.summary.post.runwayMonths) : null,
        topUpCents: r.summary?.post.topUpCents ?? null,
        unavailableReason: r.outcome.status === 'unavailable' ? r.outcome.reason : null,
      })),
      currentPath: c.currentPath && {
        homeCashReadyMonth: c.currentPath.homeMonth,
        savesFirst: c.currentPath.savesFirst,
        waitingOn: c.currentPath.waitingOn.map((w) => ({
          name: w.name,
          missing: w.missing.map((m) => GOAL_FIGURE_LABEL[m]),
        })),
        basis: goalsBasis,
      },
    };
  if (c.kind === 'reserve')
    return {
      kind: 'emergency',
      recommendedId: c.recommendedId,
      options: c.options.map((o) => {
        const row = c.rows.find((r) => r.scenario.id === o.id)!;
        return {
          id: o.id,
          label: row.scenario.label,
          status: row.outcome.status,
          basis: rowBasis(row),
          monthlyCents: o.monthlyCents,
          targetReachedInMonths: o.reachedMonth,
          stillAvailableMonthlyCents: o.keepsCents,
        };
      }),
    };
  return {
    kind: 'retirement',
    basis: c.inputsBasis,
    options: c.options.map((o) => ({
      id: o.id,
      label: c.scenarios.find((s) => s.id === o.id)!.label,
      fits: o.fits,
      monthlyCents: o.monthlyCents,
      addedOverTwelveMonthsCents: o.yearCents,
      coverageWithThatAddedMonthsPerYear: oneDecimal(Math.min(12, o.coverageAfterYearMonths)),
      stillAvailableMonthlyCents: o.keepsCents,
    })),
  };
}

/**
 * The context for an app state (the browser's view, or the server's rebuilt one), with any
 * monthly amount typed into the options, exactly as the shell shows them.
 */
export function contextFromApp(
  app: AppState,
  customAmountCents: number | null = null,
): AdvisorContext {
  const d = derive(app);
  const { engine, inputs } = d;
  const t = engine.today;
  const s = engine.safety;
  const f = engine.freedom;
  const comparison = activeComparison(app, d, customAmountCents);
  return {
    today: {
      status: t.status,
      basis: engine.todayBasis,
      incomeCents: inputs.cashflow.incomeCents,
      spendingCents: t.spendingCents,
      availableToSaveCents: t.roomCents,
      plannedMonthlySavingsCents: t.setAsideCents,
      notYetAllocatedCents: t.unassignedRoomCents,
      missing: [...t.missing],
    },
    safety:
      s.status === 'ready' && inputs.emergency.status === 'ready'
        ? {
            status: 'ready',
            basis: s.basis,
            emergencySavingsCents: inputs.emergency.input.emergencySavingsCents,
            monthsCovered: oneDecimal(s.input.emergencyRunwayMonths),
            hardMonthBudgetCents: s.input.monthlyEmergencyBudgetCents,
            reserveTargetCents: s.input.reserveTargetCents,
            targetMonths: inputs.emergency.input.emergencyTargetMonths,
            stillNeededCents: s.input.shortfallCents,
          }
        : needs(s),
    freedom:
      f.status === 'ready' && inputs.freedom.status === 'ready'
        ? {
            status: 'ready',
            basis: f.basis,
            eligibleInvestmentsCents: inputs.freedom.input.eligibleInvestmentsCents,
            lifestyleCostPerYearCents: inputs.freedom.input.annualSpendingCents,
            lifestyleCoverageMonthsPerYear: oneDecimal(f.input.cappedFundedMonthsPerYear),
            yearlyAmountAtRateCents: f.input.modeledAnnualFundingCents,
            wholeYearCoveredAtCents: f.input.targetPortfolioCents,
            stillNeededCents: f.input.fundingGapCents,
          }
        : needs(f),
    withdrawalRatePercent: oneDecimal(inputs.assumptions.withdrawalRate * 100),
    goals: app.goals
      .filter((g) => g.status !== 'discarded')
      .map((g) => ({
        id: g.id,
        kind: g.kind,
        name: g.name,
        status: g.status,
        targetCents: g.targetCents,
        savedCents: g.savedCents,
        targetMonth: g.targetMonth,
      })),
    options: options(comparison, engine.goalsBasis),
    plan: app.actions.length
      ? {
          chosenOptionId: app.selectedScenarioId ?? null,
          status: planStatus(app, comparison, d.findings, inputs).status,
          steps: app.actions.map((a) => ({
            id: a.id,
            kind: a.kind,
            title: a.title,
            decision: a.decision,
            progress: d.views.get(a.id)?.progress ?? null,
            amountCents: a.amountCents ?? null,
            targetBucket: a.targetBucket ?? null,
            targetCents: a.targetCents ?? null,
            balanceCents: a.targetBucket ? bucketBalanceCents(engine, a.targetBucket) : null,
            fromMonth: a.fromMonth ?? null,
            throughMonth: a.throughMonth ?? null,
          })),
        }
      : null,
  };
}

/** The app state the server rebuilds from untrusted wire state: validated, evidence removed. */
export function appFromWire(wire: unknown): { app: AppState; customAmountCents: number | null } {
  const { customAmountCents, ...state }: AdvisorState = withoutEvidence(
    advisorStateSchema.parse(wire),
  );
  return { app: { ...emptyAppState(), ...state }, customAmountCents: customAmountCents ?? null };
}

/** The server's rebuilt context from untrusted wire state: validated, evidence removed. */
export function contextFromWire(wire: unknown): AdvisorContext {
  const { app, customAmountCents } = appFromWire(wire);
  return contextFromApp(app, customAmountCents);
}

/**
 * Every free-text string the model would receive from the context (option labels, step titles,
 * goal names and the like). Identifiers are checked as opaque references by the schema; these
 * go through the same sensitive-text detector as the message (Codex PR #44 P1).
 */
export function contextText(c: AdvisorContext): string[] {
  // Opaque references, checked by the schema rather than the text detector.
  const ids = new Set(['id', 'chosenOptionId', 'recommendedId', 'targetBucket']);
  const out: string[] = [];
  const walk = (v: unknown, key = ''): void => {
    if (typeof v === 'string') {
      if (!ids.has(key)) out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(c);
  return out;
}

type Quantity = {
  value: number;
  unit: 'usd' | 'months' | 'percent';
  period: 'month' | 'year' | null;
};

/**
 * Every figure in the context, typed for grounding: model prose may restate exactly these
 * engine figures (with the right unit and period), and no others it did not hear from the person.
 */
export function contextQuantities(c: AdvisorContext): Quantity[] {
  const out: Quantity[] = [];
  const usd = (cents: number | null | undefined, period: Quantity['period']) => {
    if (cents !== null && cents !== undefined)
      out.push({ value: cents / 100, unit: 'usd', period });
  };
  const months = (n: number | null | undefined, period: Quantity['period'] = null) => {
    if (n !== null && n !== undefined) out.push({ value: Math.abs(n), unit: 'months', period });
  };
  const t = c.today;
  for (const v of [
    t.incomeCents,
    t.spendingCents,
    t.availableToSaveCents,
    t.plannedMonthlySavingsCents,
    t.notYetAllocatedCents,
  ])
    usd(v, 'month');
  if (c.safety.status === 'ready') {
    const s = c.safety;
    usd(s.emergencySavingsCents, null);
    usd(s.hardMonthBudgetCents, 'month');
    usd(s.reserveTargetCents, null);
    usd(s.stillNeededCents, null);
    months(s.monthsCovered);
    months(s.targetMonths);
  }
  if (c.freedom.status === 'ready') {
    const f = c.freedom;
    usd(f.eligibleInvestmentsCents, null);
    usd(f.lifestyleCostPerYearCents, 'year');
    usd(f.yearlyAmountAtRateCents, 'year');
    usd(f.wholeYearCoveredAtCents, null);
    usd(f.stillNeededCents, null);
    months(f.lifestyleCoverageMonthsPerYear, 'year');
    months(f.lifestyleCoverageMonthsPerYear);
  }
  out.push({ value: c.withdrawalRatePercent, unit: 'percent', period: null });
  for (const g of c.goals) {
    usd(g.targetCents, null);
    usd(g.savedCents, null);
  }
  const o = c.options;
  if (o?.kind === 'home')
    for (const x of o.options) {
      usd(x.monthlyCents, 'month');
      usd(x.topUpCents, null);
      months(x.homeCashReadyMonth);
      months(x.monthsVsTarget);
      months(x.reserveFullMonth);
      months(x.monthsCoveredAfterPurchase);
    }
  if (o?.kind === 'emergency')
    for (const x of o.options) {
      usd(x.monthlyCents, 'month');
      usd(x.stillAvailableMonthlyCents, 'month');
      months(x.targetReachedInMonths);
    }
  if (o?.kind === 'retirement')
    for (const x of o.options) {
      usd(x.monthlyCents, 'month');
      usd(x.stillAvailableMonthlyCents, 'month');
      usd(x.addedOverTwelveMonthsCents, null);
      months(x.coverageWithThatAddedMonthsPerYear, 'year');
      months(x.coverageWithThatAddedMonthsPerYear);
    }
  for (const st of c.plan?.steps ?? []) {
    usd(st.amountCents, 'month');
    usd(st.targetCents, null);
    usd(st.balanceCents, null);
  }
  return out;
}

const cache = new WeakMap<object, AdvisorContext | null>();

/**
 * The rebuilt context for a turn's request, built once and shared by the model context and the
 * grounding check. null when the request carries no advisor state (the older /intake page, or a
 * session over the size budget) or it cannot be rebuilt; the turn then proceeds as before.
 */
export function contextForRequest(request: { advisor?: object }): AdvisorContext | null {
  const wire = request.advisor;
  if (!wire) return null;
  if (!cache.has(wire)) {
    let context: AdvisorContext | null = null;
    try {
      context = contextFromWire(wire);
    } catch {
      context = null;
    }
    cache.set(wire, context);
  }
  return cache.get(wire)!;
}
