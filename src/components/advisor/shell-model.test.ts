import { describe, expect, it } from 'vitest';
import { JORDAN_INPUTS, QUICK_NUMBERS } from '@/lib/golden/jordan';
import { emptyAppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, letterId, type AppAction } from '@/lib/state/reducer';
import { handBuiltPlan, testDeps } from '@/lib/state/test-helpers';
import { MODE_LABELS } from '@/lib/advisor/contracts';
import { scriptedTurn, GOLDEN_SCRIPT } from '@/lib/advisor/script';
import type { AppState } from '@/lib/state/contracts';
import { mergeGoal, proposalsFrom } from './advisor-bridge';
import { opener, pictureModel } from './picture-model';
import { parseDollars, quickEntries } from './quick-numbers';

/** Spec §8 step 6 acceptance, on the pure model behind the shell (no DOM). */

const reducer = createAppReducer(testDeps(handBuiltPlan));
const run = Object.assign((actions: AppAction[]) => run.from(emptyAppState(), actions), {
  from: (app: AppState, actions: AppAction[]) =>
    actions.reduce(reducer, { app, notices: [], hydrated: true }).app,
});
const model = (actions: AppAction[]) => {
  const app = run(actions);
  return pictureModel(derive(app), app.goals);
};

/** Jordan's eight Quick-numbers values as the person would type them. */
const typed = Object.fromEntries(
  QUICK_NUMBERS.map((f) => [
    f,
    (Number(JORDAN_INPUTS.find((i) => i.field === f)!.value) / 100).toLocaleString('en-US'),
  ]),
);
const quick = (values: Record<string, string>): AppAction => {
  const r = quickEntries(values);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return { type: 'recordManual', entries: r.entries };
};

describe('Quick numbers path', () => {
  it("Jordan's eight values give golden Today and Safety, and Freedom needs the lifestyle", () => {
    const m = model([quick(typed)]);
    expect(m.today).toMatchObject({
      status: 'complete',
      spending: '$6,200',
      room: '$2,300',
      setAside: '$1,500',
      unassigned: '$800',
    });
    expect(m.safety).toMatchObject({
      status: 'ready',
      runway: '2.4',
      target: '$30,000',
      gap: '$18,000',
      reported: false,
    });
    expect(m.freedom).toEqual({ status: 'blocked', needs: 'Needs: desired lifestyle' });
  });

  it('gives the same Today and Safety as the demo household', () => {
    const viaQuick = model([quick(typed)]);
    const viaDemo = model([{ type: 'loadDemo' }]);
    expect(viaQuick.today).toEqual(viaDemo.today);
    expect(viaQuick.safety).toEqual(viaDemo.safety);
    expect(viaDemo.freedom).toMatchObject({ status: 'ready', funded: '0.4' });
  });

  it('blank travel makes Today preliminary with room before travel $3,000 and no timeline', () => {
    const m = model([quick({ ...typed, discretionaryTravelSpending: '' })]);
    expect(m.today).toMatchObject({
      status: 'preliminary',
      roomBeforeMissing: '$3,000',
      label: 'Preliminary — missing: travel',
    });
    expect(JSON.stringify(m.today)).not.toContain('$0');
  });

  it('adding travel afterwards gives the complete golden Today', () => {
    const m = model([
      quick({ ...typed, discretionaryTravelSpending: '' }),
      quick({ discretionaryTravelSpending: '700' }),
    ]);
    expect(m.today).toMatchObject({ status: 'complete', spending: '$6,200', room: '$2,300' });
  });

  it('blank planned savings shows "Needs: planned monthly savings" instead of any timeline', () => {
    const app = run([{ type: 'loadDemo' }]);
    const withoutSetAside = {
      ...app,
      ledger: app.ledger.filter((f) => f.field !== 'savingsContribution'),
    };
    const m = pictureModel(derive(withoutSetAside), withoutSetAside.goals);
    expect(m.today).toMatchObject({ status: 'complete', setAside: null, unassigned: null });
    expect(m.goals[0]).toMatchObject({ verdict: null, needs: 'Needs: planned monthly savings' });
  });

  it('the demo home goal reads month 42, 6 months after the target', () => {
    const m = model([{ type: 'loadDemo' }]);
    expect(m.goals[0].verdict).toBe('Home cash ready month 42, 6 months after your target');
  });

  it('a reported contribution reads 2.8 months, labeled reported', () => {
    const m = model([
      { type: 'loadDemo' },
      {
        type: 'proposePlan',
        actions: [
          {
            id: 'c_reserve',
            kind: 'contribution',
            title: 'Set aside $2,000/mo to emergency cash until $30,000',
            why: 'Fills the reserve first.',
            amountCents: 200_000,
            targetBucket: 'reserve',
            targetCents: 3_000_000,
            optional: false,
            dependsOn: [],
            decision: 'proposed',
            history: [],
          },
        ],
      },
      { type: 'decide', id: 'c_reserve', decision: 'accepted' },
      {
        type: 'reportContribution',
        id: 'c_reserve',
        amountCents: 200_000,
        operationId: letterId('report'),
        expectedBalanceCents: 1_200_000,
      },
    ]);
    expect(m.safety).toMatchObject({ status: 'ready', runway: '2.8', reported: true });
  });

  it('nothing entered: every layer names what it needs, never $0', () => {
    const m = model([]);
    expect(m.today).toEqual({ status: 'blocked', needs: 'Needs: take-home income, necessities' });
    expect(m.safety.status).toBe('blocked');
    expect(JSON.stringify(m)).not.toContain('$0');
    expect(opener(m)).toBe('What would you like your money to help you accomplish?');
  });

  it('the finances-first opener reads Today and Safety and names what is missing', () => {
    const text = opener(model([quick(typed)]));
    expect(text).toContain('$6,200');
    expect(text).toContain('2.4 months');
    expect(text).toContain('Still missing: desired lifestyle');
    expect(text).toMatch(/help you accomplish\?$/);
  });
});

