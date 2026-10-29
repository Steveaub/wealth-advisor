import { describe, expect, it } from 'vitest';
import { JORDAN_C_SENSITIVITY, JORDAN_SCENARIOS } from '@/lib/golden/jordan';
import { compareHome } from './compare';
import { emptyAppState } from './contracts';
import { derive } from './derive';
import { createAppReducer } from './reducer';
import { testDeps } from './test-helpers';

const app = createAppReducer(testDeps())(
  { app: emptyAppState(), notices: [], hydrated: true },
  { type: 'loadDemo' },
).app;
const d = derive(app);
const cmp = compareHome(d.inputs, d.engine, app.goals)!;

describe('home comparison model (spec §2.3)', () => {
  it('offers A–D for the confirmed home goal', () => {
    expect(cmp.goalId).toBe('golden:jordan:home');
    expect(cmp.deadlineMonth).toBe(36);
    expect(cmp.rows.map((r) => r.scenario.id)).toEqual(['A', 'B', 'C', 'D']);
  });

  it.each(Object.entries(JORDAN_SCENARIOS))('scenario %s matches the golden table', (id, g) => {
    const s = cmp.rows.find((r) => r.scenario.id === id)!.summary!;
    expect(s).toBeDefined();
    expect(s.monthlyCents).toBe(g.monthlyCents);
    expect(s.reserveMonth).toBe(g.reserveMonth);
    expect(s.homeMonth).toBe(g.homeMonth);
    expect(s.finalHomeCents).toBe(g.finalHomeCents);
    expect(s.unallocatedCents).toBe(g.unallocatedCents);
    expect(s.contributedCents).toBe(g.contributedCents);
    expect(s.toReserveCents).toBe(g.toReserveCents);
    expect(s.toHomeCents).toBe(g.toHomeCents);
    expect(s.reserveAtPurchaseCents).toBe(g.reserveAtPurchaseCents);
    expect(s.post.runwayMonths.toFixed(1)).toBe(g.runwayAfter);
    expect(s.post.topUpCents).toBe(g.topUpCents);
    expect(s.post.roomCents).toBe(g.roomAfterCents);
    expect(s.post.topUpMonths).toEqual(g.topUpMonths);
    expect(s.monthsVsTarget).toBe(g.homeMonth - 36);
  });

  it("reproduces C's travel-cut sensitivity table", () => {
    expect(
      cmp.sensitivity.map(({ restoredFromMonth, homeMonth, topUpDoneMonth }) => ({
        restoredFromMonth,
        homeMonth,
        topUpDoneMonth,
      })),
    ).toEqual(JORDAN_C_SENSITIVITY);
    expect(cmp.sensitivity.map((r) => r.topUpMonthCount)).toEqual([3, 4, 4, 4]);
  });

  it('is null without a confirmed, complete home goal', () => {
    const noGoal = { ...app, goals: [] };
    const dn = derive(noGoal);
    expect(compareHome(dn.inputs, dn.engine, noGoal.goals)).toBeNull();
  });
});
