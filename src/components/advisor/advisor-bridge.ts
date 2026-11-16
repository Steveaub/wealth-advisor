import { goalFromProposals } from '@/lib/advisor/context';
import type { AdvisorTurn, ProposedGoal } from '@/lib/advisor/contracts';
import { MAX_EVIDENCE_CHARS, isOpaqueRef, redactSensitive } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { DEMO_PLAN_START } from '@/lib/state/derive';
import type { ProposedFact } from '@/lib/state/reducer';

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
