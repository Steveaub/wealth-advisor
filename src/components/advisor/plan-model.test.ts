import { describe, expect, it } from 'vitest';
import { buildPlan } from '@/lib/advice/contracts';
import { compareHome } from '@/lib/state/compare';
import { planStatus } from '@/lib/state/plan-status';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, letterId, type AppAction } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';
import { pictureModel } from './picture-model';
import { findingText, findingsNeedPlan, planModel, tradeoffLines, whatChanged } from './plan-model';
import { quickEntries } from './quick-numbers';

/** Spec §8 step 8 acceptance on the real engine, rules and plan builder (no DOM). */

const reducer = createAppReducer(testDeps());
const step = (app: AppState, ...actions: AppAction[]) =>
  actions.reduce(reducer, { app, notices: [], hydrated: true }).app;

const demo = step(emptyAppState(), { type: 'loadDemo' });
const HOME = 'golden:jordan:home';
const CUT = 'C:cut:discretionaryTravelSpending';
const RESERVE = 'C:reserve';
const HOME_STEP = `C:goal:${HOME}`;

function chooseC(app: AppState) {
  const d = derive(app);
  const cmp = compareHome(d.inputs, d.engine, app.goals)!;
  const c = cmp.rows.find((r) => r.scenario.id === 'C')!;
  if (c.outcome.status !== 'ready') throw new Error('C not ready');
  return step(
    app,
    { type: 'setScenarios', scenarios: cmp.rows.map((r) => r.scenario) },
    { type: 'selectScenario', id: 'C' },
    { type: 'proposePlan', actions: buildPlan(c.scenario, c.outcome.result, d.findings) },
  );
}

const view = (app: AppState) => {
  const d = derive(app);
  const plan = planModel(app, d);
  const all = [...plan.proposed, ...plan.nextUp, ...plan.waiting, ...plan.done];
  const item = (id: string) => all.find((i) => i.action.id === id)!;
  return { d, plan, item, picture: pictureModel(d, app.goals) };
};

const chosen = chooseC(demo);
const REQUIRED = chosen.actions.filter((a) => !a.optional).map((a) => a.id);
const accepted = step(
  chosen,
  ...REQUIRED.map((id): AppAction => ({ type: 'decide', id, decision: 'accepted' })),
);

