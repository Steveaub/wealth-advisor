import { actionSchema, type Action } from '@/lib/actions/contracts';
import {
  ReportRejected,
  answerInformation,
  decideAction,
  reportContribution,
  reportDone,
  reportStarted,
  reportStopped,
  type PlanState,
  type ReportDeps,
} from '@/lib/actions/reports';
import type { AdvisorMode } from '@/lib/advisor/contracts';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import { jordanHomeGoal, jordanLedger } from '@/lib/golden/jordan';
import {
  confirmFact,
  discardFact,
  proposeFact,
  recordManualEntry,
  supersedePending,
  withdrawFact,
  type FactField,
  type FinancialFact,
  redactSensitive,
  type Period,
} from '@/lib/profile/facts';
import { goalSchema, type Goal } from '@/lib/profile/goals';
import { scenarioSchema, type Scenario } from '@/lib/scenarios/contracts';
import { emptyAppState, type AppState, type AuditEvent } from './contracts';
import { activeComparison } from './compare';
import { DEMO_PLAN_MONTH, derive, snapshotOf } from './derive';
import { acceptanceProblem } from './plan-status';
import { minimizeTurns } from './persistence';

/**
 * The typed app store (spec §4.7): one reducer over AppState plus transient notices. Every
 * mutation goes through here, appends an audit event (ids and types only) and keeps the stored
 * document within its schema. A rejected operation leaves state unchanged and adds a notice.
 */
export interface StoreState {
  app: AppState;
  /** Shown to the person, never stored. */
  notices: string[];
  /** False until the saved session (if any) has been loaded; nothing is saved before that. */
  hydrated: boolean;
}

export type ProposedFact = Parameters<typeof proposeFact>[1];
export type ManualEntry = { field: FactField; value: number | string; period?: Period };

export type AppAction =
  | { type: 'hydrate'; state: AppState; notices?: string[] }
  | { type: 'notice'; text: string }
  | { type: 'dismissNotice'; index: number }
  | { type: 'consent'; fictionalOnly: boolean; provider: boolean; openai?: boolean }
  | { type: 'loadDemo' }
  | { type: 'recordManual'; entries: ManualEntry[] }
  | { type: 'proposeFacts'; facts: ProposedFact[] }
  | { type: 'confirmFacts'; ids: string[] }
  | { type: 'discardFacts'; ids: string[] }
  /** Pending notes the person's later words contradict (P1b); never a confirmed fact. */
  | {
      type: 'withdrawFacts';
      withdrawals: { id: string; reason: NonNullable<FinancialFact['withdrawnBecause']> }[];
    }
  | { type: 'proposeGoals'; goals: Goal[] }
  /** A conversation proposal for a new goal or new details of one; always back to review. */
  | { type: 'upsertGoal'; goal: Goal }
  | { type: 'confirmGoals'; ids: string[] }
  | { type: 'discardGoals'; ids: string[] }
  | {
      type: 'updateGoal';
      id: string;
      patch: Partial<Pick<Goal, 'targetCents' | 'savedCents' | 'targetMonth' | 'home'>>;
    }
  | { type: 'addTurn'; role: 'user' | 'advisor'; text: string; mode?: AdvisorMode }
  | { type: 'setScenarios'; scenarios: Scenario[] }
  | { type: 'selectScenario'; id: string }
  | { type: 'proposePlan'; actions: Action[] }
  | { type: 'decide'; id: string; decision: 'accepted' | 'dismissed' }
  | { type: 'reportStarted'; id: string }
  | { type: 'reportStopped'; id: string }
  | { type: 'reportDone'; id: string }
  /** `operationId` is fixed before dispatch; the same id is never applied twice. */
  | {
      type: 'reportContribution';
      id: string;
      amountCents: number;
      operationId: string;
      /**
       * Required: the bucket balance the person saw when the report was prepared (null only
       * when the bucket had none). Missing, malformed or different now means nothing is added.
       */
      expectedBalanceCents: number | null;
    }
  | { type: 'answerInformation'; id: string; value: number | string; period?: Period }
  | { type: 'clear' };

export interface StoreDeps {
  now: () => Date;
  newId: (prefix: string) => string;
  snapshot: (s: PlanState) => EngineSnapshot;
  planMonth: number;
  /** Why a proposed step cannot be accepted now, or null (PR #63); see `currentAcceptance`. */
  acceptance: (app: AppState, stepId: string) => string | null;
}

/**
 * The acceptance check the app uses: the step must be exactly what the chosen option builds
 * from today's confirmed numbers (`acceptanceProblem`), run through the real engine.
 */
