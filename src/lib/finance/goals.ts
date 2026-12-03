import type { z } from 'zod';
import type { Prepared } from '@/lib/profile/resolve';
import { assumptionSetSchema, type AssumptionSet } from './assumptions';
import { calculateCashflow, type CashflowInput } from './cashflow';
import { FORMULA_VERSION, type emergencyInputSchema } from './contracts';
import { calculateEmergency } from './emergency';

export type EmergencyInput = z.infer<typeof emergencyInputSchema>;

export interface GoalBucket {
  id: string;
  kind: 'reserve' | 'goal';
  startCents: number;
  targetCents: number;
  deadlineMonth?: number;
}

export interface SimulateGoalsInput {
  /** Set-aside for plan month m (1-based); lets a scenario change it after purchase. */
  monthlyCents: (month: number) => number;
  /** Filled in this order; each takes only what it needs to reach its target. */
  buckets: GoalBucket[];
  horizonMonths: number;
}

export interface SimulatedMonth {
  m: number;
  contributedCents: number;
  allocatedCents: Record<string, number>;
  /** Contributed minus allocated; held as "set aside, not assigned", never added to a bucket. */
  unallocatedCents: number;
  balances: Record<string, number>;
}

export interface SimulateGoalsResult {
  months: SimulatedMonth[];
  totals: {
    contributedCents: number;
    allocatedCents: Record<string, number>;
    unallocatedCents: number;
  };
  /** null = not reached within the horizon; 0 = already at target. */
  reachedMonth: Record<string, number | null>;
  onTarget: Record<string, boolean | null>;
  formulaVersion: string;
}

const cents = (v: number, what: string) => {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${what} must be integer cents ≥ 0`);
  return v;
};

/**
 * Month-by-month, integer-cent allocation of a monthly set-aside to buckets in order. Stops once
 * every bucket is at target or at the horizon. Money left after all buckets are full that month
 * is reported as unallocated and never added to any bucket.
 */
export function simulateGoals(input: SimulateGoalsInput): SimulateGoalsResult {
  const ids = input.buckets.map((b) => b.id);
  if (new Set(ids).size !== ids.length) throw new Error('Bucket ids must be unique');
  const balance: Record<string, number> = {};
  const allocated: Record<string, number> = {};
  const reachedMonth: Record<string, number | null> = {};
  for (const b of input.buckets) {
    balance[b.id] = cents(b.startCents, 'Bucket start');
    cents(b.targetCents, 'Bucket target');
    allocated[b.id] = 0;
    reachedMonth[b.id] = b.startCents >= b.targetCents ? 0 : null;
  }
  const months: SimulatedMonth[] = [];
  let contributed = 0;
  let unallocated = 0;
  for (let m = 1; m <= input.horizonMonths && ids.some((id) => reachedMonth[id] === null); m++) {
    let left = cents(input.monthlyCents(m), `Set-aside for month ${m}`);
    const month: SimulatedMonth = {
      m,
      contributedCents: left,
      allocatedCents: {},
      unallocatedCents: 0,
      balances: {},
    };
    contributed += left;
    for (const b of input.buckets) {
      const take = Math.min(left, Math.max(0, b.targetCents - balance[b.id]));
      if (take > 0) {
        balance[b.id] += take;
        allocated[b.id] += take;
        month.allocatedCents[b.id] = take;
        left -= take;
      }
      if (reachedMonth[b.id] === null && balance[b.id] >= b.targetCents) reachedMonth[b.id] = m;
    }
    month.unallocatedCents = left;
    unallocated += left;
    month.balances = { ...balance };
    months.push(month);
  }
  return {
    months,
    totals: {
      contributedCents: contributed,
      allocatedCents: allocated,
      unallocatedCents: unallocated,
    },
    reachedMonth,
    onTarget: Object.fromEntries(
      input.buckets.map((b) => [
        b.id,
        b.deadlineMonth === undefined || reachedMonth[b.id] === null
          ? null
          : reachedMonth[b.id]! <= b.deadlineMonth,
      ]),
    ),
    formulaVersion: FORMULA_VERSION,
  };
}

export interface PostPurchaseResult {
  emergency: ReturnType<typeof calculateEmergency>;
  /** null when the cash flow is not complete. */
  roomCents: number | null;
  topUpCents: number;
  formulaVersion: string;
  assumptionsVersion: string;
}

/**
 * Safety after a home purchase: the existing emergency calculation with necessities adjusted for
 * the housing change, the reserve at purchase (unallocated money excluded), the passed assumptions
 * and base's separate debt payments. Blocked or invalid whenever base is.
 */
export function postPurchase(
  base: Prepared<EmergencyInput>,
  home: { currentHousingCents: number; ownerHousingCents: number },
  reserveAtPurchaseCents: number,
  cashflow: CashflowInput,
  assumptions: AssumptionSet,
): Prepared<PostPurchaseResult> {
  if (base.status !== 'ready') return base;
  const a = assumptionSetSchema.parse(assumptions);
  const { monthlyEssentialsCents } = base.input;
  if (home.currentHousingCents > monthlyEssentialsCents)
    return {
      status: 'invalid',
      fields: ['essentialSpending'],
      issues: ['Current housing cost is larger than necessities'],
    };
  const necessities = monthlyEssentialsCents - home.currentHousingCents + home.ownerHousingCents;
  // Rent equal to all necessities and a $0 owner cost are valid inputs, but leave no budget to
  // measure emergency cash against: not calculable, never a crash or an invented cost (PR #64).
  if (necessities <= 0)
    return {
      status: 'invalid',
      fields: ['essentialSpending'],
      issues: ['Necessities after the purchase would be $0'],
    };
  const emergency = calculateEmergency({
    ...base.input,
    monthlyEssentialsCents: necessities,
    emergencySavingsCents: cents(reserveAtPurchaseCents, 'Reserve at purchase'),
    retainedDiningFraction: a.retainedDiningFraction,
  });
  const room = calculateCashflow(
    {
      ...cashflow,
      necessitiesCents:
        cashflow.necessitiesCents === null
          ? null
          : cashflow.necessitiesCents - home.currentHousingCents + home.ownerHousingCents,
    },
    null,
  ).roomCents;
  return {
    ...base,
    input: {
      emergency,
      roomCents: room,
      topUpCents: emergency.shortfallCents,
      formulaVersion: FORMULA_VERSION,
      assumptionsVersion: a.version,
    },
    assumptionsUsed: [
      ...base.assumptionsUsed,
      'Owner housing cost is your estimate and replaces current housing at purchase.',
    ],
  };
}