describe('compare → plan → progress (spec §8 step 8)', () => {
  it('choosing C proposes six actions, the optional one unselected, none accepted', () => {
    const { plan } = view(chosen);
    expect(plan.proposed).toHaveLength(6);
    expect(plan.proposed.filter((i) => i.action.optional).map((i) => i.status)).toEqual([
      'Optional — not selected',
    ]);
    expect(chosen.actions.every((a) => a.decision === 'proposed')).toBe(true);
    expect(chosen.selectedScenarioId).toBe('C');
    expect(REQUIRED).toHaveLength(5);
  });

  it('after accepting the five required steps the cut is "Accepted — not started"', () => {
    const { item, plan } = view(accepted);
    expect(item(CUT).status).toBe('Accepted — not started');
    expect(item(CUT).months).toBe('Months 1–35');
    expect(plan.proposed.map((i) => i.action.optional)).toEqual([true]);
    expect(item(HOME_STEP).waitingFor).toBe(
      'Waiting — starts when emergency cash reaches $30,000 (now $12,000)',
    );
    expect(item('C:topup').waitingFor).toBe(
      'Waiting — starts when the home fund reaches $60,000 (now $15,000)',
    );
  });

  it('"I\'ve started" reads "Started · you reported"', () => {
    const started = step(accepted, { type: 'reportStarted', id: CUT });
    expect(view(started).item(CUT).status).toBe('Started · you reported');
    expect(view(started).item(CUT).log).toEqual(['You reported starting · not verified']);
  });

  it('$2,000 on the reserve: runway 2.8, $14,000 / $30,000, labeled reported, home waits', () => {
    const before = step(accepted, { type: 'reportStarted', id: CUT });
    const after = step(before, {
      type: 'reportContribution',
      id: RESERVE,
      amountCents: 200_000,
      operationId: letterId('report'),
      expectedBalanceCents: 1_200_000,
    });
    const { item, picture } = view(after);
    expect(picture.safety).toMatchObject({
      status: 'ready',
      runway: '2.8',
      cash: '$14,000',
      reported: true,
    });
    expect(item(RESERVE).status).toBe('Started · you reported');
    expect(item(RESERVE).progress).toMatchObject({
      now: '$14,000',
      target: '$30,000',
      reported: true,
    });
    expect(item(RESERVE).log).toEqual(['You reported $2,000 to emergency cash · not verified']);
    expect(item(HOME_STEP).waitingFor).toBe(
      'Waiting — starts when emergency cash reaches $30,000 (now $14,000, reported)',
    );
    const changes = whatChanged(view(before).picture, picture);
    expect(changes).toContainEqual({
      label: 'Months of coverage',
      from: '2.4 months',
      to: '2.8 months (reported · not verified)',
    });
    expect(changes).toContainEqual({
      label: 'Emergency savings',
      from: '$12,000',
      to: '$14,000 (reported · not verified)',
    });
  });

  it('a home report while the reserve is short is shown ahead of plan', () => {
    const app = step(accepted, {
      type: 'reportContribution',
      id: HOME_STEP,
      amountCents: 4_500_000,
      operationId: letterId('report'),
      expectedBalanceCents: 1_500_000,
    });
    const { item } = view(app);
    expect(item(HOME_STEP)).toMatchObject({
      status: 'Target reached · based on your reports',
      badge: 'Home target reached · reported ahead of plan',
    });
    expect(item(HOME_STEP).view.group).toBe('waiting');
    expect(item(HOME_STEP).log).toEqual([
      'You reported $45,000 to the home fund · not verified · ahead of plan',
    ]);
  });

  it('the information step asks for the car-loan rate and is done once answered', () => {
    const id = 'C:info:debtInterestRate';
    expect(view(accepted).item(id).asks).toBe('debtInterestRate');
    const answered = step(
      accepted,
      { type: 'recordManual', entries: [{ field: 'debtInterestRate', value: 9 }] },
      { type: 'reportDone', id },
    );
    expect(view(answered).item(id)).toMatchObject({ status: 'Done · you reported' });
    expect(view(answered).item(id).view.group).toBe('done');
  });

  it('no label claims verification or a transfer', () => {
    const app = step(
      accepted,
      { type: 'reportStarted', id: CUT },
      {
        type: 'reportContribution',
        id: RESERVE,
        amountCents: 200_000,
        operationId: letterId('report'),
        expectedBalanceCents: 1_200_000,
      },
    );
    const text = JSON.stringify(view(app).plan);
    expect(text.replace(/not verified/g, '')).not.toMatch(/verified|transferred|deposited/i);
  });
});

describe('scenario tradeoffs and findings wording', () => {
  const d = derive(demo);
  const cmp = compareHome(d.inputs, d.engine, demo.goals)!;
  const lines = (id: string) => {
    const r = cmp.rows.find((x) => x.scenario.id === id)!;
    if (r.outcome.status !== 'ready') throw new Error(id);
    return tradeoffLines(r.scenario, r.summary!, r.outcome.result.tradeoffs, 6_000_000);
  };

  it('states the spec §2.3 tradeoff for each scenario', () => {
    expect(lines('A')).toContain('Safest order, but the home goal slips 6 months');
    expect(lines('B')).toContain(
      "You'd move in with 2.0 months of safety and need $23,400 more, which takes 17 months at the $1,400 post-purchase room",
    );
    expect(lines('B')).toContain('Home cash ready 6 months before your target');
    expect(lines('C')).toContain('$500/mo less travel for months 1–35');
    expect(lines('C')).toContain('Emergency cash is fully funded before the purchase');
    expect(lines('C')).toContain('$1,000 left set aside, not assigned to any goal');
    expect(lines('D')).toContain(
      'No lifestyle change, but a $50,000 down payment and closing budget instead of $60,000',
    );
    for (const id of ['A', 'B', 'C', 'D'])
      expect(lines(id).some((l) => l.startsWith('After purchase the'))).toBe(true);
  });

  it('findings are worded from their figures and never say "should"', () => {
    const text = d.findings.map(findingText);
    expect(d.findings.map((f) => f.rule)).toEqual([
      'info_gap',
      'goal_off_target',
      'reserve_gap',
      'unassigned_room',
    ]);
    expect(text[0]).toContain('$18,000 debt');
    expect(text[1]).toContain('month 42, 6 months after your target');
    expect(text[2]).toContain('$18,000 short of the $30,000 target (2.4 months today)');
    expect(text[3]).toContain('$800 a month available to save isn’t allocated yet');
    expect(text.join(' ')).not.toMatch(/should/i);
  });
});

