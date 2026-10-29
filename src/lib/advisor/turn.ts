import type { FallbackReason, IntakeResponse } from '@/lib/intake/contracts';
import { fromIntakeFacts } from '@/lib/profile/intake-adapter';
import { MAX_EVIDENCE_CHARS, redactSensitive } from '@/lib/profile/facts';
import { advisorTurnSchema, type AdvisorTurn } from './contracts';
import { scriptedTurn } from './script';

const REASON_TEXT: Partial<Record<FallbackReason, string>> = {
  not_configured: 'Gemini is not set up on this server',
  busy: 'Gemini was busy',
  call_cap: "Gemini reached this server's demo call limit",
  rate_limited: 'Gemini was rate-limited',
  timeout: 'Gemini timed out',
  network: 'Gemini could not be reached',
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

/**
 * Chooses what answers a turn after the intake route has applied every guard: Gemini when it
 * actually answered; otherwise the scripted advisor for scripted messages; otherwise the local
 * fallback. A fallback from a requested Gemini call keeps its reason and says so in the notice.
 */
export function advisorTurn(
  intake: IntakeResponse,
  request: { message: string; turnId: string; providerConsent: boolean },
  now = new Date(),
): AdvisorTurn {
  if (intake.mode === 'gemini') return fromIntake(intake, now);
  const reason = request.providerConsent ? intake.fallbackReason : undefined;
  const scripted = scriptedTurn(request.message, request.turnId);
  if (!scripted) return fromIntake(reason ? intake : { ...intake, fallbackReason: undefined }, now);
  if (!reason) return scripted;
  return {
    ...scripted,
    fallbackReason: reason,
    notice: `${REASON_TEXT[reason] ?? 'Gemini could not answer'}; switched to the scripted demo advisor. No AI model wrote this reply.`,
  };
}
