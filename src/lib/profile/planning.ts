import type { z } from 'zod';
import type { AssumptionSet } from '@/lib/finance/assumptions';
import type { CashflowInput } from '@/lib/finance/cashflow';
import type { emergencyInputSchema, freedomInputSchema } from '@/lib/finance/contracts';
import type { FactField } from './facts';
import type { Goal } from './goals';
import {
  toCalculationInputs,
  type Basis,
  type NeedsConfirmation,
  type Prepared,
  type ResolvedField,
  type Resolution,
} from './resolve';

export interface GoalInput {
  goalId: string;
  targetCents: number;
  savedCents: number;
  deadlineMonth: number | null;
  priority: number;
  home?: { currentHousingCents: number; ownerHousingCents: number };
}

/** A confirmed goal missing a figure: kept in the priority order so it can stop the path. */
export interface IncompleteGoal {
  goalId: string;
  priority: number;
  missing: ('target' | 'saved' | 'currentHousing' | 'ownerHousing')[];
}

/** The person's words for a goal's missing figure. */
export const GOAL_FIGURE_LABEL: Record<IncompleteGoal['missing'][number], string> = {
  target: 'target',
  saved: 'amount already saved',
  currentHousing: 'current rent',
  ownerHousing: 'housing cost after purchase',
};

/** One adapter replaces the three profile shapes; every downstream call receives `assumptions`. */
export interface PlanningInputs {
  assumptions: AssumptionSet;
  /** Blocked when a debt payment is reported but its treatment is unknown. */
  emergency: Prepared<z.infer<typeof emergencyInputSchema>>;
  freedom: Prepared<z.infer<typeof freedomInputSchema>>;
  cashflow: CashflowInput;
  /** 'preliminary' when any cash-flow figure in use is unconfirmed or an estimate. */
  cashflowBasis: Basis;
  /** null = missing; savings timelines are blocked. */
  setAsideCents: number | null;
  setAsideBasis: Basis | null;
  goals: Prepared<GoalInput>[];
  /** Confirmed goals missing a figure; never funded with a guessed value (PR #64). */
  incompleteGoals: IncompleteGoal[];
  debts: { balanceCents: number; ratePercent: number | null; paymentTreatment: string | null }[];
  needsConfirmation: NeedsConfirmation[];
  /** Fact ids and provenance behind each resolved field, for traces. */
  sources: Partial<Record<FactField, Pick<ResolvedField, 'factIds' | 'provenance'>>>;
}

/** Whole months from plan month 1 (`planStart`, YYYY-MM) to `month`, counting both ends. */
function monthOffset(planStart: string, month: string) {
  const [y0, m0] = planStart.split('-').map(Number);
  const [y1, m1] = month.split('-').map(Number);
  return (y1 - y0) * 12 + (m1 - m0) + 1;
}

/**
 * Resolved facts and goals to engine inputs. Missing values stay null and are named; nothing is
 * filled from a fixture or default except the versioned assumptions, which are listed as used.
 * `planStart` (YYYY-MM) turns a goal's target month into a plan-month deadline.
 */
export function toPlanningInputs(
  resolution: Resolution,
  goals: readonly Goal[],
  assumptions: AssumptionSet,
  options: { planStart?: string } = {},
): PlanningInputs {
  const calc = toCalculationInputs(resolution, assumptions);
  const value = (f: FactField) => {
    const r = resolution.fields[f];
    return r && r.state !== 'conflict' && !resolution.invalidFields.includes(f)
      ? r.value
      : undefined;
  };
  const cents = (f: FactField) => (value(f) as number | undefined) ?? null;
  // Completeness is not confirmation: any provisional or estimated input makes the result
  // preliminary.
  const basisOf = (fields: FactField[]): Basis =>
    fields.some((f) => {
      const r = resolution.fields[f];
      return r !== undefined && (r.state !== 'confirmed' || r.estimated);
    })
      ? 'preliminary'
      : 'confirmed';
  const payment = cents('debtPayment');
  const treatment = (value('debtPaymentTreatment') as string | undefined) ?? null;
  // No payment reported: payments are within listed costs (the resolver lists this assumption).
  const separate =
    payment === null
      ? treatment === 'separate'
        ? null
        : 0
      : treatment === null
        ? null
        : treatment === 'separate'
          ? payment
          : 0;

  const blocked = { status: 'blocked' as const, missing: [], conflicts: [] };
  const goalInputs = goals
    .filter((g) => g.status === 'confirmed' || g.status === 'cash_ready')
    .map((g): Prepared<GoalInput> => {
      const home = g.home;
      if (
        g.targetCents === null ||
        g.savedCents === null ||
        (home && (home.currentHousingCents === null || home.ownerHousingCents === null))
      )
        return blocked;
      return {
        status: 'ready',
        input: {
          goalId: g.id,
          targetCents: g.targetCents,
          savedCents: g.savedCents,
          deadlineMonth:
            g.targetMonth && options.planStart
              ? monthOffset(options.planStart, g.targetMonth)
              : null,
          priority: g.priority,
          ...(home
            ? {
                home: {
                  currentHousingCents: home.currentHousingCents!,
                  ownerHousingCents: home.ownerHousingCents!,
                },
              }
            : {}),
        },
        basis: 'confirmed',
        fieldsUsed: [],
        assumptionsUsed: [],
      };
    });

  const incompleteGoals = goals
    .filter((g) => g.status === 'confirmed' || g.status === 'cash_ready')
    .flatMap((g): IncompleteGoal[] => {
      const missing: IncompleteGoal['missing'] = [];
      if (g.targetCents === null) missing.push('target');
      if (g.savedCents === null) missing.push('saved');
      if (g.home?.currentHousingCents === null) missing.push('currentHousing');
      if (g.home?.ownerHousingCents === null) missing.push('ownerHousing');
      return missing.length ? [{ goalId: g.id, priority: g.priority, missing }] : [];
    });

  const balance = cents('debtBalance');
  return {
    assumptions,
    emergency: calc.emergency,
    freedom: calc.freedom,
    cashflow: {
      incomeCents: cents('takeHomeIncome'),
      necessitiesCents: cents('essentialSpending'),
      committedCents: cents('committedSpending'),
      separateDebtPaymentsCents: separate,
      diningCents: cents('diningEntertainmentSpending'),
      travelCents: cents('discretionaryTravelSpending'),
    },
    cashflowBasis: basisOf([
      'takeHomeIncome',
      'essentialSpending',
      'committedSpending',
      'debtPayment',
      'debtPaymentTreatment',
      'diningEntertainmentSpending',
      'discretionaryTravelSpending',
    ]),
    setAsideCents: cents('savingsContribution'),
    setAsideBasis:
      resolution.fields.savingsContribution === undefined ? null : basisOf(['savingsContribution']),
    goals: goalInputs,
    incompleteGoals,
    debts:
      balance === null || balance === 0
        ? []
        : [
            {
              balanceCents: balance,
              ratePercent: cents('debtInterestRate'),
              paymentTreatment: treatment,
            },
          ],
    needsConfirmation: calc.needsConfirmation,
    sources: Object.fromEntries(
      Object.values(resolution.fields).map((r) => [
        r.field,
        { factIds: r.factIds, provenance: r.provenance },
      ]),
    ),
  };
}
