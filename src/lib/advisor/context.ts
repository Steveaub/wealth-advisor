import {
  factSchema,
  goalSchema,
  type Fact,
  type Field,
  type IntakeGoal,
  type IntakeState,
} from '@/lib/intake/contracts';
import {
  MAX_EVIDENCE_CHARS,
  canonicalValue,
  type FactField,
  type FinancialFact,
} from '@/lib/profile/facts';
import { goalSchema as profileGoalSchema, type Goal } from '@/lib/profile/goals';
import type { ProposedGoal } from './contracts';

/** Plan month n (1-based) from `planStart` (YYYY-MM) as YYYY-MM. */
export function planMonthToCalendar(planStart: string, n: number) {
  const [y, m] = planStart.split('-').map(Number);
  const index = y * 12 + (m - 1) + (n - 1);
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * Merges proposals for one goal id (in turn order) into a provisional goal for review. Later
 * proposals override earlier ones field by field; unmentioned amounts stay null, never 0.
 */
export function goalFromProposals(
  proposals: readonly ProposedGoal[],
  planStart: string,
  now: Date,
  priority = 1,
): Goal {
  const merged = proposals.reduce<Partial<ProposedGoal>>((acc, p) => ({ ...acc, ...p }), {});
  return profileGoalSchema.parse({
    id: merged.id,
    kind: merged.kind,
    name: merged.name,
    targetCents: merged.targetCents ?? null,
    savedCents: merged.savedCents ?? null,
    targetMonth: merged.targetInMonths
      ? planMonthToCalendar(planStart, merged.targetInMonths)
      : null,
    priority,
    ...(merged.kind === 'home'
      ? {
          home: {
            currentHousingCents: merged.currentHousingCents ?? null,
            ownerHousingCents: merged.ownerHousingCents ?? null,
          },
        }
      : {}),
    status: 'provisional',
    proposedBy: 'ai',
    evidence: merged.evidence,
    recordedAt: now.toISOString(),
  });
}

/** Unified fields the intake request can carry as context, with their intake names. */
export const TO_INTAKE: Partial<Record<FactField, Field>> = {
  dependents: 'dependents',
  incomeType: 'incomeType',
  takeHomeIncome: 'monthlyIncomeCents',
  essentialSpending: 'monthlyEssentialsCents',
  committedSpending: 'monthlyCommittedCents',
  diningEntertainmentSpending: 'monthlyDiningEntertainmentCents',
  discretionaryTravelSpending: 'monthlyDiscretionaryTravelCents',
  savingsContribution: 'monthlySavingsCents',
  emergencySavings: 'emergencySavingsCents',
  eligibleInvestments: 'eligibleInvestmentsCents',
  debtBalance: 'debtCents',
  debtInterestRate: 'debtRatePercent',
  debtPayment: 'monthlyDebtPaymentCents',
  debtPaymentTreatment: 'debtPaymentTreatment',
  desiredLifestyleSpending: 'monthlyRetirementSpendingCents',
  retirementAge: 'retirementAge',
  emergencyTargetMonths: 'emergencyTargetMonths',
};

/**
 * The client's ledger and goals as the intake route's `state` (context for the next turn).
 * Only active facts are sent; amounts are converted to the intake's monthly units, and the
 * desired yearly lifestyle becomes a rounded monthly figure for context only.
 */
export function toIntakeState(
  ledger: readonly FinancialFact[],
  goals: readonly Goal[],
): IntakeState {
  const facts = ledger.flatMap((f): Fact[] => {
    const field = TO_INTAKE[f.field];
    if (!field || (f.status !== 'confirmed' && f.status !== 'provisional')) return [];
    let value = canonicalValue(f);
    if (f.field === 'desiredLifestyleSpending') value = Math.round((value as number) / 12);
    const parsed = factSchema.safeParse({
      id: f.id.slice(0, 80),
      field,
      value,
      evidence: (f.evidence ?? 'Entered in the app').slice(0, MAX_EVIDENCE_CHARS),
      turnId: (f.source.ref ?? f.source.kind).slice(0, 80),
      status: f.status === 'confirmed' ? 'confirmed' : f.estimated ? 'estimated' : 'proposed',
      estimated: f.estimated,
      source: 'user_report',
    });
    return parsed.success ? [parsed.data] : [];
  });
  const intakeGoals = goals.flatMap((g): IntakeGoal[] => {
    if (g.status === 'discarded') return [];
    const parsed = goalSchema.safeParse({
      id: g.id.slice(0, 80),
      kind: g.kind,
      name: g.name,
      targetCents: g.kind === 'retirement' ? null : g.targetCents,
      evidence: (g.evidence ?? 'Entered in the app').slice(0, MAX_EVIDENCE_CHARS),
      turnId: 'goal',
      status: g.status === 'provisional' ? 'proposed' : 'confirmed',
      estimated: false,
      source: 'user_report',
    });
    return parsed.success ? [parsed.data] : [];
  });
  return { facts: facts.slice(0, 100), goals: intakeGoals.slice(0, 40) };
}
