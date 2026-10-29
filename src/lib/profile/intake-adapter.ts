import type { Fact as IntakeFact } from '@/lib/intake/contracts';
import {
  MAX_EVIDENCE_CHARS,
  isOpaqueRef,
  redactSensitive,
  type FactField,
  type FinancialFact,
} from './facts';

/** Intake fields map to unified fields; all intake money amounts are monthly by contract. */
const MAP: Partial<Record<IntakeFact['field'], { field: FactField; monthly?: true }>> = {
  dependents: { field: 'dependents' },
  incomeType: { field: 'incomeType' },
  monthlyIncomeCents: { field: 'takeHomeIncome', monthly: true },
  monthlyEssentialsCents: { field: 'essentialSpending', monthly: true },
  monthlyCommittedCents: { field: 'committedSpending', monthly: true },
  monthlyDiningEntertainmentCents: { field: 'diningEntertainmentSpending', monthly: true },
  monthlyDiscretionaryTravelCents: { field: 'discretionaryTravelSpending', monthly: true },
  monthlySavingsCents: { field: 'savingsContribution', monthly: true },
  emergencySavingsCents: { field: 'emergencySavings' },
  eligibleInvestmentsCents: { field: 'eligibleInvestments' },
  debtCents: { field: 'debtBalance' },
  debtRatePercent: { field: 'debtInterestRate' },
  monthlyDebtPaymentCents: { field: 'debtPayment', monthly: true },
  debtPaymentTreatment: { field: 'debtPaymentTreatment' },
  monthlyRetirementSpendingCents: { field: 'desiredLifestyleSpending', monthly: true },
  retirementAge: { field: 'retirementAge' },
  emergencyTargetMonths: { field: 'emergencyTargetMonths' },
  // householdNote is free text, not a financial fact; it is intentionally not carried over.
};

/**
 * Converts conversational intake facts into unified facts. Intake values come from automated
 * interpretation of the person's words, so they are 'ai' proposals; only the person's own
 * confirmation in the intake UI makes one confirmed.
 */
export function fromIntakeFacts(facts: readonly IntakeFact[], now: Date): FinancialFact[] {
  const at = now.toISOString();
  return facts.flatMap((f): FinancialFact[] => {
    const target = MAP[f.field];
    // "unknown" debt treatment means the question is still open: leave it missing.
    if (!target || (f.field === 'debtPaymentTreatment' && f.value === 'unknown')) return [];
    const status =
      f.status === 'confirmed'
        ? 'confirmed'
        : f.status === 'superseded' || f.status === 'discarded'
          ? f.status
          : 'provisional';
    return [
      {
        id: `intake:${f.id}`,
        field: target.field,
        value: f.value,
        ...(target.monthly ? { period: 'monthly' as const } : {}),
        estimated: f.estimated || f.status === 'estimated',
        status,
        // Turn ids are client-generated; keep one only if it is an opaque id.
        source: {
          kind: 'conversation',
          ...(isOpaqueRef(f.turnId) ? { ref: f.turnId } : {}),
        },
        proposedBy: 'ai',
        // Redact before truncating so a cut can never leave half an identifier behind.
        evidence: redactSensitive(f.evidence).slice(0, MAX_EVIDENCE_CHARS),
        recordedAt: at,
        ...(status === 'confirmed' ? { confirmedAt: at, confirmedBy: 'user' as const } : {}),
      },
    ];
  });
}
