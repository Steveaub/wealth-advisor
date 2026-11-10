import { describe, expect, it } from 'vitest';
import { proposalsFrom } from '@/components/advisor/advisor-bridge';
import { pictureModel } from '@/components/advisor/picture-model';
import { whatChanged } from '@/components/advisor/plan-model';
import { buildInvestmentPlan } from '@/lib/advice/contracts';
import { balanceOf } from '@/lib/advisor/intent-effects';
import { GOLDEN_SCRIPT, RETIREMENT_SCRIPT, journeyFor, scriptedTurn } from '@/lib/advisor/script';
import { customInvestScenario } from '@/lib/scenarios/retirement';
import {
  canChooseInvestment,
  compareHome,
  compareReserve,
  compareRetirement,
} from '@/lib/state/compare';
import { provenanceOf } from '@/lib/profile/facts';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { planStatus } from '@/lib/state/plan-status';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';

/** Guided Experiences R1: retirement on calculateFreedom, the investments bucket and the plan. */

const reducer = createAppReducer(testDeps());
const step = (app: AppState, ...actions: AppAction[]) =>
  actions.reduce(reducer, { app, notices: [], hydrated: true }).app;
const now = new Date('2026-11-02T12:00:00Z');
let n = 0;
const id = (p: string) => `${p}_${String.fromCharCode(97 + (n++ % 26))}${'x'.repeat(n / 26)}`;

/** Plays the first two scripted steps, pressing "Looks right" after each. */
function discovery(): AppState {
  let app = emptyAppState();
  for (const [i, s] of RETIREMENT_SCRIPT.slice(0, 2).entries()) {
    const turn = scriptedTurn(s.message, `turn_${'ab'[i]}`)!;
    const p = proposalsFrom(turn, s.message, now, app.goals, id);
    expect(p.rejected).toBe(0);
    app = step(
      app,
      { type: 'proposeFacts', facts: p.facts },
      ...p.goals.map((goal): AppAction => ({ type: 'upsertGoal', goal })),
    );
    app = step(
      app,
      {
        type: 'confirmFacts',
        ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
      },
      {
        type: 'confirmGoals',
        ids: app.goals.filter((g) => g.status === 'provisional').map((g) => g.id),
      },
    );
  }
  return app;
}

const retirement = (app: AppState, custom = [] as ReturnType<typeof customInvestScenario>[]) => {
  const d = derive(app);
  return { d, c: compareRetirement(d.inputs, d.engine, app.goals, app.actions, custom)! };
};

/** Chooses and accepts the planned amount, as the Plan view would. */
function accept(app: AppState): AppState {
  const { c } = retirement(app);
  const scenario = c.scenarios.find((s) => s.id === 'invest-planned')!;
  return step(
    app,
    { type: 'setScenarios', scenarios: c.scenarios },
    { type: 'selectScenario', id: scenario.id },
    { type: 'proposePlan', actions: buildInvestmentPlan(scenario, c) },
    { type: 'decide', id: 'invest-planned:invest', decision: 'accepted' },
  );
}

const report = (app: AppState, amountCents: number, operationId: string) =>
  step(app, {
    type: 'reportContribution',
    id: 'invest-planned:invest',
    amountCents,
    operationId,
    expectedBalanceCents: balanceOf(app, 'invest-planned:invest'),
  });

/** As the shell does, the chosen option is carried forward so the plan can still be checked. */
const status = (app: AppState) => {
  const d = derive(app);
  const chosen = app.scenarios.filter((s) => s.id === app.selectedScenarioId);
  return planStatus(app, retirement(app, chosen).c, d.findings, d.inputs).status;
};

