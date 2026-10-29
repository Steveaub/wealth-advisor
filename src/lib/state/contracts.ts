import { z } from 'zod';
import { actionSchema, progressEntrySchema } from '@/lib/actions/contracts';
import { financialFactSchema } from '@/lib/profile/facts';
import { goalSchema } from '@/lib/profile/goals';
import { scenarioSchema } from '@/lib/scenarios/contracts';

export const MAX_STORED_TURNS = 12;

/** Ids and types only; never message text or amounts. */
export const auditEventSchema = z
  .object({
    id: z.string().min(1),
    at: z.iso.datetime({ offset: true }),
    type: z.enum([
      'fact_proposed',
      'fact_confirmed',
      'fact_discarded',
      'goal_confirmed',
      'scenario_selected',
      'action_decided',
      'progress_reported',
      'mode_changed',
      'state_cleared',
    ]),
    refId: z.string().optional(),
  })
  .strict();
export type AuditEvent = z.infer<typeof auditEventSchema>;

/** The single client-side state document, validated on every load (spec §4.7). */
export const appStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    mode: z.literal('demo'),
    ledger: z.array(financialFactSchema).max(500),
    goals: z.array(goalSchema).max(20),
    scenarios: z.array(scenarioSchema).max(10),
    selectedScenarioId: z.string().optional(),
    actions: z.array(actionSchema).max(40),
    progress: z.array(progressEntrySchema).max(500),
    turns: z
      .array(
        z
          .object({
            role: z.enum(['user', 'advisor']),
            text: z.string().max(1800),
            mode: z.enum(['gemini', 'scripted', 'local']).optional(),
          })
          .strict(),
      )
      .max(MAX_STORED_TURNS),
    events: z.array(auditEventSchema).max(1000),
    consent: z
      .object({
        fictionalOnly: z.boolean(),
        provider: z.boolean(),
        at: z.iso.datetime({ offset: true }).optional(),
      })
      .strict(),
  })
  .strict();
export type AppState = z.infer<typeof appStateSchema>;

export interface StateStore {
  load(): AppState | null;
  save(state: AppState): void;
  clear(): void;
}

export const emptyAppState = (): AppState => ({
  schemaVersion: 1,
  mode: 'demo',
  ledger: [],
  goals: [],
  scenarios: [],
  actions: [],
  progress: [],
  turns: [],
  events: [],
  consent: { fictionalOnly: false, provider: false },
});
