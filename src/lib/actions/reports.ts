import type { EngineSnapshot } from '@/lib/finance/snapshot';
import {
  recordManualEntry,
  type FactField,
  type FinancialFact,
  type Period,
} from '@/lib/profile/facts';
import type { GoalChange } from '@/lib/state/contracts';
import type { Goal } from '@/lib/profile/goals';
import { resolveFacts } from '@/lib/profile/resolve';
import {
  actionSchema,
  actionView,
  progressEntrySchema,
  type Action,
  type ProgressEntry,
} from './contracts';
import { INVESTMENTS_BUCKET, RESERVE_BUCKET } from './lifecycle';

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
  goalChanges: GoalChange[];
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

export const DUPLICATE_REPORT = 'That report was already recorded.';

/**
 * "I moved $X": the reserve gets a new confirmed manual fact with provenance
 * 'user_reported_change' (current resolved balance + amount); a goal bucket's saved amount grows
 * and an append-only goal-change record says so. The first contribution also counts as starting
 * the step. `operationId` is fixed by the form before it is submitted: the same id is applied at
 * most once, so a double submission cannot count twice; a new contribution gets a new id.
 */
/**
 * A bucket's current balance as a report would add to it: the confirmed emergency savings or
 * investments, or a goal's saved amount; null when there is none to add to.
 */
export function bucketBalance(
  s: Pick<PlanState, 'ledger' | 'goals'>,
  bucket: string,
): number | null {
  if (bucket === RESERVE_BUCKET || bucket === INVESTMENTS_BUCKET) {
    const field = bucket === RESERVE_BUCKET ? 'emergencySavings' : 'eligibleInvestments';
    const current = resolveFacts(s.ledger).fields[field];
    return current?.state === 'confirmed' && typeof current.value === 'number'
      ? current.value
      : null;
  }
  return s.goals.find((g) => g.id === bucket)?.savedCents ?? null;
}

/** Shown by every report path (the chat's card and the Plan view's form) for a stale report. */
export const BALANCE_CHANGED =
  'That balance changed after this report was started, so nothing was added. If the money isn’t already in your new balance, report it again.';

/** A report that does not name the balance it was prepared for is never applied. */
export const NO_EXPECTED_BALANCE =
  'That report didn’t say which balance it was made for, so nothing was added. Please report it again.';

export function reportContribution(
  s: PlanState,
  id: string,
  amountCents: number,
  deps: ReportDeps,
  operationId: string,
  /**
   * The balance the person saw when they chose to report. If it has changed since ("our
   * emergency savings are now $12,500" was confirmed first), the money may already be in it,
   * so nothing is added. Checked here, in the same step that adds, so no queued click can
   * slip between the check and the change.
   */
  expectedBalanceCents: number | null,
): PlanState {
  // Checked at run time too: an action from persisted or untyped code may omit it.
  if (
    expectedBalanceCents !== null &&
    (typeof expectedBalanceCents !== 'number' || !Number.isSafeInteger(expectedBalanceCents))
  )
    throw new ReportRejected(NO_EXPECTED_BALANCE);
  if (s.progress.some((p) => p.id === operationId)) throw new ReportRejected(DUPLICATE_REPORT);
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind !== 'contribution' || !a.targetBucket)
    throw new ReportRejected('Only contribution steps take an amount.');
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0)
    throw new ReportRejected('Enter an amount above $0.');
  if (bucketBalance(s, a.targetBucket) !== expectedBalanceCents)
    throw new ReportRejected(BALANCE_CHANGED);
  const ahead = isAheadOfPlan(s, a, deps);
  let { ledger, goals, goalChanges } = s;
  let factId: string | undefined;
  if (a.targetBucket === RESERVE_BUCKET || a.targetBucket === INVESTMENTS_BUCKET) {
    // A balance fact: a new confirmed manual fact (current resolved value + amount), labeled as
    // the person's reported change. The ledger is append-only, so earlier values stay on record.
    const field = a.targetBucket === RESERVE_BUCKET ? 'emergencySavings' : 'eligibleInvestments';
    const current = resolveFacts(ledger).fields[field];
    if (current?.state !== 'confirmed' || typeof current.value !== 'number')
      throw new ReportRejected(
        field === 'emergencySavings'
          ? 'Confirm your current emergency cash before reporting a change.'
          : 'Confirm your current investments before reporting a change.',
      );
    factId = `${operationId}fact`;
    ledger = recordManualEntry(
      ledger,
      {
        id: factId,
        field,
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
    goalChanges = [
      ...goalChanges,
      {
        id: `${operationId}goal`,
        goalId: goal.id,
        at: deps.now.toISOString(),
        previousCents: goal.savedCents,
        newCents: savedCents,
        provenance: 'user_reported',
        actionId: a.id,
      },
    ];
  }
  const started = a.startReport ? a : withReport(a, 'startReport', deps);
  return {
    ledger,
    goals,
    goalChanges,
    actions: replace(s, started),
    progress: [
      ...s.progress,
      entry(a, 'contribution', ahead, deps, {
        id: operationId,
        amountCents,
        ...(factId ? { factId } : {}),
      }),
    ],
  };
}

/**
 * Answers an information step: the fact is recorded and confirmed first, and only if that
 * succeeds is the step marked done. Any rejection (wrong field, invalid value) changes nothing.
 */
export function answerInformation(
  s: PlanState,
  id: string,
  value: number | string,
  deps: ReportDeps,
  period?: Period,
): PlanState {
  const a = find(s, id);
  requireAccepted(a);
  if (a.kind !== 'information' || !a.requestedField)
    throw new ReportRejected('This step does not ask for a value.');
  if (a.doneReport) throw new ReportRejected('You already answered this step.');
  const field: FactField = a.requestedField;
  let ledger: FinancialFact[];
  try {
    ledger = recordManualEntry(
      s.ledger,
      { id: deps.newId('fact'), field, value, estimated: false, ...(period ? { period } : {}) },
      deps.now,
    );
  } catch {
    throw new ReportRejected('That value could not be saved; nothing was changed.');
  }
  return reportDone({ ...s, ledger }, id, deps);
}