describe('retirement walkthrough (R1)', () => {
  it('discovery records a retirement goal with no lump sum and shows today’s Lifestyle coverage', () => {
    const app = discovery();
    expect(app.goals).toHaveLength(1);
    expect(app.goals[0]).toMatchObject({
      kind: 'retirement',
      name: 'Retirement',
      status: 'confirmed',
      targetCents: null,
      savedCents: null,
    });
    const m = pictureModel(derive(app), app.goals);
    expect(m.freedom).toMatchObject({
      status: 'ready',
      funded: '0.4',
      annualFunding: '$3,600',
      investments: '$90,000',
      reported: false,
    });
    expect(m.goals[0]).toMatchObject({
      verdict:
        'Lifestyle coverage today: 0.4 of 12 months per year at an illustrative 4% withdrawal rate',
      needs: null,
    });
  });

  it('compares monthly amounts by what twelve months would add, with no growth and no dates', () => {
    const { c } = retirement(discovery(), [customInvestScenario(500_000)]);
    expect(c).toMatchObject({
      kind: 'retirement',
      plannedMissing: null,
      availableCents: 230_000,
      investmentsCents: 9_000_000,
      annualSpendingCents: 10_000_000,
      withdrawalRate: 0.04,
      annualFundingCents: 360_000,
      targetPortfolioCents: 250_000_000,
      gapCents: 241_000_000,
      reserveShortfallCents: 1_800_000,
    });
    expect(c.coverageMonths).toBeCloseTo(0.432, 6);
    expect(c.options.map((o) => [o.id, o.monthlyCents, o.fits, o.keepsCents, o.yearCents])).toEqual(
      [
        ['invest-planned', 150_000, true, 80_000, 1_800_000],
        ['invest-all', 230_000, true, 0, 2_760_000],
        ['invest-custom-500000', 500_000, false, 0, 6_000_000],
      ],
    );
    // Coverage after adding the plain sum: ($90,000 + $18,000) × 4% ÷ ($100,000 / 12).
    expect(c.options[0].coverageAfterYearMonths).toBeCloseTo(0.5184, 6);
    expect(c.options[1].coverageAfterYearMonths).toBeCloseTo(0.56448, 6);
    // Nothing in an option is a month, a date or a growth figure.
    for (const o of c.options)
      expect(Object.keys(o).sort()).toEqual(
        ['coverageAfterYearMonths', 'fits', 'id', 'keepsCents', 'monthlyCents', 'yearCents'].sort(),
      );
  });

  it('a retirement goal keeps its own comparison: no home or emergency options appear', () => {
    const app = discovery();
    const d = derive(app);
    expect(compareHome(d.inputs, d.engine, app.goals)).toBeNull();
    expect(compareReserve(d.inputs, d.engine, app.goals, app.actions, [])).toBeNull();
  });

  it('choosing an amount proposes one investment step with a target and no months', () => {
    const { c } = retirement(discovery());
    const actions = buildInvestmentPlan(c.scenarios[0], c);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: 'invest-planned:invest',
      kind: 'contribution',
      decision: 'proposed',
      amountCents: 150_000,
      targetBucket: 'investments',
      targetCents: 250_000_000,
    });
    expect(actions[0].fromMonth).toBeUndefined();
    expect(actions[0].throughMonth).toBeUndefined();
    expect(actions[0].why).toContain('No end date is shown');
  });

  it('a report appends a reported investments fact once; coverage updates, labeled reported', () => {
    const before = accept(discovery());
    const app = report(before, 150_000, 'op_1');
    const again = report(app, 150_000, 'op_1');
    expect(again.progress).toHaveLength(1);
    expect(again.ledger).toEqual(app.ledger);
    // Append-only: the confirmed $90,000 stays on record beside the reported $91,500.
    const investments = app.ledger.filter((f) => f.field === 'eligibleInvestments');
    expect(investments.map((f) => [f.value, provenanceOf(f)])).toEqual([
      [9_000_000, 'stated'],
      [9_150_000, 'user_reported_change'],
    ]);
    expect(app.progress[0]).toMatchObject({ kind: 'contribution', provenance: 'user_reported' });
    const m = pictureModel(derive(app), app.goals);
    expect(m.freedom).toMatchObject({ investments: '$91,500', reported: true });
    expect(status(app)).toBe('current');
  });

  it('a report needs a confirmed investments balance; without one nothing changes', () => {
    const accepted = accept(discovery());
    // The same accepted plan, but with no confirmed investments figure on record.
    const unconfirmed: AppState = {
      ...accepted,
      ledger: accepted.ledger.filter((f) => f.field !== 'eligibleInvestments'),
    };
    const result = reducer(
      { app: unconfirmed, notices: [], hydrated: true },
      {
        type: 'reportContribution',
        id: 'invest-planned:invest',
        amountCents: 150_000,
        operationId: 'op_2',
        expectedBalanceCents: null,
      },
    );
    expect(result.app.progress).toHaveLength(0);
    expect(result.app.ledger).toEqual(unconfirmed.ledger);
    expect(result.notices.join(' ')).toContain('Confirm your current investments');
  });

  it('plan status: a new lifestyle changes the target; less available to save no longer fits', () => {
    const app = accept(discovery());
    const lifestyle = step(app, {
      type: 'recordManual',
      entries: [{ field: 'desiredLifestyleSpending', value: 8_000_000, period: 'annual' }],
    });
    expect(status(lifestyle)).toBe('changed');
    const income = step(app, {
      type: 'recordManual',
      entries: [{ field: 'takeHomeIncome', value: 710_000, period: 'monthly' }],
    });
    expect(status(income)).toBe('infeasible');
  });

  it('suggestions follow the retirement journey; the home walkthrough is unchanged', () => {
    expect(journeyFor([RETIREMENT_SCRIPT[0].message], [])).toBe('retirement');
    expect(journeyFor([], ['retirement'])).toBe('retirement');
    expect(journeyFor(['We want to build up our emergency savings.'], [])).toBe('emergency');
    expect(GOLDEN_SCRIPT.map((s) => s.id)).toEqual([
      'goal',
      'cashflow',
      'balances',
      'home',
      'compare',
      'choose',
    ]);
    for (const s of RETIREMENT_SCRIPT) expect(scriptedTurn(s.message, 't')?.reply).toBe(s.reply);
  });
});

