import { goalFromProposals } from '@/lib/advisor/context';
import type { AdvisorTurn, ProposedGoal } from '@/lib/advisor/contracts';
import { MAX_EVIDENCE_CHARS, redactSensitive } from '@/lib/profile/facts';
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
  const goals = [...byId.values()].map((proposals) =>
    mergeGoal(
      existingGoals.find((g) => g.id === proposals[0].id),
      proposals,
      now,
      existingGoals.length + 1,
    ),
  );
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
