import { calculateCashflow } from '@/lib/finance/cashflow';
import { FORMULA_VERSION } from '@/lib/finance/contracts';
import { calculateEmergency } from '@/lib/finance/emergency';
import { postPurchase, simulateGoals, type GoalBucket } from '@/lib/finance/goals';
import { engineSnapshot } from '@/lib/finance/snapshot';
import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import type { Basis } from '@/lib/profile/resolve';
import type { Scenario, ScenarioOutcome, ScenarioResult, TradeoffCode } from './contracts';

type Window = ScenarioResult['spendingChangeWindows'][number];

const sumActive = (m: number, windows: readonly Window[]) =>
  windows
    .filter((w) => m >= w.fromMonth && m <= w.throughMonth)
    .reduce((s, w) => s + w.deltaCents, 0);
const label = (m: number | null | undefined) =>
  m === null || m === undefined ? 'not reached' : m === 0 ? 'already funded' : `month ${m}`;

/**
 * Runs one savings scenario for the reserve and one home goal (spec §2.3):
 * - Before purchase the set-aside is the lever (or the confirmed set-aside) plus any active
 *   spending cut, which is redirected to savings; it must fit within every month's room.
 * - Buckets fill in the lever's order; money left after every bucket is full is unallocated and
 *   touches no bucket, runway or top-up.
 * - The purchase happens at the end of the month the home cash is ready. After it, the whole
 *   post-purchase room goes to the reserve until the post-purchase target; a cut lasting
 *   'topup_complete' stays active until then.
 * Tier 1 supports discretionary travel changes only; other spending would also change Safety.
 */