describe('Quick numbers parsing', () => {
  it('parses dollars to cents and rejects anything else', () => {
    expect(parseDollars('$8,500')).toBe(850_000);
    expect(parseDollars('12000.5')).toBe(1_200_050);
    for (const bad of ['', 'abc', '-5', '1.234', '1e5']) expect(parseDollars(bad)).toBeNull();
  });

  it('blanks stay missing; a bad field refuses the save', () => {
    expect(quickEntries({ takeHomeIncome: '8500', essentialSpending: '  ' })).toEqual({
      ok: true,
      entries: [{ field: 'takeHomeIncome', value: 850_000, period: 'monthly' }],
    });
    expect(quickEntries({ emergencySavings: '12000' })).toEqual({
      ok: true,
      entries: [{ field: 'emergencySavings', value: 1_200_000 }],
    });
    const bad = quickEntries({ takeHomeIncome: 'lots', essentialSpending: '0' });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(Object.keys(bad.errors).sort()).toEqual(['essentialSpending', 'takeHomeIncome']);
  });
});

describe('advisor bridge (/api/advisor turns)', () => {
  const now = new Date('2026-11-01T12:00:00Z');
  let n = 0;
  const id = (p: string) =>
    `${p}_${String.fromCharCode(97 + (n++ % 26))}${'x'.repeat(Math.floor(n / 26))}`;

  /** Plays the scripted discovery through the reducer, pressing "Looks right" after each turn. */
  function playDiscovery() {
    let app: AppState = emptyAppState();
    for (const [i, step] of GOLDEN_SCRIPT.slice(0, 4).entries()) {
      const turn = scriptedTurn(step.message, `turn_${'abcd'[i]}`)!;
      const p = proposalsFrom(turn, step.message, now, app.goals, id);
      expect(p.rejected).toBe(0);
      app = run.from(app, [
        { type: 'proposeFacts', facts: p.facts },
        ...p.goals.map((goal): AppAction => ({ type: 'upsertGoal', goal })),
        { type: 'addTurn', role: 'advisor', text: turn.reply, mode: turn.mode },
      ]);
      expect(app.ledger.some((f) => f.status === 'provisional' && f.proposedBy !== 'ai')).toBe(
        false,
      );
      app = run.from(app, [
        {
          type: 'confirmFacts',
          ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
        },
        {
          type: 'confirmGoals',
          ids: [...app.goals.filter((g) => g.status === 'provisional'), ...app.goalRevisions].map(
            (g) => g.id,
          ),
        },
      ]);
    }
    return app;
  }

  it('the scripted discovery gives the same Today, Safety, Freedom and verdict as the demo', () => {
    const app = playDiscovery();
    const scripted = pictureModel(derive(app), app.goals);
    const demo = model([{ type: 'loadDemo' }]);
    expect(scripted.today).toEqual(demo.today);
    expect(scripted.safety).toEqual(demo.safety);
    expect(scripted.freedom).toEqual(demo.freedom);
    expect(scripted.goals[0].verdict).toBe(demo.goals[0].verdict);
    expect(app.turns.every((t) => t.mode === 'scripted')).toBe(true);
  });

  it('keeps only proposals quoted from the message, all provisional with local ids', () => {
    const turn = scriptedTurn(GOLDEN_SCRIPT[1].message, 'turn_a')!;
    const out = proposalsFrom(
      { facts: [...turn.facts, { ...turn.facts[0], evidence: 'not said' }], goals: [] },
      GOLDEN_SCRIPT[1].message,
      now,
      [],
      id,
    );
    expect(out.rejected).toBe(1);
    expect(out.facts.every((f) => /^fact_[a-z]+$/.test(f.id) && f.proposedBy === 'ai')).toBe(true);
    expect(out.facts[0].source).toEqual({ kind: 'conversation', ref: 'turn_a' });
  });

  it('new goal details merge into the existing goal and go back to review', () => {
    const first = mergeGoal(
      undefined,
      [
        {
          id: 'goal:home',
          kind: 'home',
          name: 'Home',
          savedCents: 1_500_000,
          targetInMonths: 36,
          evidence: 'saved',
          turnId: 't',
        },
      ],
      now,
      1,
    );
    const confirmed = { ...first, status: 'confirmed' as const, confirmedAt: now.toISOString() };
    const merged = mergeGoal(
      confirmed,
      [
        {
          id: 'goal:home',
          kind: 'home',
          name: 'Home',
          targetCents: 6_000_000,
          ownerHousingCents: 310_000,
          evidence: 'target',
          turnId: 't',
        },
      ],
      now,
      1,
    );
    expect(merged).toMatchObject({
      status: 'provisional',
      savedCents: 1_500_000,
      targetCents: 6_000_000,
      targetMonth: '2029-10',
      home: { currentHousingCents: null, ownerHousingCents: 310_000 },
    });
    expect(merged.confirmedAt).toBeUndefined();
  });

  it('mode labels never call scripted or local replies AI', () => {
    expect(MODE_LABELS.scripted).not.toMatch(/AI|Gemini/);
    expect(MODE_LABELS.local).not.toMatch(/AI|Gemini/);
  });
});
