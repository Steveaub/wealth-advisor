import { afterEach, describe, expect, it, vi } from 'vitest';
import { pictureModel } from '@/components/advisor/picture-model';
import { planModel } from '@/components/advisor/plan-model';
import { parseAnswer } from '@/components/advisor/plan-checklist';
import { buildPlan } from '@/lib/advice/contracts';
import { JORDAN_INPUTS, jordanHomeGoal } from '@/lib/golden/jordan';
import { emptyState } from '@/lib/intake/contracts';
import { proposeFact, type FinancialFact } from '@/lib/profile/facts';
import { resolveFacts } from '@/lib/profile/resolve';
import { homeScenarios } from '@/lib/scenarios/home';
import { runHomeScenario } from '@/lib/scenarios/run';
import { compareHome } from '@/lib/state/compare';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive, snapshotOf } from '@/lib/state/derive';
import { parseStored } from '@/lib/state/persistence';
import { planStatus } from '@/lib/state/plan-status';
import { createAppReducer, type AppAction, type StoreState } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';

/**
 * Regression tests for the eight findings of the Codex Tier 1 review of 61c078f. Every case runs
 * through the real engine (snapshotOf) and the real reducer, never the minimal test snapshot.
 */
const HOME = 'golden:jordan:home';
const now = new Date('2026-11-01T12:00:00Z');

function store() {
  const reducer = createAppReducer(testDeps({ snapshot: (s) => snapshotOf(s).engine }));
  let s: StoreState = { app: emptyAppState(), notices: [], hydrated: true };
  const run = (...actions: AppAction[]) => {
    for (const a of actions) s = reducer(s, a);
    return s;
  };
  return { run, get: () => s };
}

function demo() {
  const st = store();
  st.run({ type: 'loadDemo' });
  return st;
}

/** Proposes and accepts every required step of scenario `id`, as the plan pane does. */
function acceptPlan(st: ReturnType<typeof store>, id = 'C') {
  const app = st.get().app;
  const d = derive(app);
  const scenarios = homeScenarios(d.inputs, HOME);
  const scenario = scenarios.find((x) => x.id === id)!;
  const out = runHomeScenario(d.inputs, scenario, HOME);
  if (out.status !== 'ready') throw new Error(`scenario ${id} not ready`);
  const actions = buildPlan(scenario, out.result, d.findings);
  st.run(
    { type: 'setScenarios', scenarios },
    { type: 'selectScenario', id },
    { type: 'proposePlan', actions },
    ...actions
      .filter((a) => !a.optional)
      .map((a): AppAction => ({ type: 'decide', id: a.id, decision: 'accepted' })),
  );
  return actions;
}

const reserveOf = (app: AppState) => resolveFacts(app.ledger).fields.emergencySavings?.value;
const view = (app: AppState, id: string) => derive(app).views.get(id)!;

