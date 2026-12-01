import { describe, expect, it } from 'vitest';
import { actionView, dependencySatisfied, type Action } from '@/lib/actions/contracts';
import { provenanceOf } from '@/lib/profile/facts';
import { resolveFacts } from '@/lib/profile/resolve';
import { emptyAppState } from './contracts';
import { createAppReducer, letterId, type AppAction, type StoreState } from './reducer';
import { handBuiltPlan, minimalSnapshot, scenarioCPlan, testDeps } from './test-helpers';

/** Spec §8 step 5, action lifecycle cases (a)–(e), on the Scenario C plan and Jordan's ledger. */

const REQUIRED = ['c_travel', 'c_reserve', 'c_home', 'c_rate', 'c_topup'];

// One reducer for the file, so generated ids never repeat across chained runs.
const reducer = createAppReducer(testDeps(handBuiltPlan));

function run(actions: AppAction[], start?: StoreState) {
  return actions.reduce(reducer, start ?? { app: emptyAppState(), notices: [], hydrated: true });
}

function acceptedPlan() {
  return run([
    { type: 'loadDemo' },
    { type: 'proposePlan', actions: scenarioCPlan() },
    ...REQUIRED.map((id): AppAction => ({ type: 'decide', id, decision: 'accepted' })),
  ]);
}

function views(s: StoreState) {
  const ctx = { actions: s.app.actions, engine: minimalSnapshot(s.app), planMonth: 1 };
  const byId = Object.fromEntries(s.app.actions.map((a) => [a.id, actionView(a, ctx)]));
  return { ctx, byId };
}

function reserve(s: StoreState) {
  return resolveFacts(s.app.ledger).fields.emergencySavings?.value;
}

/** `balance`: the bucket's balance in dollars when the report was prepared. */
const contribute = (id: string, dollars: number, balance: number): AppAction => ({
  type: 'reportContribution',
  id,
  amountCents: dollars * 100,
  operationId: letterId('report'),
  expectedBalanceCents: balance * 100,
});

describe('action lifecycle (a) in sequence', () => {
  it('starts with the travel cut accepted, not started and ready', () => {
    const s = acceptedPlan();
    const { byId } = views(s);
    expect(byId.c_travel).toEqual({
      decision: 'accepted',
      progress: 'not_started',
      readiness: 'ready',
      group: 'next_up',
      aheadOfPlan: false,
    });
    expect(byId.c_assign.group).toBe('not_in_plan');
    expect(byId.c_assign.progress).toBeNull();
  });

  it('a start report makes the travel cut active_reported without changing any balance', () => {
    const before = acceptedPlan();
    const s = run([{ type: 'reportStarted', id: 'c_travel' }], before);
    expect(views(s).byId.c_travel.progress).toBe('active_reported');
    expect(s.app.ledger).toEqual(before.app.ledger);
    expect(s.app.progress).toHaveLength(1);
    expect(s.app.progress[0]).toMatchObject({ kind: 'started', provenance: 'user_reported' });
    expect(s.app.progress[0].factId).toBeUndefined();
  });

  it.each([
    ['not_started', []],
    ['active_reported', [{ type: 'reportStarted', id: 'c_travel' }]],
  ] as const)('accepts $2,000 on the reserve while the cut is %s, not ahead of plan', (_p, pre) => {
    const s = run([...pre, contribute('c_reserve', 2_000, 12_000)], acceptedPlan());
    const entry = s.app.progress.at(-1)!;
    expect(entry).toMatchObject({ kind: 'contribution', amountCents: 200_000, aheadOfPlan: false });
    expect(reserve(s)).toBe(1_400_000);
    const { byId } = views(s);
    expect(byId.c_reserve.progress).toBe('active_reported');
    expect(byId.c_reserve.readiness).toBe('ready');
    expect(byId.c_home.readiness).toBe('waiting');
  });

  it('home funding waits until reported contributions bring emergency cash to $30,000', () => {
    let s = run([contribute('c_reserve', 2_000, 12_000)], acceptedPlan());
    for (let i = 0; i < 7; i++) {
      s = run([contribute('c_reserve', 2_000, 14_000 + 2_000 * i)], s);
      expect(views(s).byId.c_home.readiness).toBe('waiting');
    }
    s = run([contribute('c_reserve', 2_000, 28_000)], s);
    expect(reserve(s)).toBe(3_000_000);
    const { byId } = views(s);
    expect(byId.c_reserve).toMatchObject({ progress: 'target_reached_reported', group: 'done' });
    expect(byId.c_home).toMatchObject({ readiness: 'ready', progress: 'not_started' });
    expect(byId.c_home.group).toBe('next_up');
  });
});

