import { z } from 'zod';
import { actionSchema, progressEntrySchema } from '@/lib/actions/contracts';
import { financialFactSchema } from '@/lib/profile/facts';
import { goalSchema } from '@/lib/profile/goals';
import { scenarioSchema } from '@/lib/scenarios/contracts';
import { goalChangeSchema, type AppState } from '@/lib/state/contracts';

/**
 * The part of the person's state the server needs to rebuild the engine view for a turn:
 * facts, goals, options and the plan, validated with the same schemas the app stores them with.
 * Evidence quotes are never sent: the engine does not use them, so they stay in the browser.
 */
export const advisorStateSchema = z
  .object({
    ledger: z.array(financialFactSchema).max(150),
    goals: z.array(goalSchema).max(20),
    goalChanges: z.array(goalChangeSchema).max(150),
    scenarios: z.array(scenarioSchema).max(10),
    selectedScenarioId: z.string().max(80).optional(),
    actions: z.array(actionSchema).max(40),
    progress: z.array(progressEntrySchema).max(150),
  })
  .strict();
export type AdvisorState = z.infer<typeof advisorStateSchema>;

/**
 * Serialized size budget, well inside the request limit together with the message, history and
 * intake notes. A longer session sends no engine context rather than failing the turn; the
 * advisor then answers from the intake notes alone, as before.
 */
export const ADVISOR_STATE_BUDGET = 20_000;

/** Removes evidence quotes, which the engine never reads. */
export function withoutEvidence(s: AdvisorState): AdvisorState {
  return {
    ...s,
    ledger: s.ledger.map(({ evidence: _evidence, ...f }) => f),
    goals: s.goals.map(({ evidence: _evidence, ...g }) => g),
  };
}

/** What the browser sends with a turn, or null when it would exceed the budget. */
export function toAdvisorState(app: AppState): AdvisorState | null {
  const state = withoutEvidence({
    ledger: app.ledger,
    goals: app.goals,
    goalChanges: app.goalChanges,
    scenarios: app.scenarios,
    ...(app.selectedScenarioId ? { selectedScenarioId: app.selectedScenarioId } : {}),
    actions: app.actions,
    progress: app.progress,
  });
  const parsed = advisorStateSchema.safeParse(state);
  if (!parsed.success || JSON.stringify(parsed.data).length > ADVISOR_STATE_BUDGET) return null;
  return parsed.data;
}

/** The advisor and intake routes reject larger bodies (and read no further than this). */
export const MAX_REQUEST_BYTES = 48_000;

/**
 * The JSON body for an advisor turn: the base request plus the advisor state when the whole
 * body still fits the route's limit. If it would not fit, the state is left out and the turn
 * proceeds without the engine context, rather than failing.
 */
export function advisorRequestBody(base: Record<string, unknown>, app: AppState): string {
  const plain = JSON.stringify(base);
  const advisor = toAdvisorState(app);
  if (!advisor) return plain;
  const withState = JSON.stringify({ ...base, advisor });
  return new TextEncoder().encode(withState).length <= MAX_REQUEST_BYTES ? withState : plain;
}
