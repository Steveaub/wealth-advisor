import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { postPurchase, simulateGoals, type GoalBucket } from '@/lib/finance/goals';
import { engineSnapshot } from '@/lib/finance/snapshot';
import {
  JORDAN_C_SENSITIVITY,
  JORDAN_EXPECTED,
  JORDAN_PLAN_START,
  JORDAN_SCENARIOS,
  jordanHomeGoal,
  jordanLedger,
} from '@/lib/golden/jordan';
import type { FinancialFact } from '@/lib/profile/facts';
import { toPlanningInputs } from '@/lib/profile/planning';
import { resolveFacts } from '@/lib/profile/resolve';
import type { Scenario } from '@/lib/scenarios/contracts';
import { homeScenarios } from '@/lib/scenarios/home';
import { runHomeScenario } from '@/lib/scenarios/run';

const HOME = 'golden:jordan:home';
const plan = (ledger: FinancialFact[] = jordanLedger(), assumptions = DEFAULT_ASSUMPTIONS) =>
  toPlanningInputs(resolveFacts(ledger), [jordanHomeGoal()], assumptions, {
    planStart: JORDAN_PLAN_START,
  });
const one = (x: number) => x.toFixed(1);
const run = (s: Scenario) => {
  const out = runHomeScenario(plan(), s, HOME);
  if (out.status !== 'ready') throw new Error(`scenario ${s.id} ${out.status}`);
  return out.result;
};
const byId = Object.fromEntries(homeScenarios(plan(), HOME).map((s) => [s.id, s]));

describe('golden scenarios A–D (spec §2.3)', () => {
  for (const id of ['A', 'B', 'C', 'D'] as const)
    it(`scenario ${id} reproduces every expected figure`, () => {
      const e = JORDAN_SCENARIOS[id];
      const r = run(byId[id]);
      const goals = r.result.goals!;
      expect(goals.reachedMonth.reserve ?? null).toBe(e.reserveMonth);
      expect(goals.reachedMonth[HOME]).toBe(e.homeMonth);
      expect(goals.months.at(-1)!.allocatedCents[HOME]).toBe(e.finalHomeCents);
      expect(r.contributions.contributedCents).toBe(e.contributedCents);
      expect(r.contributions.allocatedCents.reserve ?? 0).toBe(e.toReserveCents);
      expect(r.contributions.allocatedCents[HOME]).toBe(e.toHomeCents);
      expect(r.contributions.unallocatedCents).toBe(e.unallocatedCents);
      expect(one(r.postPurchase!.runwayMonths)).toBe(e.runwayAfter);
      expect(r.postPurchase!.topUpCents).toBe(e.topUpCents);
      expect(r.postPurchase!.roomCents).toBe(e.roomAfterCents);
      expect(r.postPurchase!.topUpMonths).toEqual(e.topUpMonths);
      expect(r.limitations).toContain('not_an_affordability_check');
      expect(r.basis).toBe('simulated');
    });

  it('C cuts travel for months 1–35 and states the tradeoffs', () => {
    const r = run(byId.C);
    expect(r.spendingChangeWindows).toEqual([
      { field: 'discretionaryTravelSpending', ...JORDAN_SCENARIOS.C.travelCut },
    ]);
    expect(r.tradeoffs).toEqual(['lifestyle_cut', 'set_aside_exceeds_post_purchase_room']);
    expect(run(byId.A).tradeoffs).toEqual(['goal_delayed', 'set_aside_exceeds_post_purchase_room']);
    expect(run(byId.B).tradeoffs).toContain('thin_safety_at_purchase');
    expect(run(byId.D).tradeoffs).toContain('smaller_goal');
    expect(run(byId.A).goalImpacts[0]).toMatchObject({ reachedMonth: 42, onTarget: false });
  });

  it('C sensitivity: restoring travel earlier', () => {
    const c = byId.C;
    const through = { 36: 'topup_complete', 33: 'purchase', 10: 9 } as const;
    for (const row of JORDAN_C_SENSITIVITY) {
      const scenario: Scenario =
        row.restoredFromMonth === 1
          ? byId.A
          : {
              ...c,
              levers: {
                ...c.levers,
                spendingChanges: [
                  {
                    ...c.levers.spendingChanges[0],
                    throughMonth: through[row.restoredFromMonth as 36 | 33 | 10],
                  },
                ],
              },
            };
      const r = run(scenario);
      expect(r.goalImpacts[0].reachedMonth).toBe(row.homeMonth);
      expect(r.postPurchase!.topUpMonths!.through).toBe(row.topUpDoneMonth);
    }
  });

  it('refuses a set-aside beyond room and blocks without a set-aside', () => {
    expect(
      runHomeScenario(
        plan(),
        { ...byId.A, levers: { ...byId.A.levers, monthlySetAsideCents: 240_000 } },
        HOME,
      ),
    ).toEqual({ status: 'invalid', month: 1, limitCents: 230_000 });
    const noSetAside = jordanLedger().filter((f) => f.field !== 'savingsContribution');
    expect(runHomeScenario(plan(noSetAside), byId.A, HOME)).toEqual({
      status: 'blocked',
      missing: ['savingsContribution'],
    });
  });

  it('the snapshot timeline follows the current path', () => {
    const goals = engineSnapshot(plan()).goals!;
    expect(goals.reachedMonth).toEqual({ reserve: 12, [HOME]: 42 });
    expect(goals.onTarget[HOME]).toBe(false);
  });
});

