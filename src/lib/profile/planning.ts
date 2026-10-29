import type { z } from 'zod';
import type { AssumptionSet } from '@/lib/finance/assumptions';
import type { CashflowInput } from '@/lib/finance/cashflow';
import type { emergencyInputSchema, freedomInputSchema } from '@/lib/finance/contracts';
import type { Goal } from './goals';
import type { NeedsConfirmation, Prepared, Resolution } from './resolve';

export interface GoalInput {
  goalId: string;
  targetCents: number;
  savedCents: number;
  deadlineMonth: number | null;
  priority: number;
  home?: { currentHousingCents: number; ownerHousingCents: number };
}

/** One adapter replaces the three profile shapes; every downstream call receives `assumptions`. */
export interface PlanningInputs {
  assumptions: AssumptionSet;
  /** Blocked when a debt payment is reported but its treatment is unknown. */
  emergency: Prepared<z.infer<typeof emergencyInputSchema>>;
  freedom: Prepared<z.infer<typeof freedomInputSchema>>;
  cashflow: CashflowInput;
  /** null = missing; savings timelines are blocked. */
  setAsideCents: number | null;
  goals: Prepared<GoalInput>[];
  debts: { balanceCents: number; ratePercent: number | null; paymentTreatment: string | null }[];
  needsConfirmation: NeedsConfirmation[];
}

const NOTHING: CashflowInput = {
  incomeCents: null,
  necessitiesCents: null,
  committedCents: null,
  separateDebtPaymentsCents: null,
  diningCents: null,
  travelCents: null,
};

/** B0 stub: the contract is fixed; B2 implements it. Missing values stay null, never defaults. */
export function toPlanningInputs(
  _resolution: Resolution,
  _goals: readonly Goal[],
  assumptions: AssumptionSet,
): PlanningInputs {
  const blocked = { status: 'blocked' as const, missing: [], conflicts: [] };
  return {
    assumptions,
    emergency: blocked,
    freedom: blocked,
    cashflow: NOTHING,
    setAsideCents: null,
    goals: [],
    debts: [],
    needsConfirmation: [],
  };
}
