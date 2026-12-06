import { z } from 'zod';

/**
 * Unified, source-aware financial facts. One record shape for conversation, manual entry,
 * fictional demo data and future provider imports. Facts are the system of record; the
 * calculation engine never reads them directly (see resolve.ts).
 */

export const PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly', 'annual'] as const;
export type Period = (typeof PERIODS)[number];

type Spec =
  | { kind: 'flow'; canonical: 'monthly' | 'annual'; positive?: true } // integer cents per period
  | { kind: 'balance' } // integer cents at a point in time
  | { kind: 'count'; min: number; max: number; integer: boolean; exclusiveMin?: true }
  | { kind: 'percent'; max: number }
  | { kind: 'choice'; values: readonly string[] };

/**
 * Field catalog. Flow canonical periods are chosen so the common stated period converts exactly.
 * Constraints match both the intake contract (src/lib/intake/contracts.ts validValue) and the
 * engine schemas (src/lib/finance/contracts.ts); src/test/a002-review-regressions.test.ts and
 * schema-alignment.test.ts check that they stay aligned.
 */
export const FIELD_SPECS = {
  takeHomeIncome: { kind: 'flow', canonical: 'monthly' },
  incomeLow: { kind: 'flow', canonical: 'monthly' },
  incomeHigh: { kind: 'flow', canonical: 'monthly' },
  incomeType: { kind: 'choice', values: ['salary', 'variable', 'seasonal', 'mixed'] },
  // The engine divides by the emergency budget, so essentials must be above zero.
  essentialSpending: { kind: 'flow', canonical: 'monthly', positive: true },
  committedSpending: { kind: 'flow', canonical: 'monthly' },
  diningEntertainmentSpending: { kind: 'flow', canonical: 'monthly' },
  discretionaryTravelSpending: { kind: 'flow', canonical: 'monthly' },
  savingsContribution: { kind: 'flow', canonical: 'monthly' },
  debtPayment: { kind: 'flow', canonical: 'monthly' },
  /** Whether debtPayment is already inside essential or committed spending. */
  debtPaymentTreatment: { kind: 'choice', values: ['included', 'separate'] },
  currentLifestyleSpending: { kind: 'flow', canonical: 'annual', positive: true },
  desiredLifestyleSpending: { kind: 'flow', canonical: 'annual', positive: true },
  emergencySavings: { kind: 'balance' },
  eligibleInvestments: { kind: 'balance' },
  debtBalance: { kind: 'balance' },
  upcomingCommitments: { kind: 'balance' },
  debtInterestRate: { kind: 'percent', max: 100 },
  emergencyTargetMonths: { kind: 'count', min: 0, max: 120, integer: false, exclusiveMin: true },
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

/**
 * Identifiers and credentials that must never be kept in a fact. Evidence exists only to show
 * which words a value came from; amounts never need nine or more digits written without
 * separators, so such runs are treated as possible account, card or routing numbers.
 */
// Whole-token credential shapes come first, so redaction replaces the entire key rather than
// only a run of digits inside it.
const SENSITIVE = [
  /AIza[\w-]{30,}/,
  // OpenAI API keys (sk-…, sk-proj-…, sk-svcacct-…, sk-admin-…).
  /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/,
  /\b\d{3}-\d{2}-\d{4}\b/, // US SSN shape
  /\d(?:[ -]?\d){8,}/, // 9+ digits, optionally space/dash separated (account/card/routing)
  // A credential label and the value that follows it.
  /\b(?:password|passcode|pin|api[_ -]?key|secret|token|access[_ -]?token)\s*[:=]\s*\S*/i,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
];
export function containsSensitive(text: string): boolean {
  return SENSITIVE.some((p) => p.test(text));
}
/** Replaces sensitive spans with [redacted]; used before evidence is stored. */
export function redactSensitive(text: string): string {
  return SENSITIVE.reduce(
    (out, p) =>
      out.replace(
        new RegExp(p.source, p.flags.includes('g') ? p.flags : `${p.flags}g`),
        '[redacted]',
      ),
    text,
  );
}
/** Opaque pointers only: no spaces, no free text, no identifier-shaped values. */
const REF = /^[A-Za-z0-9:_.-]{1,120}$/;
export function isOpaqueRef(value: string): boolean {
  return REF.test(value) && !containsSensitive(value);
}

const sourceSchema = z
  .object({
    kind: z.enum(['conversation', 'manual', 'provider_import', 'fictional']),
    /** Opaque pointer (turn id, connection/account id, fixture id). Never a credential. */
    ref: z
      .string()
      .regex(REF, 'Source reference must be an opaque id')
      .refine((v) => !containsSensitive(v), 'Source reference looks like a sensitive identifier')
      .optional(),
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
    evidence: z
      .string()
      .min(1)
      .max(MAX_EVIDENCE_CHARS)
      .refine((v) => !containsSensitive(v), 'Evidence must be redacted before storage')
      .optional(),
    recordedAt: iso,
    /** When the underlying value was true (balance date), if known. */
    asOf: iso.optional(),
    confirmedAt: iso.optional(),
    confirmedBy: z.enum(['user', 'fixture']).optional(),
    supersededBy: z.string().min(1).max(120).optional(),
    /**
     * Why a pending note was withdrawn by the app (P1b): the person's later words showed it was
     * the wrong category or a total. Only on discarded notes; the evidence stays for audit.
     */
    withdrawnBecause: z.enum(['wrong_bucket', 'unclear_bucket', 'total_not_component']).optional(),
    /**
     * How the value is known. Absent means 'stated' (the person described their situation).
     * 'user_reported_change' is a completed action the person reported; it is never verified.
     */
    provenance: z.enum(['stated', 'user_reported_change', 'provider_verified']).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const spec: Spec = FIELD_SPECS[f.field];
    if (spec.kind === 'flow') {
      if (!f.period) issue(`${f.field} needs a period`);
      if (typeof f.value !== 'number' || !Number.isSafeInteger(f.value) || f.value < 0)
        issue(`${f.field} must be non-negative integer cents`);
      else if (spec.positive && f.value === 0) issue(`${f.field} must be above zero`);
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
          (spec.exclusiveMin ? f.value > spec.min : f.value >= spec.min) &&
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
    if (f.withdrawnBecause && f.status !== 'discarded')
      issue('Only a discarded note can carry a withdrawal reason');
    // Superseded and discarded facts keep their confirmation history for audit.
    if (f.proposedBy === 'ai' && f.source.kind !== 'conversation')
      issue('AI proposals must come from conversation');
    if (f.proposedBy === 'fixture' && f.source.kind !== 'fictional')
      issue('Fixture values must be fictional');
    if (f.proposedBy === 'provider' && f.source.kind !== 'provider_import')
      issue('Provider values must come from an import');
    if (f.provenance === 'provider_verified' && f.source.kind !== 'provider_import')
      issue('Only provider imports can be verified');
    if (
      f.provenance === 'user_reported_change' &&
      (f.source.kind !== 'manual' || f.proposedBy !== 'user')
    )
      issue('Reported changes must be manual entries by the person');
  });
/** Absent provenance means the person stated the value. */
export function provenanceOf(f: Pick<FinancialFact, 'provenance'>) {
  return f.provenance ?? 'stated';
}
export type FinancialFact = z.infer<typeof financialFactSchema>;

const PER_YEAR: Record<Period, bigint> = {
  weekly: 52n,
  biweekly: 26n,
  semimonthly: 24n,
  monthly: 12n,
  annual: 1n,
};

/**
 * Converts a stated value to the field's canonical unit.
 * - A value already in the canonical period is returned unchanged (exact).
 * - Otherwise the value is annualized with BigInt, then (for monthly fields) divided by 12
 *   with a single half-up rounding. No floating-point step can alter a cent.
 * - A result outside the safe-integer range throws RangeError; the resolver reports it as an
 *   invalid fact rather than using a changed value.
 */
export function canonicalValue(fact: FinancialFact): number | string {
  const spec: Spec = FIELD_SPECS[fact.field];
  if (spec.kind !== 'flow') return fact.value;
  const v = fact.value as number;
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError('Amount must be safe integer cents');
  if (fact.period === spec.canonical) return v;
  const annualized = BigInt(v) * PER_YEAR[fact.period!];
  // Half-up rounding for non-negative values: floor((2a + 12) / 24) == round(a / 12).
  const result = spec.canonical === 'annual' ? annualized : (annualized * 2n + 12n) / 24n;
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('Converted amount exceeds the supported range');
  return Number(result);
}

// ---- Ledger operations (pure; return a new array, never mutate) ----

type NewFact = Omit<
  FinancialFact,
  'status' | 'recordedAt' | 'confirmedAt' | 'confirmedBy' | 'supersededBy' | 'withdrawnBecause'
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

/**
 * A new pending note for a field replaces the earlier pending notes for it (P1b, decision D2):
 * they become superseded by it and stay in the ledger with their evidence. Confirmed values are
 * never touched here; they change only when the person confirms the replacement.
 */
export function supersedePending(
  ledger: readonly FinancialFact[],
  field: FactField,
  byId: string,
  /** Only these notes may be replaced (the ones from earlier turns, not this turn's own). */
  earlier: ReadonlySet<string>,
): FinancialFact[] {
  return ledger.map((f) =>
    f.field === field && f.status === 'provisional' && f.id !== byId && earlier.has(f.id)
      ? { ...f, status: 'superseded' as const, supersededBy: byId }
      : f,
  );
}

/**
 * The app withdraws a pending note the person's later words contradict (P1b). Only a pending
 * note can be withdrawn; anything else (confirmed, already replaced or dropped) is left as is,
 * so a late reply can never withdraw what the person confirmed meanwhile.
 */
export function withdrawFact(
  ledger: readonly FinancialFact[],
  id: string,
  reason: NonNullable<FinancialFact['withdrawnBecause']>,
): FinancialFact[] {
  return ledger.map((f) =>
    f.id === id && f.status === 'provisional'
      ? { ...f, status: 'discarded' as const, withdrawnBecause: reason }
      : f,
  );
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
