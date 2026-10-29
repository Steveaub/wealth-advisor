import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type { Trace } from '@/lib/finance/trace';
import type { FactField } from '@/lib/profile/facts';
import type { PlanningInputs } from '@/lib/profile/planning';
import { homeScenarios } from '@/lib/scenarios/home';
import { RULES_VERSION, RULE_IDS, type Finding } from './contracts';

const SEVERITY = { act_now: 0, soon: 1, consider: 2 } as const;

/**
 * Deterministic findings (spec §4.4, Tier 1 rules: deficit, info_gap, goal_off_target,
 * reserve_gap, unassigned_room). Order: severity, then rule order, then the person's goal
 * priority among findings of the same rule. The advisor may word findings but never reorder,
 * add or drop them, and may cite only `figures`.
 */
export function recommend(inputs: PlanningInputs, results: EngineSnapshot): Finding[] {
  const out: (Finding & { goalPriority: number })[] = [];
  const traceFor = (key: string, extra: Partial<Trace> = {}): Trace => ({
    ...results.traces[key],
    rulesVersion: RULES_VERSION,
    ...extra,
  });
  const add = (f: Omit<Finding, 'rulesVersion'>, goalPriority = Infinity) =>
    out.push({ ...f, rulesVersion: RULES_VERSION, goalPriority });
  const { today, safety } = results;

  if (today.status === 'complete' && today.roomCents! < 0)
    add({
      id: 'deficit',
      rule: 'deficit',
      severity: 'act_now',
      reasonCodes: ['spending_above_income'],
      figures: { shortfallPerMonthCents: -today.roomCents! },
      gaps: [],
      options: [],
      relatedGoalIds: [],
      trace: traceFor('today.room'),
    });

  const blocked: FactField[] = [];
  for (const p of [inputs.emergency, inputs.freedom])
    if (p.status === 'blocked') blocked.push(...p.missing, ...p.conflicts);
  if (today.status === 'preliminary' && today.missing.includes('travel'))
    blocked.push('discretionaryTravelSpending');
  if (inputs.setAsideCents === null && inputs.goals.length) blocked.push('savingsContribution');
  if (blocked.length)
    add({
      id: 'info_gap:results',
      rule: 'info_gap',
      severity: 'soon',
      reasonCodes: ['result_blocked'],
      figures: {},
      gaps: [...new Set(blocked)],
      options: [],
      relatedGoalIds: [],
      trace: traceFor('today.room', { missing: [...new Set(blocked)] }),
    });
  for (const [i, d] of inputs.debts.entries())
    if (d.ratePercent === null)
      add({
        id: `info_gap:debt_rate:${i}`,
        rule: 'info_gap',
        severity: 'soon',
        reasonCodes: ['debt_rate_unknown'],
        figures: { debtBalanceCents: d.balanceCents },
        gaps: ['debtInterestRate'],
        options: [],
        relatedGoalIds: [],
        trace: traceFor('safety.runway', { missing: ['debtInterestRate'] }),
      });

  const timeline = results.goals;
  if (timeline)
    for (const g of inputs.goals) {
      if (g.status !== 'ready' || timeline.onTarget[g.input.goalId] !== false) continue;
      const reached = timeline.reachedMonth[g.input.goalId];
      const deadline = g.input.deadlineMonth!;
      add(
        {
          id: `goal_off_target:${g.input.goalId}`,
          rule: 'goal_off_target',
          severity: 'soon',
          reasonCodes: [reached === null ? 'not_reached_within_horizon' : 'reached_after_target'],
          figures: {
            targetMonth: deadline,
            ...(reached === null ? {} : { reachedMonth: reached, monthsLate: reached - deadline }),
          },
          gaps: [],
          options: g.input.home
            ? homeScenarios(inputs, g.input.goalId).filter((s) => s.id !== 'A')
            : [],
          relatedGoalIds: [g.input.goalId],
          trace: traceFor('safety.runway', { goalIds: [g.input.goalId], basis: 'simulated' }),
        },
        g.input.priority,
      );
    }

  if (safety.status === 'ready' && safety.input.shortfallCents > 0)
    add({
      id: 'reserve_gap',
      rule: 'reserve_gap',
      severity: 'soon',
      reasonCodes: ['reserve_below_target'],
      figures: {
        shortfallCents: safety.input.shortfallCents,
        reserveTargetCents: safety.input.reserveTargetCents,
        runwayMonthsTenths: Math.round(safety.input.emergencyRunwayMonths * 10),
      },
      gaps: [],
      options: [],
      relatedGoalIds: [],
      trace: traceFor('safety.target'),
    });

  if (today.status === 'complete' && (today.unassignedRoomCents ?? 0) > 0)
    add({
      id: 'unassigned_room',
      rule: 'unassigned_room',
      severity: 'consider',
      reasonCodes: ['room_not_assigned'],
      figures: { unassignedRoomCents: today.unassignedRoomCents! },
      gaps: [],
      options: [],
      relatedGoalIds: [],
      trace: traceFor('today.room'),
    });

  return out
    .sort(
      (a, b) =>
        SEVERITY[a.severity] - SEVERITY[b.severity] ||
        RULE_IDS.indexOf(a.rule) - RULE_IDS.indexOf(b.rule) ||
        a.goalPriority - b.goalPriority ||
        (a.id < b.id ? -1 : 1),
    )
    .map(({ goalPriority: _, ...f }) => f);
}
