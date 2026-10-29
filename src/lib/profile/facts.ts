import { z } from 'zod';

/**
 * Unified, source-aware financial facts. One record shape for conversation, manual entry,
 * fictional demo data and future provider imports. Facts are the system of record; the
 * calculation engine never reads them directly (see resolve.ts).
 */

export const PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly', 'annual'] as const;
export type Period = (typeof PERIODS)[number];

type Spec =
  | { kind: 'flow'; canonical: 'monthly' | 'annual' } // integer cents per period
  | { kind: 'balance' } // integer cents at a point in time
  | { kind: 'count'; min: number; max: number; integer: boolean }
  | { kind: 'percent'; max: number }
  | { kind: 'choice'; values: readonly string[] };

/** Field catalog. Flow canonical periods are chosen so the common stated period converts exactly. */
export const FIELD_SPECS = {
  takeHomeIncome: { kind: 'flow', canonical: 'monthly' },
  incomeLow: { kind: 'flow', canonical: 'monthly' },
  incomeHigh: { kind: 'flow', canonical: 'monthly' },
  incomeType: { kind: 'choice', values: ['salary', 'variable', 'seasonal', 'mixed'] },
  essentialSpending: { kind: 'flow', canonical: 'monthly' },
  committedSpending: { kind: 'flow', canonical: 'monthly' },
  diningEntertainmentSpending: { kind: 'flow', canonical: 'monthly' },
  discretionaryTravelSpending: { kind: 'flow', canonical: 'monthly' },
  savingsContribution: { kind: 'flow', canonical: 'monthly' },
  debtPayment: { kind: 'flow', canonical: 'monthly' },
  /** Whether debtPayment is already inside essential or committed spending. */
  debtPaymentTreatment: { kind: 'choice', values: ['included', 'separate'] },
  currentLifestyleSpending: { kind: 'flow', canonical: 'annual' },
  desiredLifestyleSpending: { kind: 'flow', canonical: 'annual' },
  emergencySavings: { kind: 'balance' },
  eligibleInvestments: { kind: 'balance' },
  debtBalance: { kind: 'balance' },
  upcomingCommitments: { kind: 'balance' },
  debtInterestRate: { kind: 'percent', max: 100 },
  emergencyTargetMonths: { kind: 'count', min: 0.5, max: 120, integer: false },
  dependents: { kind: 'count', min: 0, max: 100, integer: true },
  retirementAge: { kind: 'count', min: 18, max: 100, integer: true },
} as const satisfies Record<string, Spec>;
export type FactField = keyof typeof FIELD_SPECS;
export const FACT_FIELDS = Object.keys(FIELD_SPECS) as FactField[];

/** Fields that record a decision the person is committing to, not a description of their finances. */
export const COMMITMENT_FIELDS: readonly FactField[] = [
  'savingsContribution',
  'emergencyTargetMonths',
];

export const MAX_EVIDENCE_CHARS = 280;

const sourceSchema = z
  .object({
    kind: z.enum(['conversation', 'manual', 'provider_import', 'fictional']),
    /** Opaque pointer (turn id, connection/account id, fixture id). Never a credential. */
    ref: z.string().min(1).max(120).optional(),
  })
  .strict();

const iso = z.iso.datetime({ offset: true });

export const financialFactSchema = z
  .object({
    id: z.string().min(1).max(120),
    field: z.enum(FACT_FIELDS as [FactField, ...FactField[]]),
    value: z.union([z.number().finite(), z.string().min(1).max(40)]),
    period: z.enum(PERIODS).optional(),
    estimated: z.boolean(),
    status: z.enum(['provisional', 'confirmed', 'superseded', 'discarded']),
    source: sourceSchema,
    /** Who produced the value. 'ai' covers any automated interpretation of the person's words. */
    proposedBy: z.enum(['user', 'ai', 'provider', 'fixture']),
    /** Minimal supporting excerpt; long conversation text is never retained here. */
    evidence: z.string().min(1).max(MAX_EVIDENCE_CHARS).optional(),
    recordedAt: iso,
    /** When the underlying value was true (balance date), if known. */
    asOf: iso.optional(),
    confirmedAt: iso.optional(),
    confirmedBy: z.enum(['user', 'fixture']).optional(),
    supersededBy: z.string().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const spec: Spec = FIELD_SPECS[f.field];
    if (spec.kind === 'flow') {
      if (!f.period) issue(`${f.field} needs a period`);
      if (typeof f.value !== 'number' || !Number.isSafeInteger(f.value) || f.value < 0)
        issue(`${f.field} must be non-negative integer cents`);
    } else {
      if (f.period) issue(`${f.field} has no period`);
      if (
        spec.kind === 'balance' &&
        (typeof f.value !== 'number' || !Number.isSafeInteger(f.value) || f.value < 0)
      )
        issue(`${f.field} must be non-negative integer cents`);
      if (spec.kind === 'count') {
        const ok =
          typeof f.value === 'number' &&
          f.value >= spec.min &&
          f.value <= spec.max &&
          (!spec.integer || Number.isInteger(f.value));
        if (!ok) issue(`${f.field} is out of range`);
      }
      if (
        spec.kind === 'percent' &&
        (typeof f.value !== 'number' || f.value < 0 || f.value > spec.max)
      )
        issue(`${f.field} is out of range`);
      if (spec.kind === 'choice' && (typeof f.value !== 'string' || !spec.values.includes(f.value)))
        issue(`${f.field} has an unsupported value`);
    }
    // Only a person (or a fictional fixture for fictional data) can make a value authoritative.
    if (f.status === 'confirmed') {
      if (!f.confirmedBy || !f.confirmedAt)
        issue('Confirmed facts need confirmedBy and confirmedAt');
      if (f.confirmedBy === 'fixture' && f.source.kind !== 'fictional')
        issue('Only fictional data can be confirmed by a fixture');
    } else if (f.status === 'provisional' && (f.confirmedBy || f.confirmedAt))
      issue('Provisional facts cannot carry a confirmation');
    // Superseded and discarded facts keep their confirmation history for audit.
    if (f.proposedBy === 'ai' && f.source.kind !== 'conversation')
      issue('AI proposals must come from conversation');
    if (f.proposedBy === 'fixture' && f.source.kind !== 'fictional')
      issue('Fixture values must be fictional');
    if (f.proposedBy === 'provider' && f.source.kind !== 'provider_import')
      issue('Provider values must come from an import');
  });
