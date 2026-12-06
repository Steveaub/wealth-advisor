import type { FallbackReason, IntakeRequest, IntakeResponse } from '@/lib/intake/contracts';
import { withCorrections } from './corrections';
import { fromIntakeFacts } from '@/lib/profile/intake-adapter';
import { MAX_EVIDENCE_CHARS, redactSensitive } from '@/lib/profile/facts';
import { advisorTurnSchema, type AdvisorTurn } from './contracts';
import {
  appFromWire,
  contextForRequest,
  contextFromApp,
  type AdvisorContext,
} from './engine-context';
import {
  localRequests,
  requestLine,
  unresolvedReportQuestion,
  validateRequests,
  type ModelRequest,
} from './requests';
import { scriptedTurn, type NextQuestion } from './script';
import { TO_INTAKE } from './context';
import { nextField, PROFILE_FIELDS } from '@/lib/intake/discovery';
import { HOME_TARGET_QUESTION, questionTemplate } from '@/lib/intake/questions';
import { emptyState, type Field } from '@/lib/intake/contracts';
import type { FactField } from '@/lib/profile/facts';
import { locateFact, requestExpression } from '@/lib/intake/money-meaning';
import { CONFIRMED_BASIS, answerLine, answerTopic } from '@/lib/intake/response-selection';
import { proposalsFrom } from '@/components/advisor/advisor-bridge';
import { homeGoalDetails } from './home-details';
import { createAppReducer, defaultDeps, letterId, type StoreState } from '@/lib/state/reducer';
const REASON_TEXT: Partial<Record<FallbackReason, string>> = {
  no_provider_consent: 'AI replies need your opt-in for the provider this server uses',
  not_configured: 'No AI model is set up on this server',
  busy: 'The AI model was busy',
  call_cap: "The AI model reached this server's demo call limit",
  budget_cap: "The AI model reached this server's spending limit",
  rate_limited: 'The AI model was rate-limited',
  timeout: 'The AI model timed out',
  network: 'The AI model could not be reached',
};

type TurnRequest = {
  message: string;
  turnId: string;
  providerConsent?: boolean;
  /** The separate OpenAI opt-in. */
  openaiConsent?: boolean;
  advisor?: object;
  /** The conversation so far and the notes on record, for corrections (P1b). */
  history?: IntakeRequest['history'];
  state?: IntakeRequest['state'];
};

/** Intake wire format → advisor turn with unified-profile proposals. */
function fromIntake(r: IntakeResponse, now: Date): AdvisorTurn {
  const facts = fromIntakeFacts(r.facts, now)
    .filter((f) => f.status === 'provisional')
    .map((f) => ({
      id: f.id,
      field: f.field,
      value: f.value,
      ...(f.period ? { period: f.period } : {}),
      estimated: f.estimated,
      evidence: f.evidence ?? '(no quote)',
      turnId: f.source.ref ?? 'turn',
    }));
  const goals = r.goals
    .filter((g) => g.status === 'proposed' || g.status === 'estimated')
    .map((g) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      ...(g.targetCents === null ? {} : { targetCents: g.targetCents }),
      evidence: redactSensitive(g.evidence).slice(0, MAX_EVIDENCE_CHARS),
      turnId: g.turnId,
    }));
  return advisorTurnSchema.parse({
    mode: r.mode,
    ...(r.fallbackReason ? { fallbackReason: r.fallbackReason } : {}),
    reply: r.reply,
    facts,
    goals,
    intents: [],
    notice: r.notice,
  });
}

const amountOf = (i: AdvisorTurn['intents'][number]) =>
  i.type === 'draft_report' ? i.amountCents : i.type === 'try_amount' ? i.monthlyCents : null;

/**
 * Applies conversational requests to a turn after validating them against the engine view
 * rebuilt for this request. Dropped requests are logged by reason only (never content).
 * For the local fallback, whose own reply is a generic intake question, an acted-on request
 * replaces that reply with a short fixed line when nothing new was noted.
 */
