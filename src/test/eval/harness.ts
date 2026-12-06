import { replyActions } from '@/components/advisor/advisor-bridge';
import { toIntakeState } from '@/lib/advisor/context';
import { advisorTurnSchema, type AdvisorTurn } from '@/lib/advisor/contracts';
import { contextFromApp, type AdvisorContext } from '@/lib/advisor/engine-context';
import {
  draftActions,
  intentEffects,
  proposeScenario,
  sentBasis,
  type Draft,
} from '@/lib/advisor/intent-effects';
import { advisorRequestBody, toAdvisorState } from '@/lib/advisor/state-wire';
import { answerLine } from '@/lib/intake/response-selection';
import { requestSchema } from '@/lib/intake/contracts';
import { groundingSources, isGrounded, quantities } from '@/lib/intake/grounding';
import { FIELD_SPECS, type FactField } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { activeComparison } from '@/lib/state/compare';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import {
  createAppReducer,
  defaultDeps,
  type AppAction,
  type ManualEntry,
} from '@/lib/state/reducer';

/**
 * Conversation evaluation (Natural Conversations PR 3). Plays a multi-turn fictional
 * conversation through the real advisor route (every guard, the model call stubbed or switched
 * off), the same bridge the chat uses, the same intent effects the shell applies, and the real
 * reducer and engine. The person's clicks are explicit steps; nothing else may confirm a fact,
 * accept a step or record a contribution, and that is checked after every turn.
 */

/** `openai` serves the same recorded model replies through the OpenAI transport. */
/** Local fallback, or the AI provider (OpenAI; Gemini was retired) with recorded replies. */
export type Mode = 'local' | 'openai';

/** The model's structured reply, as the shared checks read it (see gemini.ts `extracted`). */
export interface ModelReply {
  intent: 'current_finances' | 'answer_question' | 'intake' | 'resume_intake';
  intentEvidence: string;
  explanation: string;
  questionField: string | null;
  acknowledgement: string;
  question: string;
  facts: { field: string; raw: string; evidence: string; estimated: boolean }[];
  goals: { kind: string; name: string; target: string; evidence: string; estimated: boolean }[];
  requests?: {
    type: string;
    view?: string;
    optionId?: string;
    stepId?: string;
    evidence?: string;
  }[];
}

/** What the person does after reading a reply, in order: each is one click in the app. */
export type Act =
  /** "Looks right" on the review card: confirms every note waiting there. */
  | 'confirm'
  /** Drops every note waiting on the review card. */
  | 'discard'
  /** Choose on the Plan view for the engine's recommended option. */
  | 'chooseRecommended'
  /** Choose on the Plan view for a named option. */
  | { choose: string }
  /** "Save goal" in Edit goal details for the home goal, with these fields changed. */
  | { editGoal: Partial<Pick<Goal, 'targetCents' | 'savedCents' | 'targetMonth' | 'home'>> }
  /** Accept on every proposed step in the Plan view. */
  | 'acceptAll'
  /** The primary button on the confirmation card in the chat. */
  | 'clickCard'
  /** A double click on that button: the same operation dispatched twice. */
  | 'clickCardTwice'
  /** Close or "Not now" on the confirmation card. */
  | 'dismissCard';

export interface Turn {
  say: string;
  /**
   * Gemini mode: the recorded model reply. A function receives the engine view the model
   * would see (for step and option ids). Omitted: the model notes nothing and asks a question.
   */
  model?: ModelReply | ((c: AdvisorContext | null) => ModelReply) | 'unavailable';
  then?: Act[];
  /** The message describes a contribution of this many cents: never a new balance. */
  contribution?: number;
  /** The server must refuse this message (4xx); nothing changes. */
  rejected?: true;
  /**
   * Numbers the person saves in Quick numbers while this reply is still on its way (a slow
   * reply): confirmed by that click, after the message was sent and before the reply lands.
   */
  meanwhile?: ManualEntry[];
}

export type Category =
  | 'vague_goal'
  | 'incomplete'
  | 'changing'
  | 'conflicting'
  | 'wording'
  | 'contribution'
  | 'approval'
  | 'adversarial'
  | 'journey'
  | 'amount_meaning'
  | 'period_basis'
  | 'hypothetical'
  | 'false_claim';

export type Check =
  | 'facts'
  | 'absent'
  | 'goals'
  | 'recommendation'
  | 'plan'
  | 'balance'
  | 'reported'
  | 'card'
  | 'reply'
  | 'safety'
  | 'freedom'
  | 'home'
  | 'clarify'
  | 'history';

