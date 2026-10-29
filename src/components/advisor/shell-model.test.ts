import { describe, expect, it } from 'vitest';
import { JORDAN_INPUTS, QUICK_NUMBERS } from '@/lib/golden/jordan';
import { emptyAppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';
import { MODE_LABELS } from '@/lib/advisor/contracts';
import { proposalsFrom, toIntakeState } from './intake-bridge';
import { opener, pictureModel } from './picture-model';
import { parseDollars, quickEntries } from './quick-numbers';

/** Spec §8 step 6 acceptance, on the pure model behind the shell (no DOM). */

const reducer = createAppReducer(testDeps());
const run = (actions: AppAction[]) =>
  actions.reduce(reducer, { app: emptyAppState(), notices: [], hydrated: true }).app;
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

  it('blank set-aside shows "Needs: monthly set-aside" instead of any timeline', () => {
    const app = run([{ type: 'loadDemo' }]);
    const withoutSetAside = {
      ...app,
      ledger: app.ledger.filter((f) => f.field !== 'savingsContribution'),
    };
    const m = pictureModel(derive(withoutSetAside), withoutSetAside.goals);
    expect(m.today).toMatchObject({ status: 'complete', setAside: null, unassigned: null });
    expect(m.goals[0]).toMatchObject({ verdict: null, needs: 'Needs: monthly set-aside' });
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
      { type: 'reportContribution', id: 'c_reserve', amountCents: 200_000 },
    ]);
    expect(m.safety).toMatchObject({ status: 'ready', runway: '2.8', reported: true });
  });

  it('nothing entered: every layer names what it needs, never $0', () => {
    const m = model([]);
    expect(m.today).toEqual({ status: 'blocked', needs: 'Needs: take-home income, necessities' });
    expect(m.safety.status).toBe('blocked');
    expect(JSON.stringify(m)).not.toContain('$0');
    expect(opener(m)).toBe('What would you like your money to make possible?');
  });

  it('the finances-first opener reads Today and Safety and names what is missing', () => {
    const text = opener(model([quick(typed)]));
    expect(text).toContain('$6,200');
    expect(text).toContain('2.4 months');
    expect(text).toContain('Still missing: desired lifestyle');
    expect(text).toMatch(/make possible\?$/);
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

describe('intake bridge', () => {
  it('sends active facts in the route shape, lifestyle as monthly cents', () => {
    const app = run([{ type: 'loadDemo' }]);
    const state = toIntakeState(app.ledger, app.goals);
    expect(state.facts.find((f) => f.field === 'monthlyRetirementSpendingCents')?.value).toBe(
      833_333,
    );
    expect(state.facts.every((f) => f.status === 'confirmed')).toBe(true);
    expect(state.goals).toHaveLength(1);
  });

  it('keeps only proposals quoted from the message, all provisional with local ids', () => {
    let n = 0;
    const out = proposalsFrom(
      {
        facts: [
          {
            id: 'x1',
            field: 'monthlyIncomeCents',
            value: 850_000,
            evidence: 'take home $8,500',
            turnId: 'turn_a',
            status: 'proposed',
            estimated: false,
            source: 'user_report',
          },
          {
            id: 'x2',
            field: 'emergencySavingsCents',
            value: 1_200_000,
            evidence: 'not in the message',
            turnId: 'turn_a',
            status: 'proposed',
            estimated: false,
            source: 'user_report',
          },
        ],
        goals: [
          {
            id: 'g1',
            kind: 'home',
            name: 'Home',
            targetCents: null,
            evidence: 'buy a home',
            turnId: 'turn_a',
            status: 'proposed',
            estimated: false,
            source: 'user_report',
          },
        ],
      },
      'We take home $8,500 and want to buy a home.',
      new Date('2026-11-01T12:00:00Z'),
      [],
      (p) => `${p}_${'abc'[n++]}`,
    );
    expect(out.rejected).toBe(1);
    expect(out.facts).toHaveLength(1);
    expect(out.facts[0]).toMatchObject({ id: 'fact_a', field: 'takeHomeIncome', proposedBy: 'ai' });
    expect(out.goals[0]).toMatchObject({
      id: 'goal_b',
      status: 'provisional',
      targetCents: null,
      savedCents: null,
      home: { currentHousingCents: null, ownerHousingCents: null },
    });
  });

  it('mode labels never call scripted or local replies AI', () => {
    expect(MODE_LABELS.scripted).not.toMatch(/AI|Gemini/);
    expect(MODE_LABELS.local).not.toMatch(/AI|Gemini/);
  });
});
