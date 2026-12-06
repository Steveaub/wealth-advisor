import { z } from 'zod';
import { fallbackReasonSchema } from '@/lib/intake/contracts';
import { FACT_FIELDS, PERIODS, type FactField } from '@/lib/profile/facts';
import { scenarioSchema } from '@/lib/scenarios/contracts';

const factField = z.enum(FACT_FIELDS as [FactField, ...FactField[]]);
const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Verbatim words from the person's current message; the client re-checks it is a substring. */
const evidence = z.string().min(1).max(280);

/**
 * A proposed fact in the unified profile shape. The client records it with `proposeFact`
 * (always provisional, proposedBy 'ai', source 'conversation'); only the person confirms it.
 */
export const proposedFactSchema = z
  .object({
    id: z.string().min(1).max(120),
    field: factField,
    value: z.union([z.number().finite().nonnegative(), z.string().min(1).max(40)]),
    period: z.enum(PERIODS).optional(),
    estimated: z.boolean(),
    evidence,
    turnId: z.string().min(1).max(80),
  })
  .strict();
export type ProposedFact = z.infer<typeof proposedFactSchema>;

/**
 * A proposed goal or an update to one (same `id`). Only the fields the person mentioned are set;
 * the client merges them into a provisional goal for review.
 */
export const proposedGoalSchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: z.enum(['home', 'education', 'travel', 'vehicle', 'retirement', 'custom']),
    name: z.string().min(1).max(80),
    targetCents: cents.optional(),
    savedCents: cents.optional(),
    /** "In about three years" → 36; the client turns it into a target month from plan start. */
    targetInMonths: z.number().int().min(1).max(600).optional(),
    currentHousingCents: cents.optional(),
    ownerHousingCents: cents.optional(),
    evidence,
    turnId: z.string().min(1).max(80),
  })
  .strict();
export type ProposedGoal = z.infer<typeof proposedGoalSchema>;

/**
 * One advisor turn. The model or script proposes (always provisional) and requests typed intents;
 * the client engine computes every figure. `mode` is what actually answered, shown on every bubble.
 */
export const advisorTurnSchema = z
  .object({
    mode: z.enum(['gemini', 'openai', 'scripted', 'local']),
    /** Set whenever OpenAI was requested but something else answered. ('gemini' stays in `mode` so sessions saved before its retirement load.) */
    fallbackReason: fallbackReasonSchema.optional(),
    reply: z.string().max(1800),
    facts: z.array(proposedFactSchema).max(15),
    goals: z.array(proposedGoalSchema).max(4),
    /**
     * Pending notes this message contradicts (P1b): decided by the app's own checks, never by
     * the model. The browser withdraws only notes that are still pending when the reply lands.
     */
    withdrawals: z
      .array(
        z
          .object({
            factId: z.string().min(1).max(120),
            reason: z.enum(['wrong_bucket', 'unclear_bucket', 'total_not_component']),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    intents: z
      .array(
        z.discriminatedUnion('type', [
          z.object({ type: z.literal('ask'), field: factField }).strict(),
          z.object({ type: z.literal('run_scenario'), scenario: scenarioSchema }).strict(),
          z
            .object({ type: z.literal('compare'), scenarioIds: z.array(z.string()).max(4) })
            .strict(),
          z.object({ type: z.literal('propose_actions'), scenarioId: z.string() }).strict(),
          z
            .object({
              type: z.literal('show'),
              view: z.enum(['today', 'safety', 'freedom', 'goals', 'plan']),
            })
            .strict(),
          z.object({ type: z.literal('explain'), findingId: z.string() }).strict(),
          /** Show the options with a monthly amount the person named (a typed amount). */
          z
            .object({
              type: z.literal('try_amount'),
              monthlyCents: z.number().int().positive().max(100_000_000),
            })
            .strict(),
          /** Ask the person, on a card, to accept a proposed step. Nothing changes until they do. */
          z.object({ type: z.literal('draft_accept'), stepId: z.string().max(120) }).strict(),
          /** Ask the person, on a card, to confirm a contribution they described. */
          z
            .object({
              type: z.literal('draft_report'),
              stepId: z.string().max(120),
              amountCents: z.number().int().positive().max(100_000_000),
            })
            .strict(),
        ]),
      )
      .max(3),
    notice: z.string().max(500),
  })
  .strict();
export type AdvisorTurn = z.infer<typeof advisorTurnSchema>;
export type AdvisorMode = AdvisorTurn['mode'];

export const MODE_LABELS: Record<AdvisorMode, string> = {
  gemini: 'Gemini · AI',
  openai: 'OpenAI · AI',
  scripted: 'Scripted demo advisor',
  local: 'Local fallback',
};

/** Shown once when the source of replies changes, in a sentence rather than a badge label. */
export const MODE_SWITCH_NOTICES: Record<AdvisorMode, string> = {
  gemini: 'Gemini (AI) is answering now.',
  openai: 'OpenAI (AI) is answering now.',
  scripted: 'The scripted demo advisor is answering now. No AI model writes these replies.',
  local: 'The local fallback is answering now. No AI model writes these replies.',
};