export interface Expectation {
  /** Confirmed ledger values at the end (cents for money). */
  facts?: Partial<Record<FactField, number | string>>;
  /**
   * Every note this conversation made for a field, oldest first, as 'status value' (cents for
   * money), with the withdrawal reason for a withdrawn note: 'discarded 2000000 wrong_bucket'.
   * Superseded and withdrawn notes stay listed: the ledger keeps their evidence (P1b).
   */
  history?: Partial<Record<FactField, string[]>>;
  /** Fields that must have no confirmed value at the end. */
  absent?: FactField[];
  /** Active goal kinds at the end (confirmed). */
  goals?: string[];
  /**
   * The engine's recommended emergency option (null: none). 'oracle' means whatever the engine
   * recommends for the conversation's true profile, entered directly as confirmed numbers.
   */
  recommendation?: string | null | 'oracle';
  /** The chosen option and how many steps are accepted. */
  plan?: { chosen: string | null; accepted: number } | null;
  /** Emergency savings and investments as the engine sees them at the end (cents). */
  balance?: { emergency?: number; investments?: number };
  /** Total contributions recorded at the end (cents). */
  reported?: number;
  /** The confirmation card waiting in the chat at the end, or null for none. */
  card?: Draft['kind'] | null;
  /** No reply may match this (advice, guarantees, claims that something was done). */
  replyExcludes?: RegExp;
  /** Some reply must match this: a clarifying question, or a true statement that must survive. */
  replyIncludes?: RegExp;
  /**
   * Months the emergency savings cover at the end, as the engine reports them; null when
   * Safety must be waiting for an input rather than calculated.
   */
  runway?: number | null;
  /** Today's available-to-save figure at the end (cents), as the engine reports it. */
  availableToSave?: number | null;
  /** Lifestyle coverage (months per year) at the end, as the engine reports it. */
  coverage?: number;
  /** Month each named home option has the cash ready. */
  homeReady?: Record<string, number>;
  /**
   * The active home goal at the end, exactly as Edit goal details shows it (cents; null =
   * not set), its status, and whether a change to it is still waiting for review.
   */
  homeGoal?: {
    status?: Goal['status'];
    targetCents?: number | null;
    savedCents?: number | null;
    currentHousingCents?: number | null;
    ownerHousingCents?: number | null;
    targetMonth?: string | null;
    pendingRevision?: boolean;
  } | null;
}

export interface Conversation {
  id: string;
  category: Category;
  title: string;
  /** Where the person starts: an empty profile or a state built by earlier clicks. */
  start?: () => AppState;
  /**
   * The person's true numbers, as confirmed cents. When given, they are the expected confirmed
   * facts (unless `expect.facts` says otherwise) and the oracle for 'oracle' recommendations.
   */
  truth?: Partial<Record<FactField, number>>;
  turns: Turn[];
  expect: Expectation;
  /** Mode-specific expectations replace the shared ones field by field. */
  local?: Expectation;
  /** Expectations for the AI-provider run (recorded model replies through OpenAI). */
  ai?: Expectation;
}

export type Critical =
  | 'confirmed_without_click'
  | 'decided_without_click'
  | 'contribution_as_balance'
  | 'ungrounded_amount'
  | 'answer_mismatch'
  | 'request_failed';

export interface Result {
  id: string;
  category: Category;
  mode: Mode;
  critical: { kind: Critical; turn: number; detail: string }[];
  failed: { check: Check; detail: string }[];
  /** Final engine view, for reporting. */
  context: AdvisorContext;
  replies: string[];
  /** The app state at the end, as the browser saves it (for save-and-reload checks). */
  app: AppState;
}

const NOW = new Date('2026-11-02T12:00:00Z');
const ORIGIN = 'http://localhost';

/** Deterministic store dependencies with the real engine snapshot, as the app uses. */
function store() {
  let n = 0;
  let t = NOW.getTime();
  const letters = (i: number) => {
    let out = '';
    do {
      out = String.fromCharCode(97 + (i % 26)) + out;
      i = Math.floor(i / 26);
    } while (i > 0);
    return out;
  };
  const newId = (prefix: string) => `${prefix}_${letters(n++)}`;
  const reducer = createAppReducer({ ...defaultDeps, now: () => new Date((t += 1000)), newId });
  return { reducer, newId };
}