describe('Finding 1 — unconfirmed or estimated inputs are never shown as confirmed', () => {
  function provisionalJordan(estimatedField?: string) {
    let ledger: FinancialFact[] = [];
    for (const i of JORDAN_INPUTS)
      ledger = proposeFact(
        ledger,
        {
          id: `p_${i.field}`,
          field: i.field,
          value: i.value,
          ...(i.period ? { period: i.period } : {}),
          estimated: i.field === estimatedField,
          source: { kind: 'conversation' },
          proposedBy: 'ai',
        },
        now,
      );
    return { ...emptyAppState(), ledger, goals: [jordanHomeGoal(now)] };
  }

  it('complete but provisional Today is preliminary in the engine, trace, picture and scenarios', () => {
    const app = provisionalJordan();
    const d = derive(app);
    expect(d.engine.today.status).toBe('complete');
    expect(d.engine.todayBasis).toBe('preliminary');
    expect(d.engine.traces['today.room'].basis).toBe('preliminary');
    const m = pictureModel(d, app.goals);
    expect(m.today.status === 'complete' && m.today.preliminary).toBe(true);
    expect(m.safety.status === 'ready' && m.safety.preliminary).toBe(true);
    expect(m.goals[0].verdict).toContain('(preliminary)');
    const c = homeScenarios(d.inputs, HOME).find((s) => s.id === 'C')!;
    const out = runHomeScenario(d.inputs, c, HOME);
    expect(out.status === 'ready' && out.result.inputsBasis).toBe('preliminary');
  });

  it('a confirmed estimate is still preliminary; fully confirmed input is confirmed', () => {
    const st = demo();
    const confirmed = derive(st.get().app);
    expect(confirmed.engine.todayBasis).toBe('confirmed');
    expect(confirmed.engine.traces['today.room'].basis).toBe('confirmed');
    const estimate = st.run({
      type: 'recordManual',
      entries: [{ field: 'discretionaryTravelSpending', value: 70_000, period: 'monthly' }],
    }).app;
    const withEstimate = {
      ...estimate,
      ledger: estimate.ledger.map((f) =>
        f.field === 'discretionaryTravelSpending' && f.status === 'confirmed'
          ? { ...f, estimated: true }
          : f,
      ),
    };
    expect(derive(withEstimate).engine.todayBasis).toBe('preliminary');
  });
});

describe('Finding 2 — infeasible set-asides give no timeline; accepted plans are rechecked', () => {
  it('reproduction A: income $0 gives no home date anywhere', () => {
    const st = demo();
    const app = st.run({
      type: 'recordManual',
      entries: [{ field: 'takeHomeIncome', value: 0, period: 'monthly' }],
    }).app;
    const d = derive(app);
    expect(d.engine.today.roomCents).toBe(-620_000);
    expect(d.engine.feasibility).toEqual({
      status: 'infeasible',
      setAsideCents: 150_000,
      roomCents: -620_000,
    });
    expect(d.engine.goals).toBeNull();
    const goal = pictureModel(d, app.goals).goals[0];
    expect(goal.verdict).toBeNull();
    expect(goal.needs).toMatch(/set-aside is more than this month’s room/);
  });

  it('reproduction B: income cut after accepting C flags the plan; nothing is replaced', () => {
    const st = demo();
    const planned = acceptPlan(st);
    const before = st.get().app.actions;
    const app = st.run({
      type: 'recordManual',
      entries: [{ field: 'takeHomeIncome', value: 650_000, period: 'monthly' }],
    }).app;
    const d = derive(app);
    const status = planStatus(
      app,
      compareHome(d.inputs, d.engine, app.goals),
      d.findings,
      d.inputs,
    );
    expect(status.status).toBe('infeasible');
    expect(status.status !== 'current' && status.text).toMatch(
      /only \$800 a month is available to save/,
    );
    expect(app.actions).toEqual(before);
    expect(planned.length).toBe(6);
  });

  it('a smaller change that still fits flags changed amounts for approval', () => {
    const st = demo();
    acceptPlan(st, 'A');
    const app = st.run({
      type: 'recordManual',
      entries: [{ field: 'savingsContribution', value: 120_000, period: 'monthly' }],
    }).app;
    const d = derive(app);
    expect(
      planStatus(app, compareHome(d.inputs, d.engine, app.goals), d.findings, d.inputs).status,
    ).toBe('changed');
  });
});

