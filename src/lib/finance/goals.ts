import type { z } from 'zod';
import type { Prepared } from '@/lib/profile/resolve';
import type { AssumptionSet } from './assumptions';
import type { CashflowInput } from './cashflow';
import { FORMULA_VERSION, type emergencyInputSchema } from './contracts';
import type { calculateEmergency } from './emergency';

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
  /** null = not reached within the horizon. */
  reachedMonth: Record<string, number | null>;
  onTarget: Record<string, boolean | null>;
  formulaVersion: string;
}

/**
 * B0 stub: the contract is fixed; B3 implements it. Invariants B3 must test: per month and in
 * total, contributed = Σ allocated + unallocated; each bucket ends at start + allocated; no bucket
 * exceeds its target.
 */
export function simulateGoals(input: SimulateGoalsInput): SimulateGoalsResult {
  const ids = input.buckets.map((b) => b.id);
  const zero = Object.fromEntries(ids.map((id) => [id, 0]));
  const none = Object.fromEntries(ids.map((id) => [id, null]));
  return {
    months: [],
    totals: { contributedCents: 0, allocatedCents: zero, unallocatedCents: 0 },
    reachedMonth: none,
    onTarget: none,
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
 * B0 stub: the contract is fixed; B3 implements it by reusing calculateEmergency with necessities
 * adjusted for the housing change, the reserve at purchase (unallocated money excluded), the passed
 * assumptions, and base's separate debt payments. Blocked whenever base is blocked.
 */
export function postPurchase(
  _base: Prepared<EmergencyInput>,
  _home: { currentHousingCents: number; ownerHousingCents: number },
  _reserveAtPurchaseCents: number,
  _cashflow: CashflowInput,
  _assumptions: AssumptionSet,
): Prepared<PostPurchaseResult> {
  return { status: 'blocked', missing: [], conflicts: [] };
}