describe('when the Plan view must stay reachable (Codex PR #40 P1)', () => {
  const quick = (values: Record<string, string>) => {
    const r = quickEntries(values);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return step(emptyAppState(), { type: 'recordManual', entries: r.entries });
  };

  it('a spending deficit from quick numbers alone, with no goal or comparison, needs Plan', () => {
    const app = quick({
      takeHomeIncome: '3000',
      essentialSpending: '4000',
      committedSpending: '0',
      diningEntertainmentSpending: '0',
      discretionaryTravelSpending: '0',
    });
    const d = derive(app);
    expect(d.findings.map((f) => f.rule)).toContain('deficit');
    expect(compareHome(d.inputs, d.engine, app.goals)).toBeNull();
    expect(findingsNeedPlan(d.findings)).toBe(true);
  });

  it('only missing inputs, which the Picture already names, do not', () => {
    expect(findingsNeedPlan(derive(emptyAppState()).findings)).toBe(false);
    const d = derive(quick({ takeHomeIncome: '8500' }));
    expect(d.findings.map((f) => f.id)).toEqual(['info_gap:results']);
    expect(findingsNeedPlan(d.findings)).toBe(false);
  });

  it('the demo household, with a reserve shortfall and an unknown debt rate, does', () => {
    expect(findingsNeedPlan(derive(demo).findings)).toBe(true);
  });
});

describe('reported progress is not a change of numbers (Guided Experiences E1)', () => {
  const status = (app: AppState) => {
    const d = derive(app);
    return planStatus(app, compareHome(d.inputs, d.engine, app.goals), d.findings, d.inputs).status;
  };

  it('reporting $2,000 on plan C keeps it current, though the reserve now fills sooner', () => {
    expect(status(accepted)).toBe('current');
    const after = step(accepted, {
      type: 'reportContribution',
      id: RESERVE,
      amountCents: 200_000,
      operationId: letterId('report'),
      expectedBalanceCents: 1_200_000,
    });
    expect(status(after)).toBe('current');
  });

  it('a lower set-aside after a report is still flagged', () => {
    const after = step(
      accepted,
      {
        type: 'reportContribution',
        id: RESERVE,
        amountCents: 200_000,
        operationId: letterId('report'),
        expectedBalanceCents: 1_200_000,
      },
      {
        type: 'recordManual',
        entries: [{ field: 'savingsContribution', value: 120_000, period: 'monthly' }],
      },
    );
    expect(status(after)).toBe('changed');
  });

  it('Codex PR #42 P2: a correction after a report is still flagged, even with equal amounts', () => {
    const after = step(
      accepted,
      {
        type: 'reportContribution',
        id: RESERVE,
        amountCents: 200_000,
        operationId: letterId('report'),
        expectedBalanceCents: 1_200_000,
      },
      { type: 'recordManual', entries: [{ field: 'emergencySavings', value: 0 }] },
    );
    expect(status(after)).toBe('changed');
  });
});