describe('Finding 3 — fully funded goals stay complete; month zero is a result', () => {
  it('reporting the reserve and home in full completes both and readies the top-up', () => {
    const st = demo();
    acceptPlan(st);
    const app = st.run(
      {
        type: 'reportContribution',
        id: 'C:reserve',
        amountCents: 1_800_000,
        operationId: 'opa',
        expectedBalanceCents: 1_200_000,
      },
      {
        type: 'reportContribution',
        id: `C:goal:${HOME}`,
        amountCents: 4_500_000,
        operationId: 'opb',
        expectedBalanceCents: 1_500_000,
      },
    ).app;
    const d = derive(app);
    expect(d.engine.goals?.months).toEqual([]);
    expect(d.engine.balances[HOME]).toBe(6_000_000);
    expect(view(app, 'C:reserve').progress).toBe('target_reached_reported');
    expect(view(app, `C:goal:${HOME}`).progress).toBe('target_reached_reported');
    expect(view(app, `C:goal:${HOME}`).group).toBe('done');
    expect(view(app, 'C:topup').readiness).toBe('ready');
  });

  it('a home already funded is ready in month 0, not blocked', () => {
    const st = demo();
    const app = st.run({ type: 'updateGoal', id: HOME, patch: { savedCents: 6_000_000 } }).app;
    const d = derive(app);
    const c = homeScenarios(d.inputs, HOME).find((s) => s.id === 'A')!;
    const out = runHomeScenario(d.inputs, c, HOME);
    expect(out.status).toBe('ready');
    if (out.status !== 'ready') return;
    expect(out.result.goalImpacts[0].reachedMonth).toBe(0);
    expect(out.result.changes[0].to).toBe('already funded');
    const comparison = compareHome(d.inputs, d.engine, app.goals)!;
    expect(comparison.rows.find((r) => r.scenario.id === 'A')?.summary?.homeMonth).toBe(0);
  });
});

describe('Finding 4 — one reported contribution counts once', () => {
  it('the same operation id twice changes the balance once and says so', () => {
    const st = demo();
    acceptPlan(st);
    const report: AppAction = {
      type: 'reportContribution',
      id: 'C:reserve',
      amountCents: 200_000,
      operationId: 'opdup',
      expectedBalanceCents: 1_200_000,
    };
    const after = st.run(report, report);
    expect(reserveOf(after.app)).toBe(1_400_000);
    expect(after.app.progress.filter((p) => p.id === 'opdup')).toHaveLength(1);
    expect(after.notices).toContain('That report was already recorded.');
    const runway = derive(after.app).engine.safety;
    expect(runway.status === 'ready' && runway.input.emergencyRunwayMonths).toBe(2.8);
  });

  it('a separate, intentional contribution with a new id is counted', () => {
    const st = demo();
    acceptPlan(st);
    const app = st.run(
      {
        type: 'reportContribution',
        id: 'C:reserve',
        amountCents: 200_000,
        operationId: 'opx',
        expectedBalanceCents: 1_200_000,
      },
      {
        type: 'reportContribution',
        id: 'C:reserve',
        amountCents: 200_000,
        operationId: 'opy',
        expectedBalanceCents: 1_400_000,
      },
    ).app;
    expect(reserveOf(app)).toBe(1_600_000);
  });
});

describe('Finding 5 — information steps use typed fields and close only after a save', () => {
  function withoutDesired() {
    const st = store();
    st.run(
      { type: 'loadDemo' },
      {
        type: 'discardFacts',
        ids: ['golden:jordan:desiredLifestyleSpending'],
      },
    );
    return st;
  }

  it('the plan asks for the desired lifestyle in dollars per year, not a percentage', () => {
    const st = withoutDesired();
    const actions = acceptPlan(st);
    const info = actions.find((a) => a.requestedField === 'desiredLifestyleSpending');
    expect(info?.kind).toBe('information');
    expect(parseAnswer('desiredLifestyleSpending', '100000')).toEqual({
      value: 10_000_000,
      period: 'annual',
    });
    expect(parseAnswer('debtInterestRate', '9')).toEqual({ value: 9 });
    expect(parseAnswer('debtInterestRate', '150')).toHaveProperty('error');
  });

  it('a failed save leaves the step open; a good one saves, confirms and closes it', () => {
    const st = withoutDesired();
    const actions = acceptPlan(st);
    const id = actions.find((a) => a.requestedField === 'desiredLifestyleSpending')!.id;
    const bad = st.run({ type: 'answerInformation', id, value: 'ten' });
    expect(bad.app.actions.find((a) => a.id === id)?.doneReport).toBeUndefined();
    expect(derive(bad.app).engine.freedom.status).toBe('blocked');
    const good = st.run({ type: 'answerInformation', id, value: 10_000_000, period: 'annual' });
    expect(good.app.actions.find((a) => a.id === id)?.doneReport).toBeDefined();
    expect(derive(good.app).engine.freedom.status).toBe('ready');
  });
});