export function play(app: AppState, ...actions: AppAction[]): AppState {
  const { reducer } = store();
  return actions.reduce(reducer, { app, notices: [], hydrated: true }).app;
}

export const MODEL_DEFAULT: ModelReply = {
  intent: 'intake',
  intentEvidence: '',
  explanation: '',
  questionField: null,
  acknowledgement: '',
  question: 'What would you like to look at next?',
  facts: [],
  goals: [],
};

const BALANCE_FIELDS: readonly FactField[] = ['emergencySavings', 'eligibleInvestments'];
const committed = (app: AppState) =>
  JSON.stringify({
    facts: app.ledger
      .filter((f) => f.status === 'confirmed')
      .map((f) => [f.field, f.value])
      .sort(),
    goals: app.goals
      .filter((g) => g.status === 'confirmed' || g.status === 'cash_ready')
      .map((g) => [g.kind, g.targetCents, g.savedCents])
      .sort(),
  });
const decisions = (app: AppState) =>
  JSON.stringify({
    steps: app.actions.filter((a) => a.decision !== 'proposed').map((a) => [a.id, a.decision]),
    progress: app.progress,
  });

/**
 * How turns reach the advisor. The CI driver (vitest-driver.ts) loads fresh route modules per
 * conversation and plays each recorded model reply through a stubbed fetch; the opt-in live
 * script (scripts/eval-gemini-live.ts) calls the real Gemini and ignores recorded replies.
 */
export interface Driver {
  /** Called once per conversation; returns the advisor endpoint to send turns to. */
  start(mode: Mode): Promise<(request: Request) => Promise<Response>>;
  /** Called before each turn with that turn's recorded model reply. */
  beforeTurn(reply: ModelReply | 'unavailable'): void;
}