export function currentAcceptance(app: AppState, stepId: string): string | null {
  const d = derive(app);
  return acceptanceProblem(app, stepId, activeComparison(app, d), d.findings, d.inputs);
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/** Letters only, so an id can never look like an account number to containsSensitive. */
export function letterId(prefix: string): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => LETTERS[b % 26]).join('')}`;
}

export const defaultDeps: StoreDeps = {
  now: () => new Date(),
  newId: letterId,
  snapshot: (s) => snapshotOf(s).engine,
  planMonth: DEMO_PLAN_MONTH,
  acceptance: currentAcceptance,
};

export const MAX_EVENTS = 1000;
export const CLEARED_NOTICE =
  'Everything on this device was cleared. Messages already processed by Gemini cannot be recalled.';

export function initialStore(): StoreState {
  return { app: emptyAppState(), notices: [], hydrated: false };
}

function event(deps: StoreDeps, type: AuditEvent['type'], refId?: string): AuditEvent {
  return {
    id: deps.newId('event'),
    at: deps.now().toISOString(),
    type,
    ...(refId ? { refId } : {}),
  };
}

function withEvents(app: AppState, events: AuditEvent[]): AppState {
  return { ...app, events: [...app.events, ...events].slice(-MAX_EVENTS) };
}

function planState(app: AppState): PlanState {
  return {
    ledger: app.ledger,
    goals: app.goals,
    actions: app.actions,
    progress: app.progress,
    goalChanges: app.goalChanges,
  };
}

const isActive = (g: Goal) => g.status === 'confirmed' || g.status === 'cash_ready';

function apply(app: AppState, action: AppAction, deps: StoreDeps): AppState {
  const now = deps.now();
  const reportDeps: ReportDeps = {
    now,
    newId: deps.newId,
    snapshot: deps.snapshot,
    planMonth: deps.planMonth,
  };
  switch (action.type) {
    case 'consent':
      return {
        ...app,
        consent: {
          fictionalOnly: action.fictionalOnly,
          // Provider opt-ins never outlive the fictional-data agreement. Each provider has its
          // own: a Gemini opt-in never authorizes OpenAI. An action that does not mention
          // OpenAI keeps the current OpenAI choice.
          provider: action.fictionalOnly && action.provider,
          openai: action.fictionalOnly && (action.openai ?? app.consent.openai ?? false),
          ...(action.fictionalOnly ? { at: now.toISOString() } : {}),
        },
      };
    case 'loadDemo': {
      if (app.ledger.length || app.goals.length)
        throw new ReportRejected('Clear everything before loading the demo household.');
      const goal = jordanHomeGoal(now);
      return withEvents({ ...app, ledger: jordanLedger(now), goals: [goal] }, [
        event(deps, 'goal_confirmed', goal.id),
      ]);
    }
    case 'recordManual': {
      let ledger = app.ledger;
      const earlier = new Set(app.ledger.map((f) => f.id));
      const ids: string[] = [];
      for (const e of action.entries) {
        const id = deps.newId('fact');
        // The person's own typed value also replaces an earlier pending chat note for it (P1b).
        ledger = supersedePending(
          recordManualEntry(ledger, { id, estimated: false, ...e }, now),
          e.field,
          id,
          earlier,
        );
        ids.push(id);
      }
      return withEvents(
        { ...app, ledger },
        ids.map((id) => event(deps, 'fact_confirmed', id)),
      );
    }
    case 'proposeFacts': {
      let ledger = app.ledger;
      const earlier = new Set(app.ledger.map((f) => f.id));
      const added: string[] = [];
      // Anything arriving from conversation is provisional until the person confirms it. A new
      // note replaces the earlier pending note for its field (P1b); the same value said again is
      // not a correction and adds nothing.
      for (const f of action.facts) {
        const repeat = app.ledger.some(
          (x) =>
            x.field === f.field &&
            x.status === 'provisional' &&
            x.value === f.value &&
            x.period === f.period,
        );
        if (repeat) continue;
        ledger = supersedePending(proposeFact(ledger, f, now), f.field, f.id, earlier);
        added.push(f.id);
      }
      return withEvents(
        { ...app, ledger },
        added.map((id) => event(deps, 'fact_proposed', id)),
      );
    }
    case 'withdrawFacts': {
      const ledger = action.withdrawals.reduce(
        (l, w) => withdrawFact(l, w.id, w.reason),
        app.ledger,
      );
      const withdrawn = action.withdrawals.filter(
        (w) => ledger.find((f) => f.id === w.id)?.withdrawnBecause === w.reason,
      );
      return withEvents(
        { ...app, ledger },
        withdrawn.map((w) => event(deps, 'fact_discarded', w.id)),
      );
    }
    case 'confirmFacts': {
      const ledger = action.ids.reduce((l, id) => confirmFact(l, id, now), app.ledger);
      return withEvents(
        { ...app, ledger },
        action.ids.map((id) => event(deps, 'fact_confirmed', id)),
      );
    }
    case 'discardFacts': {
      const ledger = action.ids.reduce((l, id) => discardFact(l, id), app.ledger);
      return withEvents(
        { ...app, ledger },
        action.ids.map((id) => event(deps, 'fact_discarded', id)),
      );
    }
    case 'proposeGoals': {
      const goals = action.goals.map((g) =>
        goalSchema.parse({ ...g, status: 'provisional', confirmedAt: undefined }),
      );
      if (goals.some((g) => app.goals.some((x) => x.id === g.id)))
        throw new ReportRejected('That goal is already noted.');
      return { ...app, goals: [...app.goals, ...goals] };
    }
    case 'upsertGoal': {
      const goal = goalSchema.parse({
        ...action.goal,
        status: 'provisional',
        confirmedAt: undefined,
      });
      const existing = app.goals.find((g) => g.id === goal.id);
      // A change to a confirmed goal is held as a revision; the confirmed goal stays in use.
      if (existing && isActive(existing))
        return {
          ...app,
          goalRevisions: [...app.goalRevisions.filter((r) => r.id !== goal.id), goal],
        };
      return {
        ...app,
        goals: existing
          ? app.goals.map((g) => (g.id === goal.id ? goal : g))
          : [...app.goals, goal],
      };
    }
    case 'confirmGoals': {
      const at = now.toISOString();
      let goalChanges = app.goalChanges;
      const revisions = app.goalRevisions.filter((r) => action.ids.includes(r.id));
      const goals = app.goals.map((g) => {
        if (!action.ids.includes(g.id)) return g;
        const revision = revisions.find((r) => r.id === g.id);
        if (revision) {
          // Contributions reported after the proposal was made keep their saved amount.
          const reportedSince = app.goalChanges.some(
            (c) =>
              c.goalId === g.id && c.provenance === 'user_reported' && c.at > revision.recordedAt,
          );
          const savedCents = reportedSince ? g.savedCents : revision.savedCents;
          if (savedCents !== g.savedCents && savedCents !== null && g.savedCents !== null)
            goalChanges = [
              ...goalChanges,
              {
                id: deps.newId('goalchange'),
                goalId: g.id,
                at,
                previousCents: g.savedCents,
                newCents: savedCents,
                provenance: 'stated',
              },
            ];
          return goalSchema.parse({
            ...revision,
            savedCents,
            priority: g.priority,
            status: 'confirmed',
            confirmedAt: at,
          });
        }
        if (g.status !== 'provisional')
          throw new ReportRejected('Only a noted goal can be confirmed.');
        return goalSchema.parse({ ...g, status: 'confirmed', confirmedAt: at });
      });
      return withEvents(
        {
          ...app,
          goals,
          goalChanges,
          goalRevisions: app.goalRevisions.filter((r) => !action.ids.includes(r.id)),
        },
        action.ids.map((id) => event(deps, 'goal_confirmed', id)),
      );
    }
    case 'discardGoals': {
      // Rejecting a proposed revision drops only the proposal; the confirmed goal is untouched.
      const revised = new Set(app.goalRevisions.map((r) => r.id));
      return {
        ...app,
        goalRevisions: app.goalRevisions.filter((r) => !action.ids.includes(r.id)),
        goals: app.goals.map((g) =>
          action.ids.includes(g.id) && !revised.has(g.id)
            ? { ...g, status: 'discarded' as const }
            : g,
        ),
      };
    }
    case 'updateGoal': {
      // A change from Chat is waiting for review: editing now would make it stale, and
      // confirming it later would silently overwrite this edit. Review it first.
      if (app.goalRevisions.some((r) => r.id === action.id))
        throw new ReportRejected(
          'A change to this goal from Chat is waiting for review. Choose Looks right or Not right first, then edit the goal.',
        );
      let goalChanges = app.goalChanges;
      const goals = app.goals.map((g) => {
        if (g.id !== action.id) return g;
        const next = goalSchema.parse({ ...g, ...action.patch });
        if (
          next.savedCents !== g.savedCents &&
          next.savedCents !== null &&
          g.savedCents !== null &&
          isActive(g)
        )
          goalChanges = [
            ...goalChanges,
            {
              id: deps.newId('goalchange'),
              goalId: g.id,
              at: now.toISOString(),
              previousCents: g.savedCents,
              newCents: next.savedCents,
              provenance: 'stated',
            },
          ];
        return next;
      });
      return { ...app, goals, goalChanges };
    }
    case 'addTurn': {
      // Stored redacted, so a credential typed by mistake never reaches the saved transcript or
      // the history sent with later turns (which the server would otherwise refuse each time).
      const turn = {
        role: action.role,
        text: redactSensitive(action.text),
        ...(action.role === 'advisor' && action.mode ? { mode: action.mode } : {}),
      };
      const previousMode = [...app.turns].reverse().find((t) => t.mode)?.mode;
      const changed = action.mode && previousMode && previousMode !== action.mode;
      return withEvents(
        { ...app, turns: minimizeTurns([...app.turns, turn]) },
        changed ? [event(deps, 'mode_changed')] : [],
      );
    }
    case 'setScenarios':
      return { ...app, scenarios: action.scenarios.map((s) => scenarioSchema.parse(s)) };
    case 'selectScenario':
      if (!app.scenarios.some((s) => s.id === action.id))
        throw new ReportRejected('That scenario is not available.');
      return withEvents({ ...app, selectedScenarioId: action.id }, [
        event(deps, 'scenario_selected', action.id),
      ]);
    case 'proposePlan': {
      // Nothing becomes part of the plan without the person's explicit acceptance.
      const actions = action.actions.map((a) =>
        actionSchema.parse({
          ...a,
          decision: 'proposed',
          startReport: undefined,
          stopReport: undefined,
          doneReport: undefined,
        }),
      );
      // Progress and goal-change records are append-only; a new plan never erases them.
      return { ...app, actions };
    }
    case 'decide': {
      // Accepting is checked here, at the moment of the click, against today's confirmed numbers
      // (PR #63): a step that once fit is never accepted after the numbers moved under it.
      if (action.decision === 'accepted') {
        const problem = deps.acceptance(app, action.id);
        if (problem) throw new ReportRejected(problem);
      }
      const next = decideAction(planState(app), action.id, action.decision, now);
      return withEvents({ ...app, ...next }, [event(deps, 'action_decided', action.id)]);
    }
    case 'reportStarted':
    case 'reportStopped':
    case 'reportDone':
    case 'reportContribution': {
      const s = planState(app);
      const next =
        action.type === 'reportContribution'
          ? reportContribution(
              s,
              action.id,
              action.amountCents,
              reportDeps,
              action.operationId,
              action.expectedBalanceCents,
            )
          : action.type === 'reportStarted'
            ? reportStarted(s, action.id, reportDeps)
            : action.type === 'reportStopped'
              ? reportStopped(s, action.id, reportDeps)
              : reportDone(s, action.id, reportDeps);
      const added = next.progress.slice(s.progress.length);
      return withEvents(
        { ...app, ...next },
        added.map((p) => event(deps, 'progress_reported', p.id)),
      );
    }
    case 'answerInformation': {
      const s = planState(app);
      const next = answerInformation(s, action.id, action.value, reportDeps, action.period);
      const added = next.progress.slice(s.progress.length);
      return withEvents({ ...app, ...next }, [
        ...next.ledger.slice(s.ledger.length).map((f) => event(deps, 'fact_confirmed', f.id)),
        ...added.map((p) => event(deps, 'progress_reported', p.id)),
      ]);
    }
    case 'clear':
      return withEvents(emptyAppState(), [event(deps, 'state_cleared')]);
    case 'hydrate':
    case 'notice':
    case 'dismissNotice':
      return app;
  }
}

export function createAppReducer(deps: StoreDeps = defaultDeps) {
  return function reducer(store: StoreState, action: AppAction): StoreState {
    switch (action.type) {
      case 'hydrate':
        return {
          app: action.state,
          notices: [...store.notices, ...(action.notices ?? [])],
          hydrated: true,
        };
      case 'notice':
        // The same notice is shown once, however often it is raised.
        return store.notices.includes(action.text)
          ? store
          : { ...store, notices: [...store.notices, action.text] };
      case 'dismissNotice':
        return { ...store, notices: store.notices.filter((_, i) => i !== action.index) };
      case 'clear':
        return { ...store, app: apply(store.app, action, deps), notices: [CLEARED_NOTICE] };
    }
    try {
      return { ...store, app: apply(store.app, action, deps) };
    } catch (e) {
      const text =
        e instanceof ReportRejected
          ? e.message
          : 'That change could not be applied; nothing was changed.';
      // "Accept the 3 required steps" can be refused three times for one reason: shown once.
      return store.notices.includes(text) ? store : { ...store, notices: [...store.notices, text] };
    }
  };
}