/** Emergency cash $14,000 after one reported contribution, home fund reported to $60,000. */
function outOfSequence() {
  return run(
    [contribute('c_reserve', 2_000, 12_000), contribute('c_home', 45_000, 15_000)],
    acceptedPlan(),
  );
}

describe('action lifecycle (b) out of sequence', () => {
  it('records the home report ahead of plan; dependencies never block a report', () => {
    const s = outOfSequence();
    expect(s.notices).toEqual([]);
    expect(s.app.progress.at(-1)).toMatchObject({
      actionId: 'c_home',
      kind: 'contribution',
      aheadOfPlan: true,
      provenance: 'user_reported',
    });
    expect(s.app.goals[0].savedCents).toBe(6_000_000);
    const { byId, ctx } = views(s);
    expect(byId.c_home).toEqual({
      decision: 'accepted',
      progress: 'target_reached_reported',
      readiness: 'waiting',
      group: 'waiting',
      aheadOfPlan: true,
    });
    expect(dependencySatisfied({ actionId: 'c_home', condition: 'target_reached' }, ctx)).toBe(
      false,
    );
    expect(byId.c_topup.readiness).toBe('waiting');
    expect(byId.c_reserve.progress).toBe('active_reported');
  });
});

describe('action lifecycle (c) downstream readiness', () => {
  it('bringing emergency cash to $30,000 readies home and top-up in one recompute', () => {
    const s = run([contribute('c_reserve', 16_000, 14_000)], outOfSequence());
    expect(reserve(s)).toBe(3_000_000);
    const { byId } = views(s);
    expect(byId.c_reserve.group).toBe('done');
    expect(byId.c_home).toMatchObject({ readiness: 'ready', group: 'done', aheadOfPlan: false });
    expect(byId.c_topup).toMatchObject({ readiness: 'ready', progress: 'not_started' });
  });
});

describe('action lifecycle (d) corrected balances', () => {
  const caseC = () => run([contribute('c_reserve', 16_000, 14_000)], outOfSequence());
  const correct = (field: 'emergencySavings', value: number): AppAction => ({
    type: 'recordManual',
    entries: [{ field, value }],
  });

  it('emergency cash corrected to $29,000 sends actions 2, 3 and 5 back', () => {
    const s = run([correct('emergencySavings', 2_900_000)], caseC());
    const { byId } = views(s);
    expect(byId.c_reserve.progress).toBe('active_reported');
    expect(byId.c_home.readiness).toBe('waiting');
    expect(byId.c_topup.readiness).toBe('waiting');
  });

  it('home fund corrected to $58,000 returns action 3 to next_up and 5 to waiting', () => {
    const s = run(
      [{ type: 'updateGoal', id: 'golden:jordan:home', patch: { savedCents: 5_800_000 } }],
      caseC(),
    );
    const { byId } = views(s);
    expect(byId.c_home).toMatchObject({ progress: 'active_reported', group: 'next_up' });
    expect(byId.c_topup.readiness).toBe('waiting');
  });

  it('gives identical views whatever order the facts were entered in', () => {
    const s = run([correct('emergencySavings', 2_900_000)], caseC());
    const expected = views(s).byId;
    const ledger = s.app.ledger;
    for (let k = 0; k < 20; k++) {
      const shuffled = [...ledger].sort(() => Math.sin(k * 97 + ledger.length) - 0.5);
      const rotated = [
        ...shuffled.slice(k % ledger.length),
        ...shuffled.slice(0, k % ledger.length),
      ];
      const t = { ...s, app: { ...s.app, ledger: rotated } };
      expect(views(t).byId).toEqual(expected);
    }
  });
});

