import { goalFromProposals } from '@/lib/advisor/context';
import type { AdvisorTurn, ProposedGoal } from '@/lib/advisor/contracts';
import {
  MAX_EVIDENCE_CHARS,
  isOpaqueRef,
  redactSensitive,
  type FinancialFact,
} from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { DEMO_PLAN_START } from '@/lib/state/derive';
import type { AppAction, ProposedFact } from '@/lib/state/reducer';
import { factValue } from './labels';

/**
 * Turns one AdvisorTurn from /api/advisor into ledger proposals. Evidence must be the person's
 * own words in this message; anything that is not is dropped. Every proposal is provisional and
 * waits for the review card; nothing here confirms.
 */
export function proposalsFrom(
  turn: Pick<AdvisorTurn, 'facts' | 'goals'>,
  message: string,
  now: Date,
  existingGoals: readonly Goal[],
  newId: (prefix: string) => string,
  /**
   * Changes to confirmed goals still waiting for review. A further detail is laid over the
   * pending change, not the confirmed goal, so an earlier unconfirmed detail is never lost.
   */
  revisions: readonly Goal[] = [],
): { facts: ProposedFact[]; goals: Goal[]; rejected: number } {
  const quoted = <T extends { evidence: string }>(x: T) => message.includes(x.evidence);
  // Ids are re-issued locally (letters only) so nothing stored can look like an identifier.
  const facts = turn.facts.filter(quoted).map(({ turnId, evidence, id: _id, ...f }) => ({
    ...f,
    id: newId('fact'),
    evidence: redactSensitive(evidence).slice(0, MAX_EVIDENCE_CHARS),
    source: { kind: 'conversation' as const, ref: turnId },
    proposedBy: 'ai' as const,
  }));
  const byId = new Map<string, ProposedGoal[]>();
  for (const g of turn.goals.filter(quoted)) byId.set(g.id, [...(byId.get(g.id) ?? []), g]);
  const goals = [...byId.values()].map((proposals) => {
    const id = proposals[0].id;
    const existing = revisions.find((g) => g.id === id) ?? existingGoals.find((g) => g.id === id);
    // A new goal's id is re-issued (letters only) unless it is already a safe opaque reference
    // such as the scripted "goal:home". A server UUID can hold nine digits in a row, which the
    // advisor state refuses as a possible account number, silently dropping the engine view
    // from every later turn.
    const goalId = existing || isOpaqueRef(id) ? id : newId('goal');
    const fresh = proposals.map((p) => ({ ...p, id: goalId }));
    return mergeGoal(existing, fresh, now, existingGoals.length + 1);
  });
  const rejected =
    turn.facts.length +
    turn.goals.length -
    turn.facts.filter(quoted).length -
    turn.goals.filter(quoted).length;
  return { facts, goals, rejected };
}

type GoalRecords = { goals: readonly Goal[]; goalRevisions: readonly Goal[] };

/** Each detail a proposal can state, read from a stored goal. */
const PROPOSED_FIELDS: Record<
  'targetCents' | 'savedCents' | 'targetInMonths' | 'currentHousingCents' | 'ownerHousingCents',
  (g: Goal) => unknown
> = {
  targetCents: (g) => g.targetCents,
  savedCents: (g) => g.savedCents,
  targetInMonths: (g) => g.targetMonth,
  currentHousingCents: (g) => g.home?.currentHousingCents ?? null,
  ownerHousingCents: (g) => g.home?.ownerHousingCents ?? null,
};

/**
 * Goals this turn proposes a value for that changed, in that same value, while the reply was on
 * its way (Codex PR #57): say the person edited the rent in Edit goal details after sending a
 * rent correction. Which value is meant cannot be told, so the proposal is left out and the
 * person is asked to say it again. A field the turn does not mention never counts: the proposal
 * is merged over the current goal, so the person's newer edits to other fields are kept.
 */
export function staleGoalIds(
  turn: Pick<AdvisorTurn, 'goals'>,
  sent: GoalRecords,
  current: GoalRecords,
): Set<string> {
  const view = (s: GoalRecords, id: string) =>
    s.goalRevisions.find((g) => g.id === id) ?? s.goals.find((g) => g.id === id);
  const stale = new Set<string>();
  for (const p of turn.goals) {
    const was = view(sent, p.id);
    const is = view(current, p.id);
    if (was === is) continue;
    // Created or removed meanwhile: nothing safe to merge with.
    if (!was || !is) stale.add(p.id);
    else
      for (const [field, read] of Object.entries(PROPOSED_FIELDS))
        if (p[field as keyof typeof PROPOSED_FIELDS] !== undefined && read(was) !== read(is))
          stale.add(p.id);
  }
  return stale;
}

/**
 * Fields this turn notes whose notes on record (pending or confirmed) changed while the reply
 * was on its way (P1b with Codex PR #57's rule): a correction made meanwhile, a form entry, a
 * confirmation or a "Not right". A reply written against the older notes could restore a value
 * the person already replaced, so its note for that field is left out and the person is asked.
 */