export function runHomeScenario(
  inputs: PlanningInputs,
  scenario: Scenario,
  goalId: string,
): ScenarioOutcome {
  const { levers } = scenario;
  if (levers.spendingChanges.some((c) => c.field !== 'discretionaryTravelSpending'))
    throw new Error('Tier 1 scenarios change discretionary travel only');
  const setAside = levers.monthlySetAsideCents ?? inputs.setAsideCents;
  const today = calculateCashflow(inputs.cashflow, setAside);
  const goal = inputs.goals.find((g) => g.status === 'ready' && g.input.goalId === goalId);
  const missing: FactField[] = [];
  if (setAside === null) missing.push('savingsContribution');
  if (inputs.emergency.status === 'blocked') missing.push(...inputs.emergency.missing);
  if (today.status !== 'complete') missing.push('discretionaryTravelSpending');
  if (
    missing.length ||
    setAside === null ||
    today.roomCents === null ||
    inputs.emergency.status !== 'ready' ||
    goal?.status !== 'ready' ||
    !goal.input.home
  )
    return { status: 'blocked', missing: [...new Set(missing)] };

  const g = goal.input;
  const home = g.home!;
  const horizon = inputs.assumptions.simulationHorizonMonths;
  const targetCents = levers.goalTargetOverrides[goalId] ?? g.targetCents;
  const reserve0 = inputs.emergency.input.emergencySavingsCents;
  const reserveTarget = calculateEmergency(inputs.emergency.input).reserveTargetCents;
  const room0 = today.roomCents;
  const deadline = g.deadlineMonth ? { deadlineMonth: g.deadlineMonth } : {};
  const buckets: GoalBucket[] = levers.order.map((id) =>
    id === 'reserve'
      ? { id, kind: 'reserve', startCents: reserve0, targetCents: reserveTarget }
      : { id, kind: 'goal', startCents: g.savedCents, targetCents, ...deadline },
  );
  if (!buckets.some((b) => b.id === goalId)) return { status: 'blocked', missing: [] };

  // Windows ending at 'purchase' or 'topup_complete' stay open until those months are known.
  const resolve = (purchase: number, topUpEnd: number): Window[] =>
    levers.spendingChanges.map((c) => ({
      field: c.field,
      deltaCents: c.deltaCents,
      fromMonth: c.fromMonth,
      throughMonth:
        c.throughMonth === 'purchase'
          ? purchase
          : c.throughMonth === 'topup_complete'
            ? topUpEnd
            : c.throughMonth,
    }));
  const open = resolve(Infinity, Infinity);
  const preSetAside = (m: number) => setAside - Math.min(0, sumActive(m, open));
  const simulated = simulateGoals({ monthlyCents: preSetAside, buckets, horizonMonths: horizon });
  const purchase = simulated.reachedMonth[goalId];
  // Month 0 means the home cash is already there; only null (not within the horizon) blocks.
  if (purchase === null || purchase === undefined) return { status: 'blocked', missing: [] };
  // Purchase in month 0 has no pre-purchase period: no rows, no contributions. Reserve funding
  // happens after purchase, under the post-purchase budget and target.
  const pre =
    purchase === 0
      ? simulateGoals({ monthlyCents: preSetAside, buckets, horizonMonths: 0 })
      : simulated;
  for (let m = 1; m <= purchase; m++) {
    const room = room0 - sumActive(m, open);
    if (preSetAside(m) > room) return { status: 'invalid', month: m, limitCents: room };
  }

  const hasReserve = buckets.some((b) => b.id === 'reserve');
  const reserveAtPurchase =
    hasReserve && purchase > 0 ? pre.months[purchase - 1].balances.reserve : reserve0;
  const after = postPurchase(
    inputs.emergency,
    home,
    reserveAtPurchase,
    inputs.cashflow,
    inputs.assumptions,
  );
  if (after.status === 'invalid') return { status: 'unavailable', reason: 'post_purchase_budget' };
  if (after.status !== 'ready') return { status: 'blocked', missing: after.missing };
  const postRoom0 = after.input.roomCents!;
  const postRoom = (m: number, windows: readonly Window[]) => postRoom0 - sumActive(m, windows);
  const afterPurchase = resolve(purchase, Infinity);
  if (postRoom(purchase + 1, afterPurchase) < 0)
    return { status: 'invalid', month: purchase + 1, limitCents: 0 };
  const topUp = simulateGoals({
    monthlyCents: (k) => Math.max(0, postRoom(purchase + k, afterPurchase)),
    buckets: [
      {
        id: 'reserve',
        kind: 'reserve',
        startCents: reserveAtPurchase,
        targetCents: after.input.emergency.reserveTargetCents,
      },
    ],
    horizonMonths: horizon,
  });
  const topUpDone = topUp.reachedMonth.reserve;
  const topUpMonths = topUpDone ? { from: purchase + 1, through: purchase + topUpDone } : null;
  // A window that ends before it starts (for example "through the top-up" when no top-up is
  // needed and the purchase is month 0) changes nothing and is dropped.
  const windows = resolve(purchase, topUpMonths?.through ?? purchase).filter(
    (w) => w.throughMonth >= w.fromMonth,
  );

  const baseline = simulateGoals({
    monthlyCents: () => inputs.setAsideCents ?? 0,
    buckets: [
      { id: 'reserve', kind: 'reserve', startCents: reserve0, targetCents: reserveTarget },
      { id: goalId, kind: 'goal', startCents: g.savedCents, targetCents: g.targetCents },
    ],
    horizonMonths: horizon,
  });
  const baseHome = baseline.reachedMonth[goalId];
  const onTarget = g.deadlineMonth ? purchase <= g.deadlineMonth : null;
  const tradeoffs: TradeoffCode[] = [];
  if (onTarget === false) tradeoffs.push('goal_delayed');
  if (reserveAtPurchase < reserveTarget) tradeoffs.push('thin_safety_at_purchase');
  if (levers.spendingChanges.some((c) => c.deltaCents < 0)) tradeoffs.push('lifestyle_cut');
  if (targetCents < g.targetCents) tradeoffs.push('smaller_goal');
  if (preSetAside(purchase) > postRoom(purchase + 1, windows))
    tradeoffs.push('set_aside_exceeds_post_purchase_room');

  const snapshot = engineSnapshot(inputs);
  const t = snapshot.traces;
  // A complete set of inputs is not a confirmed one: any provisional or estimated input in use
  // (or an unconfirmed set-aside) makes the scenario's inputs preliminary.
  const inputsBasis: Basis =
    snapshot.goalsBasis === 'confirmed' &&
    (levers.monthlySetAsideCents !== undefined || inputs.setAsideBasis === 'confirmed') &&
    goal.basis === 'confirmed'
      ? 'confirmed'
      : 'preliminary';
  return {
    status: 'ready',
    result: {
      scenarioId: scenario.id,
      baseline: snapshot,
      result: { ...snapshot, goals: pre },
      changes: [
        { label: 'Home cash ready', from: label(baseHome), to: label(purchase) },
        {
          label: 'Emergency cash at target',
          from: label(baseline.reachedMonth.reserve),
          to: label(hasReserve ? pre.reachedMonth.reserve : null),
        },
      ],
      goalImpacts: [
        {
          goalId,
          reachedMonth: purchase,
          deltaMonths: baseHome === null || baseHome === undefined ? null : purchase - baseHome,
          onTarget,
        },
      ],
      contributions: {
        contributedCents: pre.totals.contributedCents,
        allocatedCents: pre.totals.allocatedCents,
        unallocatedCents: pre.totals.unallocatedCents,
      },
      postPurchase: {
        runwayMonths: after.input.emergency.emergencyRunwayMonths,
        topUpCents: after.input.topUpCents,
        reserveTargetCents: after.input.emergency.reserveTargetCents,
        roomCents: postRoom(purchase + 1, windows),
        topUpMonths,
      },
      spendingChangeWindows: windows,
      tradeoffs,
      assumptionsUsed: [
        ...after.assumptionsUsed,
        'Income and spending stay constant except the stated changes; no returns, interest, taxes or inflation.',
        'Spending cuts are added to the monthly set-aside while they last.',
        'After purchase, all monthly room goes to emergency cash until the new target.',
      ],
      limitations: ['not_an_affordability_check'],
      basis: 'simulated',
      inputsBasis,
      trace: {
        formulaVersion: FORMULA_VERSION,
        assumptionsVersion: inputs.assumptions.version,
        factIds: [...new Set([...t['today.room'].factIds, ...t['safety.runway'].factIds])].sort(),
        goalIds: [goalId],
        assumptionsUsed: after.assumptionsUsed,
        basis: 'simulated',
        missing: [],
        provenance: t['safety.runway'].provenance,
        method:
          'Month-by-month allocation of the set-aside to buckets in order, then a post-purchase top-up',
      },
    },
  };
}
