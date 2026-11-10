import { describe, expect, it } from 'vitest';
import { proposalsFrom } from '@/components/advisor/advisor-bridge';
import { pictureModel } from '@/components/advisor/picture-model';
import { quickEntries } from '@/components/advisor/quick-numbers';
import { buildPlan } from '@/lib/advice/contracts';
import { EMERGENCY_SCRIPT, GOLDEN_SCRIPT, journeyFor, scriptedTurn } from '@/lib/advisor/script';
import { customReserveScenario } from '@/lib/scenarios/reserve';
import { compareHome, compareReserve, planFindings } from '@/lib/state/compare';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { planStatus } from '@/lib/state/plan-status';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';

/** Guided Experiences E1: emergency savings on the existing engine, rules and plan lifecycle. */

const reducer = createAppReducer(testDeps());
const step = (app: AppState, ...actions: AppAction[]) =>
  actions.reduce(reducer, { app, notices: [], hydrated: true }).app;
const now = new Date('2026-11-02T12:00:00Z');
let n = 0;
const id = (p: string) => `${p}_${String.fromCharCode(97 + (n++ % 26))}${'x'.repeat(n / 26)}`;

/** Plays the first two scripted steps, confirming each, as "Looks right" would. */
function discovery(): AppState {
  let app = emptyAppState();
  for (const [i, s] of EMERGENCY_SCRIPT.slice(0, 2).entries()) {
    const turn = scriptedTurn(s.message, `turn_${'ab'[i]}`)!;
    const p = proposalsFrom(turn, s.message, now, app.goals, id);
    expect(p.rejected).toBe(0);
    app = step(app, { type: 'proposeFacts', facts: p.facts });
    app = step(app, {
      type: 'confirmFacts',
      ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
    });
  }
  return app;
}

const reserve = (app: AppState, custom = [] as ReturnType<typeof customReserveScenario>[]) => {
  const d = derive(app);
  return { d, c: compareReserve(d.inputs, d.engine, app.goals, app.actions, custom)! };
};

/** Chooses and accepts the recommended amount, as the Plan view would. */
function accept(app: AppState): AppState {
  const { c } = reserve(app);
  const row = c.rows.find((r) => r.scenario.id === 'planned')!;
  if (row.outcome.status !== 'ready') throw new Error('not ready');
  return step(
    app,
    { type: 'setScenarios', scenarios: c.rows.map((r) => r.scenario) },
    { type: 'selectScenario', id: 'planned' },
    { type: 'proposePlan', actions: buildPlan(row.scenario, row.outcome.result, []) },
    { type: 'decide', id: 'planned:reserve', decision: 'accepted' },
  );
}

const quick = (values: Record<string, string>) => {
  const r = quickEntries(values);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return step(emptyAppState(), { type: 'recordManual', entries: r.entries });
};
const JORDAN = {
  takeHomeIncome: '8500',
  essentialSpending: '4000',
  committedSpending: '500',
  diningEntertainmentSpending: '1000',
  discretionaryTravelSpending: '700',
  emergencySavings: '12000',
};

