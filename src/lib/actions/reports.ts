import type { EngineSnapshot } from '@/lib/finance/snapshot';
import { recordManualEntry, type FinancialFact } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { resolveFacts } from '@/lib/profile/resolve';
import {
  actionSchema,
  actionView,
  progressEntrySchema,
  type Action,
  type ProgressEntry,
} from './contracts';
import { RESERVE_BUCKET } from './lifecycle';

/**
 * Decisions and reports (spec §4.5). Pure: each returns a new plan state or throws
 * ReportRejected. Dependencies sequence the plan but never block a report; a report is rejected
 * only for an action that is not accepted, or for an invalid amount. Every report is the person's
 * own statement ('user_reported'); nothing here can produce 'simulated' or 'provider_verified'.
 */
export interface PlanState {
  ledger: FinancialFact[];
  goals: Goal[];
  actions: Action[];
  progress: ProgressEntry[];
}

export interface ReportDeps {
  now: Date;
  newId: (prefix: string) => string;
  /** Engine results for a plan state; used to derive readiness at the moment of the report. */
  snapshot: (s: PlanState) => EngineSnapshot;
  planMonth: number;
}

export class ReportRejected extends Error {}

const LEGAL_DECISIONS: Record<Action['decision'], readonly Action['decision'][]> = {
  proposed: ['accepted', 'dismissed'],
  accepted: [],
  dismissed: [],
};

function find(s: PlanState, id: string): Action {
  const a = s.actions.find((x) => x.id === id);
  if (!a) throw new ReportRejected('That step is not in the plan.');
  return a;
}

function replace(s: PlanState, next: Action): Action[] {
  const parsed = actionSchema.parse(next);
  return s.actions.map((a) => (a.id === parsed.id ? parsed : a));
}

/** The person's explicit choice; only proposed → accepted | dismissed is allowed. */
export function decideAction(
  s: PlanState,
  id: string,
  to: 'accepted' | 'dismissed',
  now: Date,
): PlanState {
  const a = find(s, id);
  if (!LEGAL_DECISIONS[a.decision].includes(to))
    throw new ReportRejected(`A ${a.decision} step cannot become ${to}.`);
  const history = [
    ...a.history,
    { at: now.toISOString(), from: a.decision, to, by: 'user' as const },
  ];
  return { ...s, actions: replace(s, { ...a, decision: to, history }) };
}

type ReportKind = 'started' | 'contribution' | 'stopped' | 'done';

function requireAccepted(a: Action) {
  if (a.decision !== 'accepted')
    throw new ReportRejected('Add this step to your plan before reporting on it.');
}

function isAheadOfPlan(s: PlanState, a: Action, deps: ReportDeps): boolean {
  const ctx = { actions: s.actions, engine: deps.snapshot(s), planMonth: deps.planMonth };
  return actionView(a, ctx).readiness === 'waiting';
}

function entry(
  a: Action,
  kind: ReportKind,
  aheadOfPlan: boolean,
  deps: ReportDeps,
  extra: Partial<ProgressEntry> = {},
): ProgressEntry {
  return progressEntrySchema.parse({
    id: deps.newId('progress'),
    actionId: a.id,
    at: deps.now.toISOString(),
    kind,
    provenance: 'user_reported',
    aheadOfPlan,
    ...extra,
  });
}

function withReport(a: Action, key: 'startReport' | 'stopReport' | 'doneReport', deps: ReportDeps) {
  const at = deps.now.toISOString();
  const label = { startReport: 'started', stopReport: 'stopped', doneReport: 'done' }[key];
  return {
    ...a,
    [key]: { at, provenance: 'user_reported' as const },
    history: [...a.history, { at, from: 'reported', to: label, by: 'user' as const }],
  };
}

/** "I've started": a progress entry only; no balance changes. */
export function reportStarted(s: PlanState, id: string, deps: ReportDeps): PlanState {
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind !== 'spending_change' && a.kind !== 'contribution')
    throw new ReportRejected('Only recurring steps are started.');
  if (a.startReport) throw new ReportRejected('You already reported starting this step.');
  const ahead = isAheadOfPlan(s, a, deps);
  return {
    ...s,
    actions: replace(s, withReport(a, 'startReport', deps)),
    progress: [...s.progress, entry(a, 'started', ahead, deps)],
  };
}

export function reportStopped(s: PlanState, id: string, deps: ReportDeps): PlanState {
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind !== 'spending_change' && a.kind !== 'contribution')
    throw new ReportRejected('Only recurring steps can be stopped.');
  const ahead = isAheadOfPlan(s, a, deps);
  return {
    ...s,
    actions: replace(s, withReport(a, 'stopReport', deps)),
    progress: [...s.progress, entry(a, 'stopped', ahead, deps)],
  };
}

/** one_time / information: the person says it is done; spending_change: ended on schedule. */
export function reportDone(s: PlanState, id: string, deps: ReportDeps): PlanState {
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind === 'contribution')
    throw new ReportRejected('A contribution finishes when its bucket reaches the target.');
  const ahead = isAheadOfPlan(s, a, deps);
  return {
    ...s,
    actions: replace(s, withReport(a, 'doneReport', deps)),
    progress: [...s.progress, entry(a, 'done', ahead, deps)],
  };
}

/**
 * "I moved $X": the reserve gets a new confirmed manual fact with provenance
 * 'user_reported_change' (current resolved balance + amount); a goal bucket's saved amount grows.
 * The first contribution also counts as starting the step.
 */
export function reportContribution(
  s: PlanState,
  id: string,
  amountCents: number,
  deps: ReportDeps,
): PlanState {
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind !== 'contribution' || !a.targetBucket)
    throw new ReportRejected('Only contribution steps take an amount.');
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0)
    throw new ReportRejected('Enter an amount above $0.');
  const ahead = isAheadOfPlan(s, a, deps);
  let { ledger, goals } = s;
  let factId: string | undefined;
  if (a.targetBucket === RESERVE_BUCKET) {
    const current = resolveFacts(ledger).fields.emergencySavings;
    if (current?.state !== 'confirmed' || typeof current.value !== 'number')
      throw new ReportRejected('Confirm your current emergency cash before reporting a change.');
    factId = deps.newId('fact');
    ledger = recordManualEntry(
      ledger,
      {
        id: factId,
        field: 'emergencySavings',
        value: current.value + amountCents,
        estimated: false,
        provenance: 'user_reported_change',
        ref: a.id,
      },
      deps.now,
    );
  } else {
    const goal = goals.find((g) => g.id === a.targetBucket);
    if (!goal || goal.savedCents === null)
      throw new ReportRejected('Tell us how much is already saved for this goal first.');
    const savedCents = goal.savedCents + amountCents;
    goals = goals.map((g) => (g.id === goal.id ? { ...g, savedCents } : g));
  }
  const started = a.startReport ? a : withReport(a, 'startReport', deps);
  return {
    ledger,
    goals,
    actions: replace(s, started),
    progress: [
      ...s.progress,
      entry(a, 'contribution', ahead, deps, { amountCents, ...(factId ? { factId } : {}) }),
    ],
  };
}