export type FinancialFact = z.infer<typeof financialFactSchema>;

/** Converts a stated value to the field's canonical unit. Deterministic integer arithmetic. */
export function canonicalValue(fact: FinancialFact): number | string {
  const spec: Spec = FIELD_SPECS[fact.field];
  if (spec.kind !== 'flow') return fact.value;
  const v = fact.value as number;
  // Per-period occurrences per year.
  const perYear: Record<Period, number> = {
    weekly: 52,
    biweekly: 26,
    semimonthly: 24,
    monthly: 12,
    annual: 1,
  };
  const annualized = v * perYear[fact.period!];
  const result = spec.canonical === 'annual' ? annualized : Math.round(annualized / 12);
  if (!Number.isSafeInteger(result)) throw new RangeError('Amount exceeds supported range');
  return result;
}

// ---- Ledger operations (pure; return a new array, never mutate) ----

type NewFact = Omit<
  FinancialFact,
  'status' | 'recordedAt' | 'confirmedAt' | 'confirmedBy' | 'supersededBy'
>;

function add(ledger: readonly FinancialFact[], fact: FinancialFact): FinancialFact[] {
  const parsed = financialFactSchema.parse(fact);
  if (ledger.some((f) => f.id === parsed.id)) throw new Error('Duplicate fact id');
  return [...ledger, parsed];
}

/** Conversation, provider imports and other non-authoritative inputs enter as provisional only. */
export function proposeFact(ledger: readonly FinancialFact[], fact: NewFact, now: Date) {
  if (fact.proposedBy === 'user' && fact.source.kind === 'manual')
    throw new Error('Manual entries are recorded with recordManualEntry');
  return add(ledger, { ...fact, status: 'provisional', recordedAt: now.toISOString() });
}

/**
 * The person's explicit confirmation. Confirming a value deliberately replaces any earlier
 * confirmed value for the same field; nothing else can replace a confirmed value.
 */
export function confirmFact(ledger: readonly FinancialFact[], id: string, now: Date) {
  const target = ledger.find((f) => f.id === id);
  if (!target || target.status !== 'provisional')
    throw new Error('Only a provisional fact can be confirmed');
  const at = now.toISOString();
  return ledger.map((f) => {
    if (f.id === id)
      return financialFactSchema.parse({
        ...f,
        status: 'confirmed',
        confirmedAt: at,
        confirmedBy: 'user',
      });
    if (f.field === target.field && f.status === 'confirmed')
      return { ...f, status: 'superseded' as const, supersededBy: id };
    return f;
  });
}

export function discardFact(ledger: readonly FinancialFact[], id: string) {
  const target = ledger.find((f) => f.id === id);
  if (!target || (target.status !== 'provisional' && target.status !== 'confirmed'))
    throw new Error('Only an active fact can be discarded');
  return ledger.map((f) => (f.id === id ? { ...f, status: 'discarded' as const } : f));
}

/** A value the person typed into a form is their own deliberate statement: confirmed on entry. */
export function recordManualEntry(
  ledger: readonly FinancialFact[],
  fact: Omit<NewFact, 'proposedBy' | 'source'> & { ref?: string },
  now: Date,
) {
  const { ref, ...rest } = fact;
  const proposed = add(ledger, {
    ...rest,
    proposedBy: 'user',
    source: { kind: 'manual', ...(ref ? { ref } : {}) },
    status: 'provisional',
    recordedAt: now.toISOString(),
  });
  return confirmFact(proposed, fact.id, now);
}

/** Fictional demo seeds are confirmed by the fixture itself and always labeled fictional. */
export function seedFictionalFact(
  ledger: readonly FinancialFact[],
  fact: Omit<NewFact, 'proposedBy' | 'source'> & { ref: string },
  now: Date,
) {
  const at = now.toISOString();
  const { ref, ...rest } = fact;
  return add(ledger, {
    ...rest,
    proposedBy: 'fixture',
    source: { kind: 'fictional', ref },
    status: 'confirmed',
    recordedAt: at,
    confirmedAt: at,
    confirmedBy: 'fixture',
  });
}