describe('emergency-savings walkthrough (E1)', () => {
  it('scripted discovery gives the golden Safety: 2.4 months, $30,000 target, $18,000 needed', () => {
    const app = discovery();
    const m = pictureModel(derive(app), app.goals);
    expect(m.safety).toMatchObject({
      status: 'ready',
      runway: '2.4',
      target: '$30,000',
      gap: '$18,000',
    });
    expect(app.goals).toEqual([]);
  });

  it('recommends the confirmed planned $1,500 (12 months, keeps $800) over all $2,300 (8 months)', () => {
    const { c } = reserve(discovery());
    expect(c.recommendedId).toBe('planned');
    expect(c.noRecommendation).toBeNull();
    expect(c.options).toEqual([
      {
        id: 'planned',
        monthlyCents: 150_000,
        reachedMonth: 12,
        keepsCents: 80_000,
        recommended: true,
      },
      { id: 'all', monthlyCents: 230_000, reachedMonth: 8, keepsCents: 0, recommended: false },
    ]);
    expect(c).toMatchObject({
      availableCents: 230_000,
      reserveCents: 1_200_000,
      targetCents: 3_000_000,
      shortfallCents: 1_800_000,
      targetMonths: 6,
    });
  });

  it('a typed amount runs through the same engine; more than is available never fits', () => {
    const { c } = reserve(discovery(), [
      customReserveScenario(100_000),
      customReserveScenario(500_000),
    ]);
    const custom = (cents: number) => c.rows.find((r) => r.scenario.id === `custom-${cents}`)!;
    expect(c.options.find((o) => o.id === 'custom-100000')?.reachedMonth).toBe(18);
    expect(custom(500_000).outcome).toEqual({ status: 'invalid', month: 1, limitCents: 230_000 });
  });

  it('asks instead of recommending without confirmed planned savings', () => {
    const { c } = reserve(quick(JORDAN));
    expect(c.recommendedId).toBeNull();
    expect(c.noRecommendation).toBe('no_planned_savings');
    expect(c.options.map((o) => o.id)).toEqual(['all']);
  });

  it('never recommends planned savings above what is available to save', () => {
    const { c } = reserve(quick({ ...JORDAN, savingsContribution: '3000' }));
    expect(c.noRecommendation).toBe('exceeds_available');
    expect(c.options.map((o) => o.id)).toEqual(['all']);
  });

  it('planned savings that are proposed but not yet confirmed are never recommended', () => {
    const s = EMERGENCY_SCRIPT[1];
    const p = proposalsFrom(scriptedTurn(s.message, 'turn_x')!, s.message, now, [], id);
    let app = step(emptyAppState(), { type: 'proposeFacts', facts: p.facts });
    app = step(app, {
      type: 'confirmFacts',
      ids: app.ledger.filter((f) => f.field !== 'savingsContribution').map((f) => f.id),
    });
    const { c } = reserve(app);
    expect(c.recommendedId).toBeNull();
    expect(c.noRecommendation).toBe('no_planned_savings');
  });

  it('choosing the recommendation proposes one reserve step; nothing is accepted for the person', () => {
    const app = discovery();
    const { d, c } = reserve(app);
    const row = c.rows.find((r) => r.scenario.id === 'planned')!;
    if (row.outcome.status !== 'ready') throw new Error('not ready');
    const actions = buildPlan(row.scenario, row.outcome.result, planFindings(c, d.findings));
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: 'planned:reserve',
      kind: 'contribution',
      decision: 'proposed',
      amountCents: 150_000,
      fromMonth: 1,
      throughMonth: 12,
      targetBucket: 'reserve',
      targetCents: 3_000_000,
    });
  });

  it('accept, report $1,500 once (a repeated report is rejected), and Safety moves to 2.7, reported', () => {
    let app = discovery();
    const { d, c } = reserve(app);
    const row = c.rows.find((r) => r.scenario.id === 'planned')!;
    if (row.outcome.status !== 'ready') throw new Error('not ready');
    app = step(
      app,
      { type: 'setScenarios', scenarios: c.rows.map((r) => r.scenario) },
      { type: 'selectScenario', id: 'planned' },
      { type: 'proposePlan', actions: buildPlan(row.scenario, row.outcome.result, []) },
      { type: 'decide', id: 'planned:reserve', decision: 'accepted' },
      {
        type: 'reportContribution',
        id: 'planned:reserve',
        amountCents: 150_000,
        operationId: 'op_1',
        expectedBalanceCents: 1_200_000,
      },
    );
    const again = createAppReducer(testDeps())(
      { app, notices: [], hydrated: true },
      {
        type: 'reportContribution',
        id: 'planned:reserve',
        amountCents: 150_000,
        operationId: 'op_1',
        expectedBalanceCents: 1_200_000,
      },
    );
    expect(again.app.progress).toHaveLength(1);
    const after = derive(app);
    expect(pictureModel(after, app.goals).safety).toMatchObject({
      runway: '2.7',
      cash: '$13,500',
      reported: true,
    });
    // Progress moved the finish month (12 → 11) by design; the plan is still current.
    expect(planStatus(app, reserve(app).c, after.findings, after.inputs).status).toBe('current');
    expect(d.findings.length).toBeGreaterThan(0);

    // A real change to the person's numbers is still flagged for review.
    const changed = step(app, {
      type: 'recordManual',
      entries: [{ field: 'savingsContribution', value: 120_000, period: 'monthly' }],
    });
    expect(
      planStatus(changed, reserve(changed).c, derive(changed).findings, derive(changed).inputs)
        .status,
    ).toBe('changed');
  });

  it('Codex PR #42 P2: taking back part of a reported contribution asks for review', () => {
    let app = accept(discovery());
    app = step(app, {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 150_000,
      operationId: 'op_3',
      expectedBalanceCents: 1_200_000,
    });
    const status = (a: AppState) => {
      const d = derive(a);
      return planStatus(a, reserve(a).c, d.findings, d.inputs).status;
    };
    expect(status(app)).toBe('current');
    // Back to $12,000: the reported $1,500 no longer explains the balance.
    const corrected = step(app, {
      type: 'recordManual',
      entries: [{ field: 'emergencySavings', value: 1_200_000 }],
    });
    expect(status(corrected)).toBe('changed');
  });

  it('Codex PR #42 P2: a chosen plan amount above what is now available is not recommended', () => {
    const app = accept(discovery());
    const lower = step(app, {
      type: 'recordManual',
      entries: [{ field: 'takeHomeIncome', value: 710_000, period: 'monthly' }],
    });
    const chosen = lower.scenarios.filter((s) => s.id === lower.selectedScenarioId);
    const { c } = reserve(lower, chosen);
    expect(c.availableCents).toBe(90_000);
    expect(c.recommendedId).toBeNull();
    expect(c.noRecommendation).toBe('exceeds_available');
    const planned = c.options.find((o) => o.id === 'planned')!;
    expect(planned).toMatchObject({ recommended: false, reachedMonth: null });
    expect(c.rows.find((r) => r.scenario.id === 'planned')?.outcome.status).toBe('invalid');
  });

  it('reaching the target by reports marks the plan complete', () => {
    let app = discovery();
    const { c } = reserve(app);
    const row = c.rows.find((r) => r.scenario.id === 'planned')!;
    if (row.outcome.status !== 'ready') throw new Error('not ready');
    app = step(
      app,
      { type: 'setScenarios', scenarios: c.rows.map((r) => r.scenario) },
      { type: 'selectScenario', id: 'planned' },
      { type: 'proposePlan', actions: buildPlan(row.scenario, row.outcome.result, []) },
      { type: 'decide', id: 'planned:reserve', decision: 'accepted' },
      {
        type: 'reportContribution',
        id: 'planned:reserve',
        amountCents: 1_800_000,
        operationId: 'op_2',
        expectedBalanceCents: 1_200_000,
      },
    );
    expect(planStatus(app, reserve(app).c, derive(app).findings, derive(app).inputs).status).toBe(
      'complete',
    );
  });

  it('any goal keeps its own comparison: the home walkthrough never sees emergency options', () => {
    const demo = step(emptyAppState(), { type: 'loadDemo' });
    const d = derive(demo);
    expect(compareReserve(d.inputs, d.engine, demo.goals, demo.actions, [])).toBeNull();
    expect(compareHome(d.inputs, d.engine, demo.goals)?.kind).toBe('home');
  });

  it('suggestions follow the chosen journey; the home walkthrough is unchanged', () => {
    expect(journeyFor([EMERGENCY_SCRIPT[0].message], [])).toBe('emergency');
    expect(journeyFor([], [])).toBe('home');
    expect(journeyFor(['We want to buy a home in about three years'], ['home'])).toBe('home');
    expect(GOLDEN_SCRIPT.map((s) => s.id)).toEqual([
      'goal',
      'cashflow',
      'balances',
      'home',
      'compare',
      'choose',
    ]);
    for (const s of EMERGENCY_SCRIPT) expect(scriptedTurn(s.message, 't')?.reply).toBe(s.reply);
  });
});
