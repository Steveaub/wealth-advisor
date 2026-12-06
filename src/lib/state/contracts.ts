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

/**
 * Append-only record of a change to a goal's saved amount. Provenance is derived from these
 * records, so it survives plan rebuilds and reloads; nothing edits or removes one.
 */
export const goalChangeSchema = z
  .object({
    id: z.string().min(1).max(120),
    goalId: z.string().min(1).max(120),
    at: z.iso.datetime({ offset: true }),
    previousCents: z.number().int().nonnegative(),
    newCents: z.number().int().nonnegative(),
    /** 'user_reported': a contribution the person reported (never verified). */
    provenance: z.enum(['user_reported', 'stated']),
    actionId: z.string().optional(),
  })
  .strict();
export type GoalChange = z.infer<typeof goalChangeSchema>;

/** The single client-side state document, validated on every load (spec §4.7). */
export const appStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    mode: z.literal('demo'),
    ledger: z.array(financialFactSchema).max(500),
    goals: z.array(goalSchema).max(20),
    /** Proposed corrections to confirmed goals; the confirmed goal stays active until accepted. */
    goalRevisions: z.array(goalSchema).max(20).default([]),
    goalChanges: z.array(goalChangeSchema).max(500).default([]),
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
            mode: z.enum(['gemini', 'openai', 'scripted', 'local']).optional(),
          })
          .strict(),
      )
      .max(MAX_STORED_TURNS),
    events: z.array(auditEventSchema).max(1000),
    consent: z
      .object({
        fictionalOnly: z.boolean(),
        /** Retired Gemini opt-in: kept so older saved sessions load; always false, never read. */
        provider: z.boolean(),
        /** Separate OpenAI opt-in; absent in sessions saved before it existed, which means no. */
        openai: z.boolean().optional(),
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
  goalRevisions: [],
  goalChanges: [],
  scenarios: [],
  actions: [],
  progress: [],
  turns: [],
  events: [],
  consent: { fictionalOnly: false, provider: false },
});
