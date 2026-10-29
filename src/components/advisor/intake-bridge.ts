import type { Fact as IntakeFact, IntakeGoal, IntakeResponse } from '@/lib/intake/contracts';
import { fromIntakeFacts } from '@/lib/profile/intake-adapter';
import {
  MAX_EVIDENCE_CHARS,
  canonicalValue,
  redactSensitive,
  type FactField,
  type FinancialFact,
} from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import type { ProposedFact } from '@/lib/state/reducer';

/**
 * Bridges the shell's unified ledger to the existing /api/intake discovery route (reused for
 * Tier 1 discovery until the engine track's /api/advisor lands). The route keeps all of its
 * guards; this only reshapes data at the boundary.
 */
const TO_INTAKE: Partial<Record<FactField, IntakeFact['field']>> = {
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
  dependents: 'dependents',
  incomeType: 'incomeType',
};

/** Active facts and goals in the intake route's request shape, so it asks about what is missing. */
export function toIntakeState(ledger: readonly FinancialFact[], goals: readonly Goal[]) {
  const facts = ledger.flatMap((f): IntakeFact[] => {
    const field = TO_INTAKE[f.field];
    if (!field || (f.status !== 'confirmed' && f.status !== 'provisional')) return [];
    let value = canonicalValue(f);
    // The intake contract carries lifestyle as monthly cents; the ledger keeps it yearly.
    if (f.field === 'desiredLifestyleSpending' && typeof value === 'number')
      value = Math.round(value / 12);
    return [
      {
        id: f.id.slice(0, 80),
        field,
        value,
        evidence: (f.evidence ?? 'Entered by you').slice(0, 240),
        turnId: f.source.ref?.slice(0, 80) ?? 'manual',
        status: f.status === 'confirmed' ? 'confirmed' : f.estimated ? 'estimated' : 'proposed',
        estimated: f.estimated,
        source: 'user_report',
      },
    ];
  });
  const intakeGoals = goals.flatMap((g): IntakeGoal[] =>
    g.status === 'confirmed' || g.status === 'provisional'
      ? [
          {
            id: g.id.slice(0, 80),
            kind: g.kind,
            name: g.name,
            targetCents: g.targetCents,
            evidence: (g.evidence ?? g.name).slice(0, 240),
            turnId: 'goal',
            status: g.status === 'confirmed' ? 'confirmed' : 'proposed',
            estimated: false,
            source: 'user_report',
          },
        ]
      : [],
  );
  return { facts: facts.slice(-100), goals: intakeGoals.slice(-40) };
}

/**
 * The route's proposals as provisional ledger facts and goals. Evidence must be the person's own
 * words in this message; anything that is not is dropped, and every proposal waits for review.
 */
export function proposalsFrom(
  result: Pick<IntakeResponse, 'facts' | 'goals'>,
  message: string,
  now: Date,
  existingGoals: readonly Goal[],
  newId: (prefix: string) => string,
): { facts: ProposedFact[]; goals: Goal[]; rejected: number } {
  const quoted = <T extends { evidence: string }>(x: T) => message.includes(x.evidence);
  const pending = <T extends { status: string }>(x: T) =>
    x.status === 'proposed' || x.status === 'estimated';
  // Ids are re-issued locally (letters only) so nothing stored can look like an identifier.
  const facts = fromIntakeFacts(result.facts.filter(quoted).filter(pending), now).map(
    ({ status: _s, recordedAt: _r, confirmedAt: _c, confirmedBy: _b, supersededBy: _x, ...f }) => ({
      ...f,
      id: newId('fact'),
    }),
  );
  const at = now.toISOString();
  const goals = result.goals
    .filter(quoted)
    .filter(pending)
    .filter((g) => !existingGoals.some((x) => x.kind === g.kind && x.status !== 'discarded'))
    .map((g): Goal => ({
      id: newId('goal'),
      kind: g.kind,
      name: g.name,
      targetCents: g.kind === 'retirement' ? null : g.targetCents,
      savedCents: null,
      targetMonth: null,
      priority: existingGoals.length + 1,
      ...(g.kind === 'home'
        ? { home: { currentHousingCents: null, ownerHousingCents: null } }
        : {}),
      status: 'provisional',
      proposedBy: 'ai',
      evidence: redactSensitive(g.evidence).slice(0, MAX_EVIDENCE_CHARS),
      recordedAt: at,
    }));
  const rejected =
    result.facts.length +
    result.goals.length -
    result.facts.filter(quoted).length -
    result.goals.filter(quoted).length;
  return { facts, goals, rejected };
}