export function staleFactFields(
  turn: Pick<AdvisorTurn, 'facts'>,
  sent: readonly FinancialFact[],
  current: readonly FinancialFact[],
): Set<string> {
  const onRecord = (ledger: readonly FinancialFact[], field: string) =>
    ledger
      .filter((f) => f.field === field && (f.status === 'provisional' || f.status === 'confirmed'))
      .map((f) => `${f.id}:${f.status}`)
      .sort()
      .join();
  return new Set(
    turn.facts
      .map((f) => f.field)
      .filter((field) => onRecord(sent, field) !== onRecord(current, field)),
  );
}

type Records = GoalRecords & { ledger: readonly FinancialFact[] };

/**
 * What one reply does to the records, as the chat dispatches it (and the evaluation replays
 * it): merged into the records as they are now, never into the copy from when the message was
 * sent. Withdrawals apply only to notes still pending now; stale notes are left out.
 */
export function replyActions(
  turn: Pick<AdvisorTurn, 'facts' | 'goals' | 'withdrawals'>,
  message: string,
  at: Date,
  sent: Records,
  current: Records,
  newId: (prefix: string) => string,
): { actions: AppAction[]; stale: number; rejected: number; reply: string | null } {
  const staleGoals = staleGoalIds(turn, sent, current);
  const staleFacts = staleFactFields(turn, sent.ledger, current.ledger);
  const p = proposalsFrom(
    {
      facts: turn.facts.filter((f) => !staleFacts.has(f.field)),
      goals: turn.goals.filter((g) => !staleGoals.has(g.id)),
    },
    message,
    at,
    current.goals,
    newId,
    current.goalRevisions,
  );
  const pending = new Set(
    current.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
  );
  const withdrawals = (turn.withdrawals ?? [])
    .filter((w) => pending.has(w.factId))
    .map((w) => ({ id: w.factId, reason: w.reason }));
  const actions: AppAction[] = [
    // Withdrawn first, so a new note for the same field replaces nothing that was withdrawn.
    ...(withdrawals.length ? [{ type: 'withdrawFacts' as const, withdrawals }] : []),
    ...(p.facts.length ? [{ type: 'proposeFacts' as const, facts: p.facts }] : []),
    ...p.goals.map((goal) => ({ type: 'upsertGoal' as const, goal })),
  ];
  const notApplied = (turn.withdrawals?.length ?? 0) - withdrawals.length;
  const stale = staleGoals.size + staleFacts.size + notApplied;
  return {
    actions,
    stale,
    rejected: p.rejected,
    reply: stale
      ? staleReply(
          turn.facts.filter((f) => staleFacts.has(f.field)).map((f) => factValue(f)),
          turn.goals.filter((g) => staleGoals.has(g.id)).map((g) => g.name),
          notApplied,
          actions.length > 0,
        )
      : null,
  };
}

/**
 * The whole reply when part of it was written against records that changed meanwhile (Codex PR
 * #58). The server's reply may say a correction was noted or a note removed; what was actually
 * applied is decided here, from the records as they are now, so the reply says only that.
 */
export function staleReply(
  amounts: readonly string[],
  goals: readonly string[],
  withdrawals: number,
  othersNoted: boolean,
): string {
  const skipped = [
    ...[...new Set(amounts)].map((a) => `the earlier ${a} correction`),
    ...[...new Set(goals)].map((g) => `the earlier change to ${g}`),
    ...(withdrawals ? ['the earlier note removal'] : []),
  ];
  return [
    `Your information changed while I was responding, so I didn’t apply ${skipped.join(' or ')}.`,
    'Your newer entry remains in place. You can tell me if you’d like to change it.',
    ...(othersNoted
      ? ['Anything else from your message is on the review card for you to confirm.']
      : []),
  ].join(' ');
}

/**
 * A provisional goal with the newly mentioned details laid over what the person already has.
 * Unmentioned amounts keep their earlier value (or stay null, never 0); the merged goal goes
 * back to review even if it was confirmed, so a change is never applied silently.
 */
export function mergeGoal(
  existing: Goal | undefined,
  proposals: readonly ProposedGoal[],
  now: Date,
  priority: number,
): Goal {
  const fresh = goalFromProposals(proposals, DEMO_PLAN_START, now, existing?.priority ?? priority);
  const said = (k: keyof ProposedGoal) => proposals.some((p) => p[k] !== undefined);
  if (!existing) return { ...fresh, evidence: redactSensitive(fresh.evidence ?? '') || undefined };
  const home =
    existing.home || fresh.home
      ? {
          currentHousingCents: said('currentHousingCents')
            ? fresh.home!.currentHousingCents
            : (existing.home?.currentHousingCents ?? null),
          ownerHousingCents: said('ownerHousingCents')
            ? fresh.home!.ownerHousingCents
            : (existing.home?.ownerHousingCents ?? null),
        }
      : undefined;
  return {
    ...existing,
    targetCents: said('targetCents') ? fresh.targetCents : existing.targetCents,
    savedCents: said('savedCents') ? fresh.savedCents : existing.savedCents,
    targetMonth: said('targetInMonths') ? fresh.targetMonth : existing.targetMonth,
    ...(home ? { home } : {}),
    status: 'provisional',
    confirmedAt: undefined,
    evidence: redactSensitive(fresh.evidence ?? existing.evidence ?? '') || undefined,
    recordedAt: now.toISOString(),
  };
}
