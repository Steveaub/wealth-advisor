import type { Action } from '@/lib/actions/contracts';
import type { PlanState } from '@/lib/actions/reports';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { calculateCashflow } from '@/lib/finance/cashflow';
import { FORMULA_VERSION } from '@/lib/finance/contracts';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import { resolveFacts } from '@/lib/profile/resolve';
import { currentAcceptance, type StoreDeps } from './reducer';

/**
 * Test-only helpers. The engine stubs return 'blocked' until the engine track lands B2/B3, so the
 * lifecycle tests use a minimal snapshot that carries only what actionView reads: the reserve
 * balance (from the resolved ledger, against Jordan's $30,000 target) and each goal's current
 * balance as a simulation start. It is not an engine and is never used by the app.
 */
const RESERVE_TARGET = 3_000_000;

export function minimalSnapshot(s: Pick<PlanState, 'ledger' | 'goals'>): EngineSnapshot {
  const savings = resolveFacts(s.ledger).fields.emergencySavings;
  const cash = typeof savings?.value === 'number' ? savings.value : null;
  const goals = s.goals.filter((g) => g.status === 'confirmed' && g.savedCents !== null);
  const balances = Object.fromEntries(goals.map((g) => [g.id, g.savedCents!]));
  const zero = Object.fromEntries(goals.map((g) => [g.id, 0]));
  return {
    assumptionsVersion: DEFAULT_ASSUMPTIONS.version,
    today: calculateCashflow(
      {
        incomeCents: null,
        necessitiesCents: null,
        committedCents: null,
        separateDebtPaymentsCents: null,
        diningCents: null,
        travelCents: null,
      },
      null,
    ),
    safety:
      cash === null
        ? { status: 'blocked', missing: ['emergencySavings'], conflicts: [] }
        : {
            status: 'ready',
            basis: 'confirmed',
            fieldsUsed: ['emergencySavings'],
            assumptionsUsed: [],
            input: {
              formulaVersion: FORMULA_VERSION,
              monthlyEmergencyBudgetCents: 500_000,
              emergencyRunwayMonths: cash / 500_000,
              reserveTargetCents: RESERVE_TARGET,
              shortfallCents: Math.max(0, RESERVE_TARGET - cash),
              excessCents: Math.max(0, cash - RESERVE_TARGET),
              refillMonths: null,
            },
          },
    freedom: { status: 'blocked', missing: [], conflicts: [] },
    todayBasis: 'preliminary',
    goalsBasis: 'confirmed',
    feasibility: { status: 'unknown' },
    balances: { ...balances, ...(cash === null ? {} : { reserve: cash }) },
    goals: goals.length
      ? {
          months: [
            { m: 1, contributedCents: 0, allocatedCents: zero, unallocatedCents: 0, balances },
          ],
          totals: { contributedCents: 0, allocatedCents: zero, unallocatedCents: 0 },
          reachedMonth: {},
          onTarget: {},
          formulaVersion: FORMULA_VERSION,
        }
      : null,
    traces: {},
  };
}

/** Deterministic ids (letters only) and a clock that ticks one second per call. */
export function testDeps(overrides: Partial<StoreDeps> = {}): StoreDeps {
  let n = 0;
  let t = Date.parse('2026-11-01T12:00:00Z');
  const letters = (i: number) => {
    let out = '';
    do {
      out = String.fromCharCode(97 + (i % 26)) + out;
      i = Math.floor(i / 26);
    } while (i > 0);
    return out;
  };
  return {
    now: () => new Date((t += 1000)),
    newId: (prefix) => `${prefix}_${letters(n++)}`,
    snapshot: minimalSnapshot,
    planMonth: 1,
    acceptance: currentAcceptance,
    ...overrides,
  };
}

/**
 * For tests of plan mechanics on hand-built plans (no chosen option, the minimal snapshot):
 * accepting is not checked against an option. The real check is tested on real plans in
 * src/test/stale-plan-affordability.test.ts and the conversation evaluation.
 */
export const handBuiltPlan: Partial<StoreDeps> = { acceptance: () => null };

const HOME = 'golden:jordan:home';
const base = { optional: false, decision: 'proposed' as const, history: [] };

/** Scenario C's six actions as spec §2.4 S7 lists them, all proposed. */
export function scenarioCPlan(): Action[] {
  return [
    {
      ...base,
      id: 'c_travel',
      scenarioId: 'C',
      kind: 'spending_change',
      title: 'Cut travel by $500 (to $200/mo); restore it in month 36',
      why: 'Puts the home goal back on target with a funded reserve.',
      amountCents: 50_000,
      fromMonth: 1,
      throughMonth: 35,
      dependsOn: [],
    },
    {
      ...base,
      id: 'c_reserve',
      scenarioId: 'C',
      kind: 'contribution',
      title: 'Set aside $2,000/mo to emergency cash until $30,000',
      why: 'Fills the 6-month reserve first.',
      amountCents: 200_000,
      fromMonth: 1,
      throughMonth: 9,
      targetBucket: 'reserve',
      targetCents: 3_000_000,
      dependsOn: [{ actionId: 'c_travel', condition: 'accepted' }],
    },
    {
      ...base,
      id: 'c_home',
      scenarioId: 'C',
      kind: 'contribution',
      title: 'Set aside $2,000/mo to the home fund until $60,000',
      why: 'Home cash ready in month 32.',
      amountCents: 200_000,
      fromMonth: 10,
      throughMonth: 32,
      targetBucket: HOME,
      targetCents: 6_000_000,
      dependsOn: [{ actionId: 'c_reserve', condition: 'target_reached' }],
    },
    {
      ...base,
      id: 'c_rate',
      scenarioId: 'C',
      kind: 'information',
      title: "Tell us the car loan's interest rate",
      why: 'It may add a debt tradeoff.',
      dependsOn: [],
    },
    {
      ...base,
      id: 'c_topup',
      scenarioId: 'C',
      kind: 'contribution',
      title: 'After purchase, set aside $1,900/mo to emergency cash until $35,400',
      why: 'Restores six months of safety at the new housing cost.',
      amountCents: 190_000,
      fromMonth: 33,
      throughMonth: 35,
      targetBucket: 'reserve',
      targetCents: 3_540_000,
      dependsOn: [{ actionId: 'c_home', condition: 'target_reached' }],
    },
    {
      ...base,
      id: 'c_assign',
      scenarioId: 'C',
      kind: 'one_time',
      title: 'Optional: assign the $1,000 left in month 32 to the top-up',
      why: 'Would make the top-up $4,400.',
      amountCents: 100_000,
      fromMonth: 33,
      throughMonth: 33,
      optional: true,
      dependsOn: [{ actionId: 'c_home', condition: 'target_reached' }],
    },
  ];
}
