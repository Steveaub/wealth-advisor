import { z } from 'zod';
import { modelRequestSchema } from '@/lib/advisor/requests';
import { advisorStateSchema } from '@/lib/advisor/state-wire';
export const fields = [
  'householdNote',
  'dependents',
  'incomeType',
  'monthlyIncomeCents',
  'monthlyEssentialsCents',
  'monthlyCommittedCents',
  'monthlyDiningEntertainmentCents',
  'monthlyDiscretionaryTravelCents',
  'monthlySavingsCents',
  'emergencySavingsCents',
  'eligibleInvestmentsCents',
  'debtCents',
  'debtRatePercent',
  'monthlyDebtPaymentCents',
  'debtPaymentTreatment',
  'monthlyRetirementSpendingCents',
  'retirementAge',
  'emergencyTargetMonths',
] as const;
export type Field = (typeof fields)[number];
export const labels: Record<Field, string> = {
  householdNote: 'Household',
  dependents: 'People relying on your income',
  incomeType: 'Income pattern',
  monthlyIncomeCents: 'Monthly take-home income',
  monthlyEssentialsCents: 'Monthly necessities',
  monthlyCommittedCents: 'Other monthly must-pay bills',
  monthlyDiningEntertainmentCents: 'Monthly meals out and fun',
  monthlyDiscretionaryTravelCents: 'Monthly optional travel',
  monthlySavingsCents: 'Monthly money set aside',
  emergencySavingsCents: 'Emergency cash',
  eligibleInvestmentsCents: 'Usable investments',
  debtCents: 'Debt balance',
  debtRatePercent: 'Debt interest rate',
  monthlyDebtPaymentCents: 'Monthly debt payment (detail only)',
  debtPaymentTreatment: 'Debt payment within other bills',
  monthlyRetirementSpendingCents: 'Retirement lifestyle per month',
  retirementAge: 'Hoped-for retirement age (detail only)',
  emergencyTargetMonths: 'Chosen backup months',
};
export const fieldSchema = z.enum(fields);
const valueSchema = z.union([
  z.number().finite().nonnegative().max(10000000000),
  z.string().min(1).max(300),
]);
export function validValue(field: Field, value: number | string) {
  if (field === 'debtPaymentTreatment')
    return typeof value === 'string' && ['included', 'separate', 'unknown'].includes(value);
  if (field === 'householdNote') return typeof value === 'string';
  if (field === 'incomeType')
    return typeof value === 'string' && ['salary', 'variable', 'seasonal', 'mixed'].includes(value);
  if (typeof value !== 'number') return false;
  if (field === 'dependents') return Number.isInteger(value) && value <= 100;
  if (field === 'debtRatePercent') return value <= 100;
  if (field === 'retirementAge') return Number.isInteger(value) && value >= 18 && value <= 100;
  if (field === 'emergencyTargetMonths') return value > 0 && value <= 120;
  return (
    Number.isSafeInteger(value) &&
    (!['monthlyEssentialsCents', 'monthlyRetirementSpendingCents'].includes(field) || value > 0)
  );
}
export const factSchema = z
  .object({
    id: z.string().min(1).max(80),
    field: fieldSchema,
    value: valueSchema,
    evidence: z.string().min(1).max(1400),
    turnId: z.string().min(1).max(80),
    status: z.enum(['proposed', 'estimated', 'confirmed', 'superseded', 'discarded']),
    estimated: z.boolean(),
    source: z.literal('user_report'),
  })
  .strict()
  .refine((f) => validValue(f.field, f.value));
export type Fact = z.infer<typeof factSchema>;
export const goalSchema = z
  .object({
    id: z.string().min(1).max(80),
    kind: z.enum(['home', 'education', 'travel', 'vehicle', 'retirement', 'custom']),
    name: z.string().min(1).max(80),
    targetCents: z.number().int().nonnegative().max(10000000000).nullable(),
    evidence: z.string().min(1).max(1400),
    turnId: z.string().min(1).max(80),
    status: z.enum(['proposed', 'estimated', 'confirmed', 'superseded', 'discarded']),
    estimated: z.boolean(),
    source: z.literal('user_report'),
  })
  .strict()
  .refine((g) => g.kind !== 'retirement' || g.targetCents === null);
export type IntakeGoal = z.infer<typeof goalSchema>;
export const stateSchema = z
  .object({ facts: z.array(factSchema).max(100), goals: z.array(goalSchema).max(40) })
  .strict();
