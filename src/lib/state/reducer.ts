import { actionSchema, type Action } from '@/lib/actions/contracts';
import {
  ReportRejected,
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
  type FactField,
  type Period,
} from '@/lib/profile/facts';
import { goalSchema, type Goal } from '@/lib/profile/goals';
import { scenarioSchema, type Scenario } from '@/lib/scenarios/contracts';
import { emptyAppState, type AppState, type AuditEvent } from './contracts';
import { DEMO_PLAN_MONTH, snapshotOf } from './derive';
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
  | { type: 'consent'; fictionalOnly: boolean; provider: boolean }
  | { type: 'loadDemo' }
  | { type: 'recordManual'; entries: ManualEntry[] }
  | { type: 'proposeFacts'; facts: ProposedFact[] }
  | { type: 'confirmFacts'; ids: string[] }
  | { type: 'discardFacts'; ids: string[] }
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
  | { type: 'reportContribution'; id: string; amountCents: number }
  | { type: 'clear' };

export interface StoreDeps {
  now: () => Date;
  newId: (prefix: string) => string;
  snapshot: (s: PlanState) => EngineSnapshot;
  planMonth: number;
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
  return { ledger: app.ledger, goals: app.goals, actions: app.actions, progress: app.progress };
}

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
          // The provider opt-in never outlives the fictional-data agreement.
          provider: action.fictionalOnly && action.provider,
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
      const ids: string[] = [];
      for (const e of action.entries) {
        const id = deps.newId('fact');
        ledger = recordManualEntry(ledger, { id, estimated: false, ...e }, now);
        ids.push(id);
      }
      return withEvents(
        { ...app, ledger },
        ids.map((id) => event(deps, 'fact_confirmed', id)),
      );
    }
    case 'proposeFacts': {
      let ledger = app.ledger;
      // Anything arriving from conversation is provisional until the person confirms it.
      for (const f of action.facts) ledger = proposeFact(ledger, f, now);
      return withEvents(
        { ...app, ledger },
        action.facts.map((f) => event(deps, 'fact_proposed', f.id)),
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
      const exists = app.goals.some((g) => g.id === goal.id);
      return {
        ...app,
        goals: exists ? app.goals.map((g) => (g.id === goal.id ? goal : g)) : [...app.goals, goal],
      };
    }
    case 'confirmGoals': {
      const at = now.toISOString();
      const goals = app.goals.map((g) => {
        if (!action.ids.includes(g.id)) return g;
        if (g.status !== 'provisional')
          throw new ReportRejected('Only a noted goal can be confirmed.');
        return goalSchema.parse({ ...g, status: 'confirmed', confirmedAt: at });
      });
      return withEvents(
        { ...app, goals },
        action.ids.map((id) => event(deps, 'goal_confirmed', id)),
      );
    }
    case 'discardGoals':
      return {
        ...app,
        goals: app.goals.map((g) =>
          action.ids.includes(g.id) ? { ...g, status: 'discarded' as const } : g,
        ),
      };
    case 'updateGoal': {
      const goals = app.goals.map((g) =>
        g.id === action.id ? goalSchema.parse({ ...g, ...action.patch }) : g,
      );
      return { ...app, goals };
    }
    case 'addTurn': {
      const turn = {
        role: action.role,
        text: action.text,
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
      return { ...app, actions, progress: [] };
    }
    case 'decide': {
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
          ? reportContribution(s, action.id, action.amountCents, reportDeps)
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
      return { ...store, notices: [...store.notices, text] };
    }
  };
}