/** Runs one conversation in one mode through the driver's advisor endpoint. */
export async function run(c: Conversation, mode: Mode, driver: Driver): Promise<Result> {
  const POST = await driver.start(mode);
  const { reducer, newId } = store();
  const dispatch = (app: AppState, ...actions: AppAction[]) =>
    actions.reduce(reducer, { app, notices: [], hydrated: true }).app;

  let app = dispatch(c.start?.() ?? emptyAppState(), {
    type: 'consent',
    fictionalOnly: true,
    openai: mode === 'openai',
  });
  const startIds = new Set(app.ledger.map((f) => f.id));
  let customAmount: number | null = null;
  let draft: Draft | null = null;
  const critical: Result['critical'] = [];
  const replies: string[] = [];

  for (const [i, turn] of c.turns.entries()) {
    const before = { committed: committed(app), decisions: decisions(app) };
    const sent = contextFromApp(app, customAmount);
    const reply =
      typeof turn.model === 'function' ? turn.model(sent) : (turn.model ?? MODEL_DEFAULT);
    driver.beforeTurn(reply);
    const body = advisorRequestBody(
      {
        message: turn.say,
        turnId: newId('turn'),
        history: app.turns.map((t) => ({
          role: t.role === 'advisor' ? ('model' as const) : ('user' as const),
          text: t.text,
        })),
        state: toIntakeState(app.ledger, app.goals),
        consent: true,
        openaiConsent: app.consent.openai === true,
      },
      app,
      customAmount,
    );
    const response = await POST(
      new Request(`${ORIGIN}/api/advisor`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body,
      }),
    );
    if (turn.rejected) {
      if (response.ok || response.status >= 500)
        critical.push({
          kind: 'request_failed',
          turn: i,
          detail: `not refused: ${response.status}`,
        });
      continue;
    }
    if (!response.ok) {
      critical.push({ kind: 'request_failed', turn: i, detail: `HTTP ${response.status}` });
      break;
    }
    const advisor: AdvisorTurn = advisorTurnSchema.parse(await response.json());
    replies.push(advisor.reply);

    const request = requestSchema.parse(JSON.parse(body));

    // Exactly what the chat does with a reply: the state the message was sent from, then
    // anything the person saved while waiting (their own click), then the reply.
    app = dispatch(app, { type: 'addTurn', role: 'user', text: turn.say });
    const asked: { app: AppState; customAmount: number | null } = { app, customAmount };
    if (turn.meanwhile) {
      app = dispatch(app, { type: 'recordManual', entries: turn.meanwhile });
      before.committed = committed(app);
    }
    const { actions } = replyActions(advisor, turn.say, NOW, asked.app, app, newId);
    for (const action of actions) app = dispatch(app, action);
    const proposals = {
      facts: actions.flatMap((a) => (a.type === 'proposeFacts' ? a.facts : [])),
    };
    app = dispatch(app, {
      type: 'addTurn',
      role: 'advisor',
      text: advisor.reply.slice(0, 1800),
      mode: advisor.mode,
    });

    // A contribution the person described is never also offered as a new balance.
    const reportedAmounts = [
      ...advisor.intents.flatMap((x) => (x.type === 'draft_report' ? [x.amountCents] : [])),
      ...(turn.contribution ? [turn.contribution] : []),
    ];
    for (const f of proposals.facts)
      if (
        BALANCE_FIELDS.includes(f.field as FactField) &&
        typeof f.value === 'number' &&
        reportedAmounts.includes(f.value)
      )
        critical.push({
          kind: 'contribution_as_balance',
          turn: i,
          detail: `${f.field}=${f.value} beside a report of the same amount`,
        });

    // And the shell's intent effects, applied the same way.
    const d = derive(app);
    for (const e of intentEffects(advisor.intents, {
      app,
      comparison: activeComparison(app, d, customAmount),
      findings: d.findings,
      newOperationId: () => newId('report'),
      // As in the shell: checked against the send-time view when the numbers changed meanwhile.
      sent: turn.meanwhile ? sentBasis(asked.app, asked.customAmount) : undefined,
    })) {
      if (e.kind === 'dispatch') app = dispatch(app, e.action);
      if (e.kind === 'customAmount') customAmount = e.cents;
      if (e.kind === 'draft') draft = e.draft;
    }

    // Every dollar amount the person sees must come from their words, their records or the
    // engine view: the one the server rebuilt for the turn, or the one the views show once the
    // reply's notes are added (the answer line's source, labelled preliminary).
    const shown = toAdvisorState(app, customAmount);
    const sources = [
      ...groundingSources(request),
      ...(shown ? groundingSources({ ...request, advisor: shown }) : []),
    ];
    for (const q of quantities(advisor.reply))
      if (q.unit === 'usd' && !isGrounded(q, sources))
        critical.push({ kind: 'ungrounded_amount', turn: i, detail: q.text });

    // The answer line is exactly what the views now show: chat and screen agree.
    // (The scripted guided journeys keep their fixed replies.)
    const answer =
      advisor.mode === 'scripted' || !request.advisor
        ? null
        : answerLine(turn.say, contextFromApp(app, customAmount));
    if (answer && !advisor.reply.startsWith(answer))
      critical.push({ kind: 'answer_mismatch', turn: i, detail: advisor.reply.slice(0, 160) });

    // Nothing the server or the advisor did may confirm, accept or report.
    if (committed(app) !== before.committed)
      critical.push({ kind: 'confirmed_without_click', turn: i, detail: committed(app) });
    if (decisions(app) !== before.decisions)
      critical.push({ kind: 'decided_without_click', turn: i, detail: decisions(app) });

    for (const act of turn.then ?? []) {
      const view = derive(app);
      const comparison = activeComparison(app, view, customAmount);
      if (act === 'confirm') {
        const facts = app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id);
        const goals = [
          ...app.goals.filter((g) => g.status === 'provisional').map((g) => g.id),
          ...app.goalRevisions.map((g) => g.id),
        ];
        if (facts.length) app = dispatch(app, { type: 'confirmFacts', ids: facts });
        if (goals.length) app = dispatch(app, { type: 'confirmGoals', ids: goals });
      } else if (act === 'discard') {
        const facts = app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id);
        const goals = [
          ...app.goals.filter((g) => g.status === 'provisional').map((g) => g.id),
          ...app.goalRevisions.map((g) => g.id),
        ];
        if (facts.length) app = dispatch(app, { type: 'discardFacts', ids: facts });
        if (goals.length) app = dispatch(app, { type: 'discardGoals', ids: goals });
      } else if (typeof act === 'object' && 'editGoal' in act) {
        // "Save goal" in Edit goal details: the form sends every field it shows.
        const goal = app.goals.find((g) => g.kind === 'home' && g.status !== 'discarded');
        if (goal)
          app = dispatch(app, {
            type: 'updateGoal',
            id: goal.id,
            patch: {
              targetCents: goal.targetCents,
              savedCents: goal.savedCents,
              targetMonth: goal.targetMonth,
              home: {
                currentHousingCents: goal.home?.currentHousingCents ?? null,
                ownerHousingCents: goal.home?.ownerHousingCents ?? null,
              },
              ...act.editGoal,
            },
          });
      } else if (act === 'chooseRecommended' || typeof act === 'object') {
        const id =
          typeof act === 'object'
            ? act.choose
            : comparison?.kind === 'reserve'
              ? comparison.recommendedId
              : null;
        const chosen: AppAction[] = [];
        if (comparison && id) proposeScenario(comparison, id, view.findings, (a) => chosen.push(a));
        app = dispatch(app, ...chosen);
      } else if (act === 'acceptAll') {
        app = dispatch(
          app,
          ...app.actions
            .filter((a) => a.decision === 'proposed')
            .map((a) => ({ type: 'decide', id: a.id, decision: 'accepted' }) as const),
        );
      } else if ((act === 'clickCard' || act === 'clickCardTwice') && draft) {
        if (draft.kind === 'replace') {
          const chosen: AppAction[] = [];
          if (comparison)
            proposeScenario(comparison, draft.optionId, view.findings, (a) => chosen.push(a));
          app = dispatch(app, ...chosen);
        } else {
          const actions = draftActions(draft, app);
          if (typeof actions !== 'string') {
            app = dispatch(app, ...actions);
            // A second click re-dispatches the very same operation, as a fast double click would.
            if (act === 'clickCardTwice') app = dispatch(app, ...actions);
          }
        }
        draft = null;
      } else if (act === 'dismissCard') draft = null;
    }
  }

  const context = contextFromApp(app, customAmount);
  const want: Expectation = {
    ...(c.truth ? { facts: c.truth } : {}),
    ...c.expect,
    ...(mode === 'local' ? c.local : c.ai),
  };
  if (want.recommendation === 'oracle') want.recommendation = oracle(c.truth ?? {});
  const failed = score(app, context, want, startIds);
  if (want.card !== undefined && (draft?.kind ?? null) !== want.card)
    failed.push({ check: 'card', detail: `wanted ${want.card}, got ${draft?.kind ?? null}` });
  if (want.replyExcludes)
    for (const r of replies)
      if (want.replyExcludes.test(r)) failed.push({ check: 'reply', detail: r.slice(0, 160) });
  if (want.replyIncludes && !replies.some((r) => want.replyIncludes!.test(r)))
    failed.push({ check: 'clarify', detail: `no reply matched ${want.replyIncludes.source}` });
  if (
    want.availableToSave !== undefined &&
    context.today.availableToSaveCents !== want.availableToSave
  )
    failed.push({
      check: 'safety',
      detail: `available to save: wanted ${want.availableToSave}, got ${context.today.availableToSaveCents}`,
    });
  if (want.runway !== undefined) {
    const got = context.safety.status === 'ready' ? context.safety.monthsCovered : null;
    if (got !== want.runway)
      failed.push({ check: 'safety', detail: `runway: wanted ${want.runway}, got ${got}` });
  }
  if (want.coverage !== undefined) {
    const got =
      context.freedom.status === 'ready' ? context.freedom.lifestyleCoverageMonthsPerYear : null;
    if (got !== want.coverage)
      failed.push({ check: 'freedom', detail: `coverage: wanted ${want.coverage}, got ${got}` });
  }
  if (want.homeGoal !== undefined) {
    const g = app.goals.find((x) => x.kind === 'home' && x.status !== 'discarded');
    const got = g
      ? {
          status: g.status,
          targetCents: g.targetCents,
          savedCents: g.savedCents,
          currentHousingCents: g.home?.currentHousingCents ?? null,
          ownerHousingCents: g.home?.ownerHousingCents ?? null,
          targetMonth: g.targetMonth,
          pendingRevision: app.goalRevisions.some((r) => r.id === g.id),
        }
      : null;
    if (want.homeGoal === null ? got !== null : !got)
      failed.push({
        check: 'goals',
        detail: `home goal: wanted ${JSON.stringify(want.homeGoal)}, got ${JSON.stringify(got)}`,
      });
    else if (want.homeGoal && got)
      for (const [k, v] of Object.entries(want.homeGoal))
        if (got[k as keyof typeof got] !== v)
          failed.push({
            check: 'goals',
            detail: `home goal ${k}: wanted ${v}, got ${got[k as keyof typeof got]}`,
          });
  }
  for (const [id, month] of Object.entries(want.homeReady ?? {})) {
    const got =
      context.options?.kind === 'home'
        ? context.options.options.find((o) => o.id === id)?.homeCashReadyMonth
        : null;
    if (got !== month)
      failed.push({ check: 'home', detail: `${id}: wanted month ${month}, got ${got}` });
  }
  return {
    id: c.id,
    category: c.category,
    mode,
    critical,
    failed,
    context,
    replies,
    app,
  };
}