export type IntakeState = z.infer<typeof stateSchema>;
export const emptyState = (): IntakeState => ({ facts: [], goals: [] });
export const requestSchema = z
  .object({
    message: z.string().trim().min(1).max(1400),
    turnId: z.string().min(1).max(80),
    history: z
      .array(z.object({ role: z.enum(['user', 'model']), text: z.string().max(1800) }).strict())
      .max(12),
    state: stateSchema,
    /**
     * The advisor's records (facts, goals, options, plan) for rebuilding the engine view on the
     * server. Optional: the older /intake page and oversized sessions send none.
     */
    advisor: advisorStateSchema.optional(),
    consent: z.literal(true),
    /** Retired Gemini opt-in, still accepted from older clients; ignored by every route. */
    providerConsent: z.boolean().optional(),
    /** The OpenAI opt-in: the only consent that lets a message reach a provider. */
    openaiConsent: z.boolean().optional(),
  })
  .strict();
export type IntakeRequest = z.infer<typeof requestSchema>;
export const intentSchema = z.enum([
  'intake',
  'current_finances',
  'answer_question',
  'resume_intake',
]);
export type TurnIntent = z.infer<typeof intentSchema>;
/** Safe, content-free reasons for a local fallback. Never carries provider bodies or user text. */
export const fallbackReasonSchema = z.enum([
  'no_provider_consent',
  'not_configured',
  'busy',
  'call_cap',
  'rate_limited',
  'bad_request',
  'auth_rejected',
  'http_error',
  'timeout',
  'network',
  'incomplete',
  'invalid_json',
  'schema_mismatch',
  'unsafe_advice',
  'budget_cap',
]);
export type FallbackReason = z.infer<typeof fallbackReasonSchema>;
export const responseSchema = z
  .object({
    mode: z.enum(['gemini', 'openai', 'local']),
    intent: intentSchema.optional(),
    fallbackReason: fallbackReasonSchema.optional(),
    notice: z.string().max(500),
    reply: z.string().max(1800),
    facts: z.array(factSchema).max(15),
    goals: z.array(goalSchema).max(8),
    /** Gemini's conversational requests, unvalidated; the advisor route validates them. */
    requests: z.array(modelRequestSchema).max(3).optional(),
  })
  .strict();
export type IntakeResponse = z.infer<typeof responseSchema>;
export function review(state: IntakeState, id: string, accept: boolean): IntakeState {
  const fact = state.facts.find((f) => f.id === id && ['proposed', 'estimated'].includes(f.status));
  const goal = state.goals.find((g) => g.id === id && ['proposed', 'estimated'].includes(g.status));
  return {
    facts: state.facts.map((f) =>
      f.id === fact?.id
        ? { ...f, status: accept ? 'confirmed' : 'discarded' }
        : accept && fact && f.field === fact.field && f.status === 'confirmed'
          ? { ...f, status: 'superseded' }
          : f,
    ),
    goals: state.goals.map((g) =>
      g.id === goal?.id
        ? { ...g, status: accept ? 'confirmed' : 'discarded' }
        : accept &&
            goal &&
            g.kind === goal.kind &&
            (g.kind !== 'custom' || g.name.toLowerCase() === goal.name.toLowerCase()) &&
            g.status === 'confirmed'
          ? { ...g, status: 'superseded' }
          : g,
    ),
  };
}
/**
 * Finds model-quoted evidence in the user's message, tolerating only curly/straight quote
 * differences. Returns the user's ORIGINAL text so stored evidence stays an exact quote.
 */
export function matchEvidence(message: string, evidence: string): string | null {
  const flat = (t: string) =>
    t.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"');
  if (!evidence.trim()) return null;
  const at = flat(message).indexOf(flat(evidence));
  return at < 0 ? null : message.slice(at, at + evidence.length);
}
export function confirmed(state: IntakeState) {
  return Object.fromEntries(
    state.facts.filter((f) => f.status === 'confirmed').map((f) => [f.field, f.value]),
  ) as Partial<Record<Field, number | string>>;
}
export function formatFact(f: Pick<Fact, 'field' | 'value'>) {
  if (typeof f.value === 'string') return f.value;
  if (f.field.endsWith('Cents'))
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 2,
    }).format(f.value / 100);
  return `${f.value}${f.field === 'debtRatePercent' ? '%' : f.field === 'emergencyTargetMonths' ? ' months' : ''}`;
}
