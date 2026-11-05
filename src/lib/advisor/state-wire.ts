import { z } from 'zod';
import { actionSchema, progressEntrySchema } from '@/lib/actions/contracts';
import { financialFactSchema, isOpaqueRef } from '@/lib/profile/facts';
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
    /** A monthly amount typed into the options but not chosen yet, so the server shows it too. */
    customAmountCents: z.number().int().positive().max(100_000_000).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    // Every identifier is an opaque reference: it reaches the model as a label, so it may not
    // carry free text, credentials or identifier-shaped values (Codex PR #44 P1).
    for (const value of advisorIds(s))
      if (!isOpaqueRef(value))
        ctx.addIssue({ code: 'custom', message: 'Identifiers must be opaque references' });
    // Nothing in the fictional demo is imported from or verified by a provider. State claiming
    // otherwise is not the app's, exactly as a saved session claiming it is refused on load.
    if (
      s.progress.some((p) => p.provenance === 'provider_verified') ||
      s.ledger.some(
        (f) =>
          f.provenance === 'provider_verified' ||
          f.proposedBy === 'provider' ||
          f.source.kind === 'provider_import',
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Provider-verified records are not accepted' });
  });
export type AdvisorState = z.infer<typeof advisorStateSchema>;

/** Every identifier field in the advisor state. */
function advisorIds(s: AdvisorFields): string[] {
  return [
    ...s.ledger.map((f) => f.id),
    ...s.goals.map((g) => g.id),
    ...s.goalChanges.flatMap((c) => [c.id, c.goalId, ...(c.actionId ? [c.actionId] : [])]),
    ...s.scenarios.flatMap((x) => [
      x.id,
      ...x.levers.order,
      ...Object.keys(x.levers.goalTargetOverrides),
    ]),
    ...(s.selectedScenarioId ? [s.selectedScenarioId] : []),
    ...s.actions.flatMap((a) => [
      a.id,
      ...[a.scenarioId, a.findingId, a.targetBucket].filter((v): v is string => !!v),
      ...a.dependsOn.map((d) => d.actionId),
    ]),
    ...s.progress.flatMap((p) => [p.id, p.actionId, ...(p.factId ? [p.factId] : [])]),
  ];
}
type AdvisorFields = {
  ledger: { id: string }[];
  goals: { id: string }[];
  goalChanges: { id: string; goalId: string; actionId?: string }[];
  scenarios: {
    id: string;
    levers: { order: string[]; goalTargetOverrides: Record<string, number> };
  }[];
  selectedScenarioId?: string;
  actions: {
    id: string;
    scenarioId?: string;
    findingId?: string;
    targetBucket?: string;
    dependsOn: { actionId: string }[];
  }[];
  progress: { id: string; actionId: string; factId?: string }[];
};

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

/**
 * What the browser sends with a turn, or null when it would exceed the budget or fail
 * validation. `customAmountCents` is the amount typed into the options, if any.
 */
export function toAdvisorState(
  app: AppState,
  customAmountCents: number | null = null,
): AdvisorState | null {
  const state = withoutEvidence({
    ledger: app.ledger,
    goals: app.goals,
    goalChanges: app.goalChanges,
    scenarios: app.scenarios,
    ...(app.selectedScenarioId ? { selectedScenarioId: app.selectedScenarioId } : {}),
    actions: app.actions,
    progress: app.progress,
    ...(customAmountCents ? { customAmountCents } : {}),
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
export function advisorRequestBody(
  base: Record<string, unknown>,
  app: AppState,
  customAmountCents: number | null = null,
): string {
  const plain = JSON.stringify(base);
  const advisor = toAdvisorState(app, customAmountCents);
  if (!advisor) return plain;
  const withState = JSON.stringify({ ...base, advisor });
  return new TextEncoder().encode(withState).length <= MAX_REQUEST_BYTES ? withState : plain;
}