describe('simulateGoals conservation (property)', () => {
  // Deterministic pseudo-random cases so failures are reproducible.
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n) + 0;

  it('contributed = allocated + unallocated, per month and in total', () => {
    for (let c = 0; c < 300; c++) {
      const buckets: GoalBucket[] = Array.from({ length: 1 + rand(3) }, (_, i) => ({
        id: `b${i}`,
        kind: i === 0 ? 'reserve' : 'goal',
        startCents: rand(500_000),
        targetCents: rand(2_000_000),
      }));
      const monthly = 1 + rand(300_000);
      const r = simulateGoals({
        monthlyCents: (m) => monthly + (m % 3) * 7,
        buckets,
        horizonMonths: 600,
      });
      for (const m of r.months) {
        const allocated = Object.values(m.allocatedCents).reduce((s, v) => s + v, 0);
        expect(allocated + m.unallocatedCents).toBe(m.contributedCents);
      }
      const total = Object.values(r.totals.allocatedCents).reduce((s, v) => s + v, 0);
      expect(total + r.totals.unallocatedCents).toBe(r.totals.contributedCents);
      for (const b of buckets) {
        const end = r.months.at(-1)?.balances[b.id] ?? b.startCents;
        expect(end).toBe(b.startCents + r.totals.allocatedCents[b.id]);
        expect(end).toBeLessThanOrEqual(Math.max(b.startCents, b.targetCents));
      }
    }
  });
});

describe('postPurchase (spec §8 step 3b)', () => {
  const home = { currentHousingCents: 220_000, ownerHousingCents: 310_000 };
  const check = (ledger: FinancialFact[], fraction: number) => {
    const a = { ...DEFAULT_ASSUMPTIONS, retainedDiningFraction: fraction };
    const p = plan(ledger, a);
    return postPurchase(p.emergency, home, 3_000_000, p.cashflow, a);
  };

  for (const e of JORDAN_EXPECTED.postPurchaseDining)
    it(`retained dining ${e.fraction * 100}%`, () => {
      const r = check(jordanLedger(), e.fraction);
      expect(r.status).toBe('ready');
      if (r.status !== 'ready') return;
      expect(r.input.emergency.monthlyEmergencyBudgetCents).toBe(e.budgetCents);
      expect(r.input.emergency.reserveTargetCents).toBe(e.targetCents);
      expect(r.input.topUpCents).toBe(e.topUpCents);
      expect(one(r.input.emergency.emergencyRunwayMonths)).toBe(e.runway);
      expect(r.input.assumptionsVersion).toBe(DEFAULT_ASSUMPTIONS.version);
    });

  it('keeps a separate debt payment and blocks on unknown treatment', () => {
    const separate = jordanLedger().map((f) =>
      f.field === 'debtPaymentTreatment'
        ? { ...f, value: 'separate' }
        : f.field === 'debtPayment'
          ? { ...f, value: 45_000 }
          : f,
    );
    const r = check(separate, 0.5);
    expect(r.status === 'ready' && r.input.emergency.monthlyEmergencyBudgetCents).toBe(
      JORDAN_EXPECTED.separateDebtPaymentBudgetCents,
    );
    const unknown = jordanLedger().filter((f) => f.field !== 'debtPaymentTreatment');
    expect(check(unknown, 0.5)).toMatchObject({
      status: 'blocked',
      missing: ['debtPaymentTreatment'],
    });
  });

  it('rejects current housing larger than necessities', () => {
    const p = plan();
    expect(
      postPurchase(
        p.emergency,
        { currentHousingCents: 500_000, ownerHousingCents: 300_000 },
        3_000_000,
        p.cashflow,
        DEFAULT_ASSUMPTIONS,
      ).status,
    ).toBe('invalid');
  });
});