function withRequests(
  turn: AdvisorTurn,
  requests: readonly ModelRequest[],
  request: TurnRequest,
): AdvisorTurn {
  if (!requests.length) return turn;
  const { intents, dropped } = validateRequests(
    requests,
    contextForRequest(request),
    request.message,
  );
  if (dropped.length)
    console.warn(`[advisor] requests dropped: ${[...new Set(dropped)].sort().join(',')}`);
  if (!intents.length) return turn;
  // The very amount a request acts on is not also a fact: the same expression in the message,
  // not merely the same number ("I invested $500. Our emergency savings are $500" keeps the
  // second). A different amount, or the same amount said about something else, stays.
  const acted = requests.flatMap((r) => {
    if (r.type !== 'draft_report' && r.type !== 'try_amount') return [];
    const e = requestExpression(request.message, r.evidence);
    return e && intents.some((i) => amountOf(i) === e.cents) ? [e.start] : [];
  });
  const facts = turn.facts.filter((f) => {
    if (typeof f.value !== 'number') return true;
    const e = locateFact(request.message, f.field, f.value, f.evidence);
    return !e || e === 'ambiguous' || !acted.includes(e.start);
  });
  const lines = intents.map(requestLine).filter((l): l is string => l !== null);
  const nothingNoted = !facts.length && !turn.goals.length;
  const reply =
    turn.mode === 'local'
      ? nothingNoted
        ? lines.join(' ')
        : [turn.reply, ...lines].join(' ')
      : turn.reply;
  return advisorTurnSchema.parse({ ...turn, facts, reply: reply.slice(0, 1800), intents });
}

/**
 * The turn with the requests the app's own parser reads from the message. When the person
 * reported money but which account it went into cannot be bound to the amount, no card is
 * offered and the reply asks (Codex PR #53): a guessed destination would record money in the
 * wrong account once the card is confirmed.
 */
function parsedRequests(turn: AdvisorTurn, request: TurnRequest): AdvisorTurn {
  const context = contextForRequest(request);
  const next = withRequests(turn, localRequests(request.message, context), request);
  if (next.intents.some((i) => i.type === 'draft_report')) return next;
  const ask = unresolvedReportQuestion(request.message, context);
  if (!ask) return next;
  const reply = [next.reply, ask].filter(Boolean).join(' ').slice(0, 1800);
  return advisorTurnSchema.parse({ ...next, reply });
}

/**
 * Adds the home-goal details the person stated (P3) as proposals for their one home goal, in
 * every mode. An amount used as a home detail is not also a fact ("rent is $2,000 a month" is
 * not necessities), and an amount that cannot be used as said gets one question.
 */
function withHomeDetails(turn: AdvisorTurn, request: TurnRequest): AdvisorTurn {
  const found = homeGoalDetails(
    request.message,
    contextForRequest(request),
    turn.goals,
    request.turnId,
    turn.intents.flatMap((i) => (i.type === 'draft_report' ? [i.amountCents] : [])),
  );
  if (!found.goals.length && !found.question) return turn;
  const facts = turn.facts.filter((f) => {
    if (typeof f.value !== 'number') return true;
    const e = locateFact(request.message, f.field, f.value, f.evidence);
    return !e || e === 'ambiguous' || !found.claimed.includes(e.start);
  });
  const goals = [...turn.goals, ...found.goals].slice(0, 4);
  // The local fallback's generic reply would say it understood nothing; say what was noted.
  const nothingElse =
    turn.mode === 'local' && !turn.facts.length && !turn.goals.length && !turn.intents.length;
  const noted = found.goals.length
    ? 'I’ve noted the home details you gave for you to review. Nothing changes until you confirm them.'
    : '';
  const reply = (nothingElse ? [noted, found.question] : [turn.reply, found.question])
    .filter(Boolean)
    .join(' ')
    .slice(0, 1800);
  return advisorTurnSchema.parse({ ...turn, facts, goals, reply });
}

/**
 * The engine view the person will see once this turn's reply arrives: the validated wire state
 * with this turn's notes added as provisional (exactly as the chat dispatches them, through the
 * same bridge and reducer) and any amount to try shown as an option. Nothing is stored: this is
 * a server-side copy. null when there is no advisor state or it cannot be rebuilt (D3).
 */
export function contextAfterTurn(
  turn: Pick<AdvisorTurn, 'facts' | 'goals' | 'intents' | 'withdrawals'>,
  request: TurnRequest,
  now: Date,
): AdvisorContext | null {
  if (!request.advisor) return null;
  try {
    const { app, customAmountCents } = appFromWire(request.advisor);
    const reducer = createAppReducer({ ...defaultDeps, now: () => now });
    const p = proposalsFrom(turn, request.message, now, app.goals, letterId, app.goalRevisions);
    let s: StoreState = { app, notices: [], hydrated: true };
    if (p.facts.length) s = reducer(s, { type: 'proposeFacts', facts: p.facts });
    for (const goal of p.goals) s = reducer(s, { type: 'upsertGoal', goal });
    if (turn.withdrawals?.length)
      s = reducer(s, {
        type: 'withdrawFacts',
        withdrawals: turn.withdrawals.map((w) => ({ id: w.factId, reason: w.reason })),
      });
    const tried = turn.intents.find((i) => i.type === 'try_amount');
    return contextFromApp(s.app, tried ? tried.monthlyCents : customAmountCents);
  } catch {
    return null;
  }
}