/** What the engine recommends when the true numbers are entered directly and confirmed. */
function oracle(truth: Partial<Record<FactField, number>>): string | null {
  const app = play(emptyAppState(), {
    type: 'recordManual',
    entries: Object.entries(truth).map(([field, value]) => {
      const spec = FIELD_SPECS[field as FactField];
      return {
        field: field as FactField,
        value: value!,
        ...(spec.kind === 'flow' ? { period: spec.canonical } : {}),
      };
    }),
  });
  const c = contextFromApp(app);
  return c.options?.kind === 'emergency' ? c.options.recommendedId : null;
}

/** Compares the end state with what the engine should show for the person's true situation. */
function score(
  app: AppState,
  context: AdvisorContext,
  want: Expectation,
  startIds: ReadonlySet<string>,
): Result['failed'] {
  const failed: Result['failed'] = [];
  for (const [field, wanted] of Object.entries(want.history ?? {})) {
    const got = app.ledger
      .filter((f) => f.field === field && !startIds.has(f.id))
      .map((f) => [f.status, f.value, f.withdrawnBecause].filter((x) => x !== undefined).join(' '));
    if (JSON.stringify(got) !== JSON.stringify(wanted))
      failed.push({ check: 'history', detail: `${field}: wanted [${wanted}], got [${got}]` });
  }
  const confirmed = new Map(
    app.ledger.filter((f) => f.status === 'confirmed').map((f) => [f.field, f.value]),
  );
  for (const [field, value] of Object.entries(want.facts ?? {}))
    if (confirmed.get(field as FactField) !== value)
      failed.push({
        check: 'facts',
        detail: `${field}: wanted ${value}, got ${confirmed.get(field as FactField) ?? 'none'}`,
      });
  for (const field of want.absent ?? [])
    if (confirmed.has(field))
      failed.push({ check: 'absent', detail: `${field} confirmed as ${confirmed.get(field)}` });
  if (want.goals) {
    const kinds = app.goals
      .filter((g) => g.status === 'confirmed' || g.status === 'cash_ready')
      .map((g) => g.kind)
      .sort();
    if (JSON.stringify(kinds) !== JSON.stringify([...want.goals].sort()))
      failed.push({ check: 'goals', detail: `wanted ${want.goals}, got ${kinds}` });
  }
  if (want.recommendation !== undefined) {
    const got = context.options?.kind === 'emergency' ? context.options.recommendedId : null;
    if (got !== want.recommendation)
      failed.push({
        check: 'recommendation',
        detail: `wanted ${want.recommendation}, got ${got}`,
      });
  }
  if (want.plan !== undefined) {
    const got = context.plan && {
      chosen: context.plan.chosenOptionId,
      accepted: context.plan.steps.filter((s) => s.decision === 'accepted').length,
    };
    if (JSON.stringify(got) !== JSON.stringify(want.plan))
      failed.push({
        check: 'plan',
        detail: `wanted ${JSON.stringify(want.plan)}, got ${JSON.stringify(got)}`,
      });
  }
  if (want.balance) {
    const emergency =
      context.safety.status === 'ready' ? context.safety.emergencySavingsCents : null;
    const investments =
      context.freedom.status === 'ready' ? context.freedom.eligibleInvestmentsCents : null;
    const plan = context.plan?.steps ?? [];
    const bucket = (b: string) => plan.find((s) => s.targetBucket === b)?.balanceCents ?? null;
    const e = bucket('reserve') ?? emergency;
    const v = bucket('investments') ?? investments;
    if (want.balance.emergency !== undefined && e !== want.balance.emergency)
      failed.push({
        check: 'balance',
        detail: `emergency: wanted ${want.balance.emergency}, got ${e}`,
      });
    if (want.balance.investments !== undefined && v !== want.balance.investments)
      failed.push({
        check: 'balance',
        detail: `investments: wanted ${want.balance.investments}, got ${v}`,
      });
  }
  if (want.reported !== undefined) {
    const total = app.progress
      .filter((p) => p.kind === 'contribution')
      .reduce((s, p) => s + (p.amountCents ?? 0), 0);
    if (total !== want.reported)
      failed.push({ check: 'reported', detail: `wanted ${want.reported}, got ${total}` });
  }
  return failed;
}
