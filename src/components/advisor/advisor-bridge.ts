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