describe('what changed after an investment report (R1)', () => {
  it('names the new investments and coverage as reported, not verified', () => {
    const before = accept(discovery());
    const after = report(before, 1_800_000, 'op_9');
    const changes = whatChanged(
      pictureModel(derive(before), before.goals),
      pictureModel(derive(after), after.goals),
    );
    expect(changes).toContainEqual({
      label: 'Eligible investments',
      from: '$90,000',
      to: '$108,000 (reported · not verified)',
    });
    expect(changes).toContainEqual({
      label: 'Lifestyle coverage',
      from: '0.4 of 12 months per year',
      to: '0.5 of 12 months per year (reported · not verified)',
    });
  });
});

describe('Codex PR #43 P1: unconfirmed numbers never back an investment choice', () => {
  it('with the goal confirmed but numbers unreviewed, amounts show as preliminary and cannot be chosen', () => {
    let app = emptyAppState();
    const [goalStep, numbers] = RETIREMENT_SCRIPT;
    const g = proposalsFrom(
      scriptedTurn(goalStep.message, 'turn_g')!,
      goalStep.message,
      now,
      [],
      id,
    );
    app = step(app, ...g.goals.map((goal): AppAction => ({ type: 'upsertGoal', goal })));
    app = step(app, { type: 'confirmGoals', ids: app.goals.map((x) => x.id) });
    const f = proposalsFrom(
      scriptedTurn(numbers.message, 'turn_n')!,
      numbers.message,
      now,
      app.goals,
      id,
    );
    app = step(app, { type: 'proposeFacts', facts: f.facts });

    const { c } = retirement(app);
    expect(c).not.toBeNull();
    expect(c.inputsBasis).toBe('preliminary');
    expect(c.options.some((o) => o.fits)).toBe(true);
    for (const o of c.options) expect(canChooseInvestment(c, o.id)).toBe(false);

    // Once the numbers are confirmed, a fitting amount can be chosen.
    const confirmed = step(app, {
      type: 'confirmFacts',
      ids: app.ledger.filter((x) => x.status === 'provisional').map((x) => x.id),
    });
    const after = retirement(confirmed).c;
    expect(after.inputsBasis).toBe('confirmed');
    expect(canChooseInvestment(after, 'invest-planned')).toBe(true);
    expect(canChooseInvestment(after, 'invest-custom-500000')).toBe(false);
  });
});
