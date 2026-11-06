import type { FallbackReason, IntakeResponse } from '@/lib/intake/contracts';
import { fromIntakeFacts } from '@/lib/profile/intake-adapter';
import { MAX_EVIDENCE_CHARS, redactSensitive } from '@/lib/profile/facts';
import { advisorTurnSchema, type AdvisorTurn } from './contracts';
import { contextForRequest } from './engine-context';
import {
  contributedCents,
  localRequests,
  requestLine,
  validateRequests,
  type ModelRequest,
} from './requests';
import { scriptedTurn } from './script';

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

/** Fields a contribution must never replace: the balances contributions are added to. */
const BALANCES = new Set(['emergencySavings', 'eligibleInvestments']);

/**
 * "I put $500 into emergency savings" describes money moved in, not the new balance. Whatever
 * proposed it (the model or the local matcher), a balance equal to such an amount is dropped,
 * with or without a plan step to report it on. A different balance in the same message stays.
 */
function withoutContributionBalances(turn: AdvisorTurn, message: string): AdvisorTurn {
  const moved = new Set(contributedCents(message));
  if (!moved.size) return turn;
  const facts = turn.facts.filter(
    (f) => !(BALANCES.has(f.field) && typeof f.value === 'number' && moved.has(f.value)),
  );
  if (facts.length === turn.facts.length) return turn;
  console.warn('[advisor] facts dropped: contribution_as_balance');
  // The reply was written before the drop: its list of new notes may name the dropped balance,
  // and with nothing left, "I've made notes" would be untrue. The review card lists what stays.
  let reply = turn.reply.replace(PENDING_NOTES, '');
  if (!facts.length && !turn.goals.length) reply = reply.replace(LOCAL_NOTES, '');
  reply = reply.trim() || 'What else would you like to look at?';
  return { ...turn, facts, reply };
}

const PENDING_NOTES =
  /New notes awaiting your confirmation.*?They are not calculation inputs yet\.\s*/;
const LOCAL_NOTES =
  /I’ve made notes for you to review\. Nothing changes your calculations until you confirm it\.\s*/;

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
  turn = withoutContributionBalances(turn, request.message);
  if (!requests.length) return turn;
  const { intents, dropped } = validateRequests(
    requests,
    contextForRequest(request),
    request.message,
  );
  if (dropped.length)
    console.warn(`[advisor] requests dropped: ${[...new Set(dropped)].sort().join(',')}`);
  if (!intents.length) return turn;
  // An amount read as a contribution (or an amount to try) is not also a new balance or
  // planned-savings figure: "I invested $18,000" must not propose investments of $18,000
  // beside the report card (Codex PR #45). A different amount stated in the same message stays.
  const used = new Set(
    intents.flatMap((i) =>
      i.type === 'draft_report' ? [i.amountCents] : i.type === 'try_amount' ? [i.monthlyCents] : [],
    ),
  );
  const facts = turn.facts.filter((f) => !(typeof f.value === 'number' && used.has(f.value)));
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
 * Chooses what answers a turn after the intake route has applied every guard: Gemini when it
 * actually answered (with its validated requests); otherwise the scripted advisor for scripted
 * messages; otherwise the local fallback, with requests from the deterministic local parser.
 * A fallback from a requested Gemini call keeps its reason and says so in the notice.
 */
export function advisorTurn(
  intake: IntakeResponse,
  request: TurnRequest,
  now = new Date(),
): AdvisorTurn {
  if (intake.mode === 'gemini')
    return withRequests(fromIntake(intake, now), intake.requests ?? [], request);
  const reason = request.providerConsent ? intake.fallbackReason : undefined;
  const scripted = scriptedTurn(request.message, request.turnId);
  if (!scripted) {
    const local = fromIntake(reason ? intake : { ...intake, fallbackReason: undefined }, now);
    return withRequests(local, localRequests(request.message, contextForRequest(request)), request);
  }
  if (!reason) return scripted;
  return {
    ...scripted,
    fallbackReason: reason,
    notice: `${REASON_TEXT[reason] ?? 'Gemini could not answer'}; switched to the scripted demo advisor. No AI model wrote this reply.`,
  };
}
