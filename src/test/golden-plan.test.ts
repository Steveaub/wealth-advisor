import { describe, expect, it } from 'vitest';
import { assertAcyclic, buildPlan, recommend } from '@/lib/advice/contracts';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { engineSnapshot } from '@/lib/finance/snapshot';
import { JORDAN_PLAN_START, jordanHomeGoal, jordanLedger } from '@/lib/golden/jordan';
import type { FinancialFact } from '@/lib/profile/facts';
import { toPlanningInputs } from '@/lib/profile/planning';
import { resolveFacts } from '@/lib/profile/resolve';
import { homeScenarios } from '@/lib/scenarios/home';
import { runHomeScenario } from '@/lib/scenarios/run';

const HOME = 'golden:jordan:home';
const plan = (ledger: FinancialFact[] = jordanLedger()) =>
  toPlanningInputs(resolveFacts(ledger), [jordanHomeGoal()], DEFAULT_ASSUMPTIONS, {
    planStart: JORDAN_PLAN_START,
  });
const findings = (ledger?: FinancialFact[]) => {
  const inputs = plan(ledger);
  return recommend(inputs, engineSnapshot(inputs));
};

describe('recommend (spec §4.4, §8 step 4)', () => {
  it('Jordan yields info_gap, goal_off_target, reserve_gap, unassigned_room in that order', () => {
    const f = findings();
    expect(f.map((x) => x.rule)).toEqual([
      'info_gap',
      'goal_off_target',
      'reserve_gap',
      'unassigned_room',
    ]);
    expect(f[0]).toMatchObject({ gaps: ['debtInterestRate'], severity: 'soon' });
    expect(f[1].figures).toEqual({ targetMonth: 36, reachedMonth: 42, monthsLate: 6 });
    expect(f[1].options.map((s) => s.id)).toEqual(['B', 'C', 'D']);
    expect(f[2].figures).toMatchObject({
      shortfallCents: 1_800_000,
      reserveTargetCents: 3_000_000,
    });
    expect(f[3].figures).toEqual({ unassignedRoomCents: 80_000 });
    expect(f.every((x) => x.rulesVersion && x.trace.assumptionsVersion)).toBe(true);
  });

  it('is identical across 100 shuffled ledgers', () => {
    const base = JSON.stringify(findings());
    let seed = 11;
    for (let i = 0; i < 100; i++) {
      const l = [...jordanLedger()];
      for (let j = l.length - 1; j > 0; j--) {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        const k = seed % (j + 1);
        [l[j], l[k]] = [l[k], l[j]];
      }
      expect(JSON.stringify(findings(l))).toBe(base);
    }
  });

  it('names a deficit first and never says "should"', () => {
    const tight = jordanLedger().map((f) =>
      f.field === 'takeHomeIncome' ? { ...f, value: 600_000 } : f,
    );
    const f = findings(tight);
    expect(f[0]).toMatchObject({ rule: 'deficit', severity: 'act_now' });
    expect(f[0].figures.shortfallPerMonthCents).toBe(20_000);
    expect(JSON.stringify(f)).not.toMatch(/\bshould\b/i);
  });

  it('missing inputs become an information gap, not zero', () => {
    const f = findings(jordanLedger().filter((x) => x.field !== 'desiredLifestyleSpending'));
    expect(f.find((x) => x.id === 'info_gap:results')?.gaps).toEqual(['desiredLifestyleSpending']);
  });
});

describe('buildPlan for scenario C (spec §2.4 S7)', () => {
  const inputs = plan();
  const c = homeScenarios(inputs, HOME).find((s) => s.id === 'C')!;
  const out = runHomeScenario(inputs, c, HOME);
  if (out.status !== 'ready') throw new Error('C not ready');
  const actions = buildPlan(c, out.result, recommend(inputs, engineSnapshot(inputs)));

  it('has the six actions with kinds, months, amounts, targets and dependencies', () => {
    expect(
      actions.map((a) => ({
        id: a.id,
        kind: a.kind,
        amount: a.amountCents,
        from: a.fromMonth,
        through: a.throughMonth,
        target: a.targetCents,
        dependsOn: a.dependsOn,
        optional: a.optional,
        decision: a.decision,
      })),
    ).toEqual([
      {
        id: 'C:cut:discretionaryTravelSpending',
        kind: 'spending_change',
        amount: 50_000,
        from: 1,
        through: 35,
        target: undefined,
        dependsOn: [],
        optional: false,
        decision: 'proposed',
      },
      {
        id: 'C:reserve',
        kind: 'contribution',
        amount: 200_000,
        from: 1,
        through: 9,
        target: 3_000_000,
        dependsOn: [{ actionId: 'C:cut:discretionaryTravelSpending', condition: 'accepted' }],
        optional: false,
        decision: 'proposed',
      },
      {
        id: `C:goal:${HOME}`,
        kind: 'contribution',
        amount: 200_000,
        from: 10,
        through: 32,
        target: 6_000_000,
        dependsOn: [{ actionId: 'C:reserve', condition: 'target_reached' }],
        optional: false,
        decision: 'proposed',
      },
      {
        id: 'C:info:debtInterestRate',
        kind: 'information',
        amount: undefined,
        from: undefined,
        through: undefined,
        target: undefined,
        dependsOn: [],
        optional: false,
        decision: 'proposed',
      },
      {
        id: 'C:topup',
        kind: 'contribution',
        amount: 190_000,
        from: 33,
        through: 35,
        target: 3_540_000,
        dependsOn: [{ actionId: `C:goal:${HOME}`, condition: 'target_reached' }],
        optional: false,
        decision: 'proposed',
      },
      {
        id: 'C:assign-unallocated',
        kind: 'one_time',
        amount: undefined,
        from: 33,
        through: undefined,
        target: undefined,
        dependsOn: [{ actionId: `C:goal:${HOME}`, condition: 'target_reached' }],
        optional: true,
        decision: 'proposed',
      },
    ]);
  });

  it('explains the partial final month and the optional remainder', () => {
    expect(actions[2].why).toMatch(
      /Month 32 needs \$1,000; the other \$1,000 stays set aside, not assigned/,
    );
    expect(actions[5].title).toMatch(/\$1,000 left in month 32/);
    expect(actions[5].why).toMatch(/\$4,400/);
    expect(actions[3].title).toBe('Tell us the interest rate on your $18,000 debt');
  });

  it('rejects dependency cycles', () => {
    const loop = actions.slice(0, 2).map((a, i) => ({
      ...a,
      dependsOn: [{ actionId: actions[1 - i].id, condition: 'accepted' as const }],
    }));
    expect(() => assertAcyclic(loop)).toThrow(/cycle/);
  });
});
