import { z } from 'zod';
import {
  factSchema as proposedFactSchema,
  goalSchema as proposedGoalSchema,
  fallbackReasonSchema,
} from '@/lib/intake/contracts';
import { FACT_FIELDS, type FactField } from '@/lib/profile/facts';
import { scenarioSchema } from '@/lib/scenarios/contracts';

const factField = z.enum(FACT_FIELDS as [FactField, ...FactField[]]);

/**
 * One advisor turn. The model proposes (always provisional) and requests typed intents; the client
 * engine computes every figure. `mode` is what actually answered, shown on every bubble.
 */
export const advisorTurnSchema = z
  .object({
    mode: z.enum(['gemini', 'scripted', 'local']),
    /** Set whenever the mode differs from the one requested. */
    fallbackReason: fallbackReasonSchema.optional(),
    reply: z.string().max(1800),
    facts: z.array(proposedFactSchema).max(15),
    goals: z.array(proposedGoalSchema).max(4),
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
  scripted: 'Scripted demo advisor',
  local: 'Local fallback',
};
