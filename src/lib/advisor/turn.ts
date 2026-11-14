import type { FallbackReason, IntakeResponse } from '@/lib/intake/contracts';
import { fromIntakeFacts } from '@/lib/profile/intake-adapter';
import { MAX_EVIDENCE_CHARS, redactSensitive } from '@/lib/profile/facts';
import { advisorTurnSchema, type AdvisorTurn } from './contracts';
import { contextForRequest } from './engine-context';
import {
  localRequests,
  requestLine,
  unresolvedReportQuestion,
  validateRequests,
  type ModelRequest,
} from './requests';
import { scriptedTurn } from './script';
import { locateFact, requestExpression } from '@/lib/intake/money-meaning';

const REASON_TEXT: Partial<Record<FallbackReason, string>> = {
  not_configured: 'Gemini is not set up on this server',
  busy: 'Gemini was busy',
  call_cap: "Gemini reached this server's demo call limit",
  rate_limited: 'Gemini was rate-limited',
  timeout: 'Gemini timed out',
  network: 'Gemini could not be reached',
};

type TurnRequest = {
  message: string;
  turnId: string;
  providerConsent: boolean;
  advisor?: object;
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
 * Chooses what answers a turn after the intake route has applied every guard: Gemini when it
 * actually answered; otherwise the scripted advisor for scripted messages; otherwise the local
 * fallback. Action requests (accept, report, compare, try an amount, choose an option) come only
 * from the deterministic local parser in every mode, never from the model, and are then
 * validated against the engine view; the person still confirms each one with a click.
 * A fallback from a requested Gemini call keeps its reason and says so in the notice.
 */
export function advisorTurn(
  intake: IntakeResponse,
  request: TurnRequest,
  now = new Date(),
): AdvisorTurn {
  if (intake.mode === 'gemini') return parsedRequests(fromIntake(intake, now), request);
  const reason = request.providerConsent ? intake.fallbackReason : undefined;
  const scripted = scriptedTurn(request.message, request.turnId);
  if (!scripted) {
    const local = fromIntake(reason ? intake : { ...intake, fallbackReason: undefined }, now);
    return parsedRequests(local, request);
  }
  if (!reason) return scripted;
  return {
    ...scripted,
    fallbackReason: reason,
    notice: `${REASON_TEXT[reason] ?? 'Gemini could not answer'}; switched to the scripted demo advisor. No AI model wrote this reply.`,
  };
}