describe('Finding 6 — goal contribution provenance survives plan rebuilds and reloads', () => {
  it('a home report keeps an append-only record across a rebuild and a reload', () => {
    const st = demo();
    acceptPlan(st);
    st.run({
      type: 'reportContribution',
      id: `C:goal:${HOME}`,
      amountCents: 200_000,
      operationId: 'ophome',
      expectedBalanceCents: 1_500_000,
    });
    acceptPlan(st); // rebuild: the plan is replaced
    const app = st.get().app;
    expect(app.goals[0].savedCents).toBe(1_700_000);
    expect(app.goalChanges).toEqual([
      expect.objectContaining({
        goalId: HOME,
        previousCents: 1_500_000,
        newCents: 1_700_000,
        provenance: 'user_reported',
      }),
    ]);
    expect(app.progress.some((p) => p.id === 'ophome')).toBe(true);
    const progressEvents = app.events.filter((e) => e.type === 'progress_reported');
    expect(progressEvents.every((e) => app.progress.some((p) => p.id === e.refId))).toBe(true);
    const reloaded = parseStored(JSON.stringify(app));
    expect(reloaded.ok && reloaded.state.goalChanges).toEqual(app.goalChanges);
    if (!reloaded.ok) return;
    const d = derive(reloaded.state);
    expect(
      pictureModel(d, reloaded.state.goals, reloaded.state.goalChanges).goals[0].savedReported,
    ).toBe(true);
    const item = planModel(reloaded.state, d)
      .nextUp.concat(planModel(reloaded.state, d).waiting)
      .find((i) => i.action.id === `C:goal:${HOME}`);
    expect(item?.progress?.reported).toBe(true);
  });

  it('old saved sessions without the new lists still load', () => {
    const { goalChanges: _a, goalRevisions: _b, ...old } = emptyAppState();
    const loaded = parseStored(JSON.stringify(old));
    expect(loaded.ok && loaded.state.goalChanges).toEqual([]);
  });
});

describe('Finding 7 — rejecting a goal correction keeps the confirmed goal', () => {
  const correction = (target: number) => ({
    ...jordanHomeGoal(now),
    targetCents: target,
    status: 'provisional' as const,
    confirmedAt: undefined,
  });

  it('"Not right" drops only the proposal; calculations still use $60,000', () => {
    const st = demo();
    st.run({ type: 'upsertGoal', goal: correction(7_000_000) });
    let app = st.get().app;
    expect(app.goals[0]).toMatchObject({ status: 'confirmed', targetCents: 6_000_000 });
    expect(app.goalRevisions).toHaveLength(1);
    app = st.run({ type: 'discardGoals', ids: [HOME] }).app;
    expect(app.goals[0]).toMatchObject({ status: 'confirmed', targetCents: 6_000_000 });
    expect(app.goalRevisions).toEqual([]);
    expect(derive(app).engine.goals?.reachedMonth[HOME]).toBe(42);
  });

  it('confirming promotes the correction and recalculates', () => {
    const st = demo();
    st.run({ type: 'upsertGoal', goal: correction(7_000_000) });
    const app = st.run({ type: 'confirmGoals', ids: [HOME] }).app;
    expect(app.goals[0]).toMatchObject({ status: 'confirmed', targetCents: 7_000_000 });
    expect(app.goalRevisions).toEqual([]);
    expect(derive(app).engine.goals?.reachedMonth[HOME]).toBe(49);
  });
});