describe('action lifecycle (e) dismissed prerequisites, cycles, rejected reports', () => {
  it('a dismissed prerequisite satisfies no condition', () => {
    const s = run([
      { type: 'loadDemo' },
      { type: 'proposePlan', actions: scenarioCPlan() },
      { type: 'decide', id: 'c_travel', decision: 'dismissed' },
      { type: 'decide', id: 'c_reserve', decision: 'accepted' },
    ]);
    const { byId, ctx } = views(s);
    for (const condition of ['accepted', 'started', 'target_reached', 'done'] as const)
      expect(dependencySatisfied({ actionId: 'c_travel', condition }, ctx)).toBe(false);
    expect(byId.c_reserve).toMatchObject({ readiness: 'waiting', group: 'waiting' });
  });

  it('a proposed prerequisite satisfies nothing', () => {
    const s = run([
      { type: 'loadDemo' },
      { type: 'proposePlan', actions: scenarioCPlan() },
      { type: 'decide', id: 'c_reserve', decision: 'accepted' },
    ]);
    const { ctx } = views(s);
    expect(dependencySatisfied({ actionId: 'c_travel', condition: 'accepted' }, ctx)).toBe(false);
  });

  it('an action on a dependency cycle is never ready', () => {
    const plan = scenarioCPlan().map((a): Action => ({
      ...a,
      decision: 'accepted',
      dependsOn:
        a.id === 'c_travel' ? [{ actionId: 'c_home', condition: 'accepted' }] : a.dependsOn,
    }));
    const ctx = { actions: plan, engine: minimalSnapshot({ ledger: [], goals: [] }), planMonth: 1 };
    for (const id of ['c_travel', 'c_reserve', 'c_home'])
      expect(
        actionView(
          plan.find((a) => a.id === id)!,
          ctx,
        ).readiness,
      ).toBe('waiting');
    expect(
      actionView(
        plan.find((a) => a.id === 'c_rate')!,
        ctx,
      ).readiness,
    ).toBe('ready');
  });

  it.each(['proposed', 'dismissed'] as const)('rejects every report on a %s action', (d) => {
    const pre: AppAction[] = [
      { type: 'loadDemo' },
      { type: 'proposePlan', actions: scenarioCPlan() },
    ];
    if (d === 'dismissed') pre.push({ type: 'decide', id: 'c_reserve', decision: 'dismissed' });
    const before = run(pre);
    for (const r of [
      contribute('c_reserve', 2_000, 12_000),
      { type: 'reportStarted', id: 'c_reserve' } as const,
      { type: 'reportStopped', id: 'c_reserve' } as const,
    ]) {
      const after = run([r], before);
      expect(after.app).toEqual(before.app);
      expect(after.notices).toEqual(['Add this step to your plan before reporting on it.']);
    }
  });

  it('rejects invalid amounts', () => {
    const before = acceptedPlan();
    for (const amountCents of [0, -100, 1.5, Number.NaN]) {
      const after = run(
        [
          {
            type: 'reportContribution',
            id: 'c_reserve',
            amountCents,
            operationId: letterId('report'),
            expectedBalanceCents: 1_200_000,
          },
        ],
        before,
      );
      expect(after.app).toEqual(before.app);
      expect(after.notices).toEqual(['Enter an amount above $0.']);
    }
  });

  it('never produces a verified provenance', () => {
    const s = run(
      [
        { type: 'reportStarted', id: 'c_travel' },
        contribute('c_reserve', 2_000, 12_000),
        contribute('c_home', 1_000, 15_000),
      ],
      acceptedPlan(),
    );
    expect(s.app.progress.every((p) => p.provenance === 'user_reported')).toBe(true);
    expect(s.app.ledger.some((f) => provenanceOf(f) === 'provider_verified')).toBe(false);
  });
});
