import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type {
  Action,
  ActionProgress,
  ActionReadiness,
  ActionView,
  Dependency,
  PlanContext,
} from './contracts';

/**
 * Derived action lifecycle (spec §4.5). Progress (what the person reported, read through the
 * engine) and readiness (plan sequencing) are independent; neither is stored or latched.
 */

/** The reserve bucket id used by contributions; any other bucket id is a goal id. */
export const RESERVE_BUCKET = 'reserve';

/**
 * Current balance of a bucket as the engine resolved it from the ledger, or null when the
 * engine cannot tell. The reserve balance is read back from the Safety result; a goal's current
 * balance is its simulation start (month 1 balance minus month 1 allocation).
 */
export function bucketBalanceCents(engine: EngineSnapshot, bucket: string): number | null {
  if (bucket === RESERVE_BUCKET) {
    if (engine.safety.status !== 'ready') return null;
    const s = engine.safety.input;
    return s.reserveTargetCents - s.shortfallCents + s.excessCents;
  }
  const first = engine.goals?.months[0];
  if (!first || first.balances[bucket] === undefined) return null;
  return first.balances[bucket] - (first.allocatedCents[bucket] ?? 0);
}

export function deriveProgress(a: Action, ctx: PlanContext): ActionProgress | null {
  if (a.decision !== 'accepted') return null;
  switch (a.kind) {
    case 'spending_change': {
      const past = a.throughMonth !== undefined && ctx.planMonth > a.throughMonth;
      if (a.doneReport || past) return 'ended';
      if (a.stopReport) return 'stopped_early';
      return a.startReport ? 'active_reported' : 'not_started';
    }
    case 'contribution': {
      const balance = a.targetBucket ? bucketBalanceCents(ctx.engine, a.targetBucket) : null;
      if (balance !== null && a.targetCents !== undefined && balance >= a.targetCents)
        return 'target_reached_reported';
      if (a.stopReport) return 'stopped_early';
      return a.startReport ? 'active_reported' : 'not_started';
    }
    case 'one_time':
    case 'information':
      return a.doneReport ? 'done_reported' : 'not_started';
  }
}

const MEETS: Record<Dependency['condition'], readonly ActionProgress[]> = {
  accepted: [
    'not_started',
    'active_reported',
    'target_reached_reported',
    'ended',
    'stopped_early',
    'done_reported',
  ],
  started: ['active_reported', 'target_reached_reported', 'ended'],
  target_reached: ['target_reached_reported'],
  done: ['done_reported'],
};

/**
 * Readiness over the whole plan, evaluated recursively with memoization. An action on a cycle
 * (which buildPlan rejects) is never ready, so a malformed plan cannot satisfy anything.
 */
function readinessResolver(ctx: PlanContext) {
  const byId = new Map(ctx.actions.map((a) => [a.id, a]));
  const memo = new Map<string, ActionReadiness>();
  const visiting = new Set<string>();

  function satisfied(d: Dependency): boolean {
    const p = byId.get(d.actionId);
    if (!p || p.decision !== 'accepted') return false;
    if (readiness(p) !== 'ready') return false;
    const progress = deriveProgress(p, ctx);
    return progress !== null && MEETS[d.condition].includes(progress);
  }

  function readiness(a: Action): ActionReadiness {
    const known = memo.get(a.id);
    if (known) return known;
    if (visiting.has(a.id)) return 'waiting';
    visiting.add(a.id);
    const result: ActionReadiness = a.dependsOn.every(satisfied) ? 'ready' : 'waiting';
    visiting.delete(a.id);
    memo.set(a.id, result);
    return result;
  }

  return { readiness, satisfied };
}

export function deriveDependencySatisfied(d: Dependency, ctx: PlanContext): boolean {
  return readinessResolver(ctx).satisfied(d);
}

export function deriveActionView(a: Action, ctx: PlanContext): ActionView {
  if (a.decision !== 'accepted')
    return {
      decision: a.decision,
      progress: null,
      readiness: null,
      group: 'not_in_plan',
      aheadOfPlan: false,
    };
  const progress = deriveProgress(a, ctx)!;
  const readiness = readinessResolver(ctx).readiness(a);
  const aheadOfPlan = readiness === 'waiting' && progress !== 'not_started';
  const group =
    readiness === 'waiting'
      ? 'waiting'
      : progress === 'target_reached_reported' ||
          progress === 'ended' ||
          progress === 'done_reported'
        ? 'done'
        : 'next_up';
  return { decision: a.decision, progress, readiness, group, aheadOfPlan };
}

/** Views for every action in the plan, keyed by id. */
export function planViews(ctx: PlanContext): Map<string, ActionView> {
  return new Map(ctx.actions.map((a) => [a.id, deriveActionView(a, ctx)]));
}