/**
 * Puts the app's own answer first when the person asked a supported question (P2a). The line is
 * built from the engine view after this turn, so it matches what the views show a moment later,
 * labelled preliminary when it uses unconfirmed notes. It is never trimmed or rewritten.
 */
function withAnswer(turn: AdvisorTurn, request: TurnRequest, now: Date): AdvisorTurn {
  if (!answerTopic(request.message)) return turn;
  const line = answerLine(
    request.message,
    contextAfterTurn(turn, request, now) ?? contextForRequest(request),
  );
  if (!line) return turn;
  // A note that would change a confirmed number is not used until it is confirmed; say so, so
  // the person does not read the confirmed figure as already including what they just said.
  const pending =
    turn.facts.length && line.endsWith(CONFIRMED_BASIS)
      ? ' New notes from this message aren’t included until you confirm them.'
      : '';
  return advisorTurnSchema.parse({
    ...turn,
    reply: `${line}${pending} ${turn.reply}`.trim().slice(0, 1800),
  });
}

/**
 * The next question for a scripted reply (PR #65): the first money figure neither confirmed nor
 * waiting for review, counting this turn's notes; once those are known, the home's cost if no
 * home goal has one yet; otherwise none. Never a figure already supplied.
 */
function nextQuestion(request: TurnRequest): NextQuestion {
  const state = request.state ?? emptyState();
  return (pending: readonly FactField[]) => {
    const fields = pending.flatMap((f): Field[] => (TO_INTAKE[f] ? [TO_INTAKE[f]] : []));
    const f = nextField(
      { message: request.message, history: request.history ?? [], state } as IntakeRequest,
      fields,
    );
    if (f !== 'goals' && !PROFILE_FIELDS.includes(f)) return questionTemplate(f, state);
    const priced = state.goals.some(
      (g) =>
        g.kind === 'home' &&
        g.targetCents !== null &&
        !['discarded', 'superseded'].includes(g.status),
    );
    return priced ? null : HOME_TARGET_QUESTION;
  };
}

/**
 * Chooses what answers a turn after the intake route has applied every guard: the AI provider
 * (OpenAI; 'gemini' only in tests of the retired transport) when it actually answered; otherwise the scripted advisor for scripted messages; otherwise the local
 * fallback. Action requests (accept, report, compare, try an amount, choose an option) come only
 * from the deterministic local parser in every mode, never from the model, and are then
 * validated against the engine view; the person still confirms each one with a click.
 * A fallback from a requested OpenAI call keeps its reason and says so in the notice.
 */
export function advisorTurn(
  intake: IntakeResponse,
  request: TurnRequest,
  now = new Date(),
): AdvisorTurn {
  if (intake.mode === 'gemini' || intake.mode === 'openai') {
    const turn = withAnswer(
      withCorrections(
        withHomeDetails(parsedRequests(fromIntake(intake, now), request), request),
        request,
      ),
      request,
      now,
    );
    // The notes the person will be asked to review: schema field names and goal kinds only.
    const names = (xs: readonly string[]) => (xs.length ? xs.join(',') : 'none');
    console.info(
      `[advisor] ${turn.mode} notes shown: facts=${names(turn.facts.map((f) => f.field))} goals=${names(turn.goals.map((g) => g.kind))}`,
    );
    return turn;
  }
  // A fallback is explained only to someone who asked for an AI provider.
  const reason = request.openaiConsent ? intake.fallbackReason : undefined;
  // The scripted guided journeys keep their fixed replies; each ends with one question, the
  // next figure missing from the person's records (PR #65).
  const scripted = scriptedTurn(request.message, request.turnId, nextQuestion(request));
  if (!scripted) {
    const local = fromIntake(reason ? intake : { ...intake, fallbackReason: undefined }, now);
    return withAnswer(
      withCorrections(withHomeDetails(parsedRequests(local, request), request), request),
      request,
      now,
    );
  }
  if (!reason) return scripted;
  return {
    ...scripted,
    fallbackReason: reason,
    notice: `${REASON_TEXT[reason] ?? 'The AI model could not answer'}; switched to the scripted demo advisor. No AI model wrote this reply.`,
  };
}
