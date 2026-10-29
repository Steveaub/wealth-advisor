import { z } from 'zod';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import { FACT_FIELDS, type FactField } from '@/lib/profile/facts';
import { deriveActionView, deriveDependencySatisfied } from './lifecycle';

const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const iso = z.iso.datetime({ offset: true });
const report = z.object({ at: iso, provenance: z.literal('user_reported') }).strict();

export const dependencySchema = z
  .object({
    actionId: z.string().min(1),
    condition: z.enum(['accepted', 'started', 'target_reached', 'done']),
  })
  .strict();
export type Dependency = z.infer<typeof dependencySchema>;

/** Stores only the person's decision and reports; every state is derived (see actionView). */
export const actionSchema = z
  .object({
    id: z.string().min(1).max(80),
    findingId: z.string().optional(),
    scenarioId: z.string().optional(),
    kind: z.enum(['one_time', 'spending_change', 'contribution', 'information']),
    title: z.string().min(1).max(90),
    why: z.string().min(1).max(240),
    /** Monthly amount: spending_change delta or contribution. */
    amountCents: cents.optional(),
    fromMonth: z.number().int().min(1).optional(),
    throughMonth: z.number().int().min(1).optional(),
    /** contribution: 'reserve' or a goal id. */
    targetBucket: z.string().optional(),
    targetCents: cents.optional(),
    /** information: the profile field the person is asked for. */
    requestedField: z.enum(FACT_FIELDS as [FactField, ...FactField[]]).optional(),
    /** Shown unselected; never pre-accepted. */
    optional: z.boolean(),
    dependsOn: z.array(dependencySchema),
    decision: z.enum(['proposed', 'accepted', 'dismissed']),
    startReport: report.optional(),
    stopReport: report.optional(),
    doneReport: report.optional(),
    history: z.array(
      z
        .object({ at: iso, from: z.string(), to: z.string(), by: z.enum(['user', 'system']) })
        .strict(),
    ),
  })
  .strict()
  .superRefine((a, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (a.kind === 'spending_change' && (a.fromMonth === undefined || a.throughMonth === undefined))
      issue('A spending change states its months');
    if (a.kind === 'contribution' && (!a.targetBucket || a.targetCents === undefined))
      issue('A contribution names its bucket and target');
    if (a.dependsOn.some((d) => d.actionId === a.id)) issue('An action cannot depend on itself');
  });
export type Action = z.infer<typeof actionSchema>;

export const progressEntrySchema = z
  .object({
    id: z.string().min(1),
    actionId: z.string().min(1),
    at: iso,
    kind: z.enum(['contribution', 'started', 'stopped', 'done']),
    amountCents: cents.optional(),
    /** 'provider_verified' is reserved; nothing in the demo can produce it. */
    provenance: z.enum(['user_reported', 'simulated', 'provider_verified']),
    factId: z.string().optional(),
    /** Reported while a dependency was not yet satisfied. */
    aheadOfPlan: z.boolean(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if ((p.kind === 'contribution') !== (p.amountCents !== undefined))
      ctx.addIssue({ code: 'custom', message: 'Only contributions carry an amount' });
    if (p.provenance === 'simulated' && p.factId)
      ctx.addIssue({ code: 'custom', message: 'Simulated entries never create facts' });
  });
export type ProgressEntry = z.infer<typeof progressEntrySchema>;

// ---- Derived views (never stored) ----

export type ActionProgress =
  | 'not_started'
  | 'active_reported'
  | 'target_reached_reported'
  | 'ended'
  | 'stopped_early'
  | 'done_reported';
export type ActionReadiness = 'ready' | 'waiting';

export interface ActionView {
  decision: Action['decision'];
  /** null unless accepted. */
  progress: ActionProgress | null;
  /** null unless accepted. */
  readiness: ActionReadiness | null;
  group: 'next_up' | 'waiting' | 'done' | 'not_in_plan';
  aheadOfPlan: boolean;
}

export interface PlanContext {
  actions: readonly Action[];
  engine: EngineSnapshot;
  planMonth: number;
}

/** Derived on every render from the record, the engine and the plan month (spec §4.5). */
export function actionView(a: Action, ctx: PlanContext): ActionView {
  return deriveActionView(a, ctx);
}

/** True only when the prerequisite is itself ready and its progress meets the condition. */
export function dependencySatisfied(d: Dependency, ctx: PlanContext): boolean {
  return deriveDependencySatisfied(d, ctx);
}