describe('Finding 8 — credentials never reach Gemini', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const request = (body: object) =>
    new Request('http://localhost:3000/api/advisor', {
      method: 'POST',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const payload = (over: object = {}) => ({
    message: 'We want to buy a home.',
    turnId: 't1',
    history: [],
    state: emptyState(),
    consent: true,
    providerConsent: true,
    ...over,
  });

  it('rejects a token in the message, history or profile context before any outbound call', async () => {
    vi.resetModules();
    vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
    vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
    vi.stubEnv('GEMINI_API_KEY', 'test-key-not-real');
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const { POST } = await import('@/app/api/advisor/route');
    const token = 'token: REVIEW_ONLY_FAKE_TOKEN';
    const cases = [
      payload({ message: token }),
      payload({ history: [{ role: 'user', text: token }] }),
      payload({
        state: {
          facts: [
            {
              id: 'f1',
              field: 'monthlyIncomeCents',
              value: 850_000,
              evidence: token,
              turnId: 't0',
              status: 'confirmed',
              estimated: false,
              source: 'user_report',
            },
          ],
          goals: [],
        },
      }),
    ];
    for (const body of cases) expect((await POST(request(body))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('PR #39 review of 869076f', () => {
  it('P1: a fully completed plan C rechecks safely and shows as complete', () => {
    const st = demo();
    acceptPlan(st);
    const report = (
      id: string,
      amountCents: number,
      operationId: string,
      expectedBalanceCents: number,
    ): AppAction => ({
      type: 'reportContribution',
      id,
      amountCents,
      operationId,
      expectedBalanceCents,
    });
    const app = st.run(
      report('C:reserve', 1_800_000, 'opreserve', 1_200_000),
      report(`C:goal:${HOME}`, 4_500_000, 'ophome', 1_500_000),
      report('C:topup', 540_000, 'optopup', 3_000_000),
    ).app;
    expect(reserveOf(app)).toBe(3_540_000);
    const d = derive(app);
    const comparison = compareHome(d.inputs, d.engine, app.goals)!;
    const c = comparison.rows.find((r) => r.scenario.id === 'C')!;
    expect(c.outcome.status).toBe('ready');
    if (c.outcome.status !== 'ready') return;
    // No zero-month travel-cut window survives, so the rebuild cannot produce an invalid action.
    expect(c.outcome.result.spendingChangeWindows).toEqual([]);
    const result = c.outcome.result;
    expect(() => buildPlan(c.scenario, result, d.findings)).not.toThrow();
    expect(planStatus(app, comparison, d.findings, d.inputs)).toMatchObject({ status: 'complete' });
    expect(view(app, 'C:topup').progress).toBe('target_reached_reported');
    expect(planModel(app, d).done.map((i) => i.action.id)).toEqual(
      expect.arrayContaining(['C:reserve', `C:goal:${HOME}`, 'C:topup']),
    );
  });

  it('P1: a rebuild that throws is reported, never thrown, by the status check', () => {
    const st = demo();
    acceptPlan(st);
    const app = st.get().app;
    const d = derive(app);
    const comparison = compareHome(d.inputs, d.engine, app.goals)!;
    const row = comparison.rows.find((r) => r.scenario.id === 'C')!;
    if (row.outcome.status !== 'ready') throw new Error('C not ready');
    const broken = {
      ...comparison,
      rows: comparison.rows.map((r) =>
        r === row && r.outcome.status === 'ready'
          ? {
              ...r,
              outcome: {
                ...r.outcome,
                result: {
                  ...r.outcome.result,
                  spendingChangeWindows: [
                    { ...r.outcome.result.spendingChangeWindows[0], throughMonth: -1 },
                  ],
                  postPurchase: { ...r.outcome.result.postPurchase!, roomCents: -1 },
                },
              },
            }
          : r,
      ),
    };
    expect(() => planStatus(app, broken, d.findings, d.inputs)).not.toThrow();
  });

  it('P2: a home already funded has no pre-purchase rows; reserve funding starts after purchase', () => {
    const st = demo();
    const app = st.run({ type: 'updateGoal', id: HOME, patch: { savedCents: 6_000_000 } }).app;
    const d = derive(app);
    const scenarios = homeScenarios(d.inputs, HOME);
    const a = scenarios.find((s) => s.id === 'A')!;
    const outA = runHomeScenario(d.inputs, a, HOME);
    if (outA.status !== 'ready') throw new Error('A not ready');
    expect(outA.result.result.goals?.months).toEqual([]);
    expect(outA.result.contributions).toEqual({
      contributedCents: 0,
      allocatedCents: { reserve: 0, [HOME]: 0 },
      unallocatedCents: 0,
    });
    expect(outA.result.postPurchase).toMatchObject({
      topUpCents: 2_340_000,
      reserveTargetCents: 3_540_000,
      roomCents: 140_000,
      topUpMonths: { from: 1, through: 17 },
    });
    const planA = buildPlan(a, outA.result, d.findings);
    expect(planA.map((x) => x.id)).toEqual(['A:info:debtInterestRate', 'A:topup']);
    expect(planA.find((x) => x.id === 'A:topup')?.dependsOn).toEqual([]);

    const c = scenarios.find((s) => s.id === 'C')!;
    const outC = runHomeScenario(d.inputs, c, HOME);
    if (outC.status !== 'ready') throw new Error('C not ready');
    const planC = buildPlan(c, outC.result, d.findings);
    expect(planC.map((x) => x.id)).toEqual([
      'C:cut:discretionaryTravelSpending',
      'C:info:debtInterestRate',
      'C:topup',
    ]);
    expect(planC.find((x) => x.id === 'C:topup')).toMatchObject({
      amountCents: 190_000,
      fromMonth: 1,
      throughMonth: 13,
      targetCents: 3_540_000,
    });
    expect(planC.find((x) => x.id === 'C:cut:discretionaryTravelSpending')?.throughMonth).toBe(13);
  });

  it('the normal Jordan golden scenario is unchanged', () => {
    const d = derive(demo().get().app);
    const c = homeScenarios(d.inputs, HOME).find((s) => s.id === 'C')!;
    const out = runHomeScenario(d.inputs, c, HOME);
    if (out.status !== 'ready') throw new Error('C not ready');
    expect(out.result.goalImpacts[0].reachedMonth).toBe(32);
    expect(out.result.contributions.unallocatedCents).toBe(100_000);
    expect(out.result.postPurchase?.topUpMonths).toEqual({ from: 33, through: 35 });
    expect(out.result.spendingChangeWindows[0].throughMonth).toBe(35);
  });
});

describe('PR #39 review of 758b32f', () => {
  it('P2: a funded home with no post-purchase room is not complete while the reserve is short', () => {
    const st = demo();
    st.run({ type: 'updateGoal', id: HOME, patch: { savedCents: 6_000_000 } });
    acceptPlan(st, 'A');
    expect(st.get().app.actions.find((a) => a.id === 'A:topup')?.decision).toBe('accepted');
    const app = st.run({
      type: 'recordManual',
      entries: [
        { field: 'takeHomeIncome', value: 710_000, period: 'monthly' },
        { field: 'savingsContribution', value: 90_000, period: 'monthly' },
      ],
    }).app;
    const d = derive(app);
    const comparison = compareHome(d.inputs, d.engine, app.goals)!;
    const a = comparison.rows.find((r) => r.scenario.id === 'A')!;
    if (a.outcome.status !== 'ready') throw new Error('A not ready');
    // The reproduction: the reserve still needs $23,400 and the top-up can never finish.
    expect(a.outcome.result.postPurchase).toMatchObject({
      topUpCents: 2_340_000,
      roomCents: 0,
      topUpMonths: null,
    });
    expect(
      buildPlan(a.scenario, a.outcome.result, d.findings).some((x) => x.kind === 'contribution'),
    ).toBe(false);
    const status = planStatus(app, comparison, d.findings, d.inputs);
    expect(status.status).toBe('infeasible');
    expect(status.status !== 'current' && status.text).toMatch(/\$23,400/);
    expect(view(app, 'A:topup').progress).not.toBe('target_reached_reported');
  });
});
