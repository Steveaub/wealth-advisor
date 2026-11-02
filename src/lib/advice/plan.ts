import { actionSchema, type Action, type Dependency } from '@/lib/actions/contracts';
import type { Scenario, ScenarioResult } from '@/lib/scenarios/contracts';
import type { Finding } from './contracts';

const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US')}`;
const FIELD_LABEL: Record<string, string> = {
  debtInterestRate: 'your debt interest rate',
  discretionaryTravelSpending: 'travel',
  savingsContribution: 'how much you can set aside each month',
  desiredLifestyleSpending: 'what a year without work would cost',
};

/** Throws when actions depend on each other in a loop (spec §4.5). */
export function assertAcyclic<T extends Pick<Action, 'id' | 'dependsOn'>>(actions: T[]): T[] {
  const deps = new Map(actions.map((a) => [a.id, a.dependsOn.map((d) => d.actionId)]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`Plan has a dependency cycle at ${id}`);
    state.set(id, 'visiting');
    for (const d of deps.get(id) ?? []) visit(d);
    state.set(id, 'done');
  };
  for (const a of actions) visit(a.id);
  return actions;
}

/** The single month amount most often allocated to a bucket, and its first and last months. */
function span(result: ScenarioResult, bucket: string) {
  const months = result.result.goals?.months.filter((m) => (m.allocatedCents[bucket] ?? 0) > 0);
  if (!months?.length) return null;
  const amount = Math.max(...months.map((m) => m.allocatedCents[bucket]));
  const last = months.at(-1)!;
  return {
    from: months[0].m,
    through: last.m,
    amountCents: amount,
    lastCents: last.allocatedCents[bucket],
    lastUnallocatedCents: last.unallocatedCents,
    targetCents: last.balances[bucket],
  };
}

/**
 * Turns a chosen scenario into proposed actions with kinds, months, targets and dependency
 * conditions (spec §2.4 S7, §4.5). Nothing is accepted: every action starts `proposed`, and the
 * optional one is never pre-selected.
 */
export function buildPlan(
  scenario: Scenario,
  result: ScenarioResult,
  findings: readonly Finding[],
): Action[] {
  const p = `${scenario.id}`;
  const actions: Action[] = [];
  const make = (a: Omit<Action, 'decision' | 'history' | 'optional'> & { optional?: boolean }) =>
    actions.push(actionSchema.parse({ optional: false, decision: 'proposed', history: [], ...a }));

  // An empty window (ends before it starts) schedules nothing and is never an action.
  const cuts = result.spendingChangeWindows.filter(
    (w) => w.deltaCents < 0 && w.throughMonth >= w.fromMonth,
  );
  for (const w of cuts)
    make({
      id: `${p}:cut:${w.field}`,
      scenarioId: scenario.id,
      kind: 'spending_change',
      title: `Cut ${FIELD_LABEL[w.field] ?? w.field} by ${dollars(-w.deltaCents)} a month`,
      why: `Adds ${dollars(-w.deltaCents)} a month to savings until month ${w.throughMonth}, then ${FIELD_LABEL[w.field] ?? w.field} returns to its usual level.`,
      amountCents: -w.deltaCents,
      fromMonth: w.fromMonth,
      throughMonth: w.throughMonth,
      dependsOn: [],
    });

  let previous: Dependency[] = cuts.map((w) => ({
    actionId: `${p}:cut:${w.field}`,
    condition: 'accepted',
  }));
  for (const bucket of scenario.levers.order) {
    const s = span(result, bucket);
    if (!s) continue;
    const id = bucket === 'reserve' ? `${p}:reserve` : `${p}:goal:${bucket}`;
    const name = bucket === 'reserve' ? 'emergency cash' : 'the home fund';
    const remainder =
      s.lastUnallocatedCents > 0
        ? ` Month ${s.through} needs ${dollars(s.lastCents)}; the other ${dollars(s.lastUnallocatedCents)} stays set aside, not assigned.`
        : '';
    make({
      id,
      scenarioId: scenario.id,
      kind: 'contribution',
      title: `Set aside ${dollars(s.amountCents)} a month to ${name} until ${dollars(s.targetCents)}`,
      why: `Months ${s.from}–${s.through}.${remainder}`,
      amountCents: s.amountCents,
      fromMonth: s.from,
      throughMonth: s.through,
      targetBucket: bucket,
      targetCents: s.targetCents,
      dependsOn: previous,
    });
    previous = [{ actionId: id, condition: 'target_reached' }];
  }
  const goalAction = previous;

  for (const f of findings.filter((x) => x.rule === 'info_gap'))
    for (const field of f.gaps)
      make({
        id: `${p}:info:${field}`,
        findingId: f.id,
        scenarioId: scenario.id,
        kind: 'information',
        requestedField: field,
        title:
          field === 'debtInterestRate' && f.figures.debtBalanceCents
            ? `Tell us the interest rate on your ${dollars(f.figures.debtBalanceCents)} debt`
            : `Tell us ${FIELD_LABEL[field] ?? field}`,
        why: 'It may change which option fits best; until then it is treated as unknown.',
        dependsOn: [],
      });

  const post = result.postPurchase;
  if (post?.topUpMonths && post.topUpCents > 0)
    make({
      id: `${p}:topup`,
      scenarioId: scenario.id,
      kind: 'contribution',
      title: `After the purchase, set aside ${dollars(post.roomCents)} a month to emergency cash until ${dollars(post.reserveTargetCents)}`,
      why: `Housing costs more after the move, so the safety target rises; ${dollars(post.topUpCents)} more is needed (months ${post.topUpMonths.from}–${post.topUpMonths.through}).`,
      amountCents: post.roomCents,
      fromMonth: post.topUpMonths.from,
      throughMonth: post.topUpMonths.through,
      targetBucket: 'reserve',
      targetCents: post.reserveTargetCents,
      dependsOn: goalAction,
    });

  const left = result.contributions.unallocatedCents;
  const homeSpan = scenario.levers.order
    .filter((b) => b !== 'reserve')
    .map((b) => span(result, b))[0];
  if (left > 0 && homeSpan)
    make({
      id: `${p}:assign-unallocated`,
      scenarioId: scenario.id,
      kind: 'one_time',
      title: `Optional: put the ${dollars(left)} left in month ${homeSpan.through} toward the top-up`,
      why: `It would make the top-up ${dollars(Math.max(0, (post?.topUpCents ?? 0) - left))}. Nothing is assigned unless you choose this.`,
      optional: true,
      fromMonth: homeSpan.through + 1,
      dependsOn: goalAction,
    });

  return assertAcyclic(actions);
}

/**
 * The retirement plan (Guided Experiences R1): one proposed monthly investment step toward the
 * amount that would cover the whole year at the illustrative withdrawal rate. It carries no
 * months: without return assumptions no honest end date exists. Nothing is accepted here.
 */
export function buildInvestmentPlan(
  scenario: Scenario,
  target: { targetPortfolioCents: number; withdrawalRate: number },
): Action[] {
  const monthly = scenario.levers.monthlySetAsideCents;
  if (!monthly || monthly <= 0) throw new Error('An investment plan needs a monthly amount');
  const pct = Math.round(target.withdrawalRate * 1000) / 10;
  return [
    actionSchema.parse({
      id: `${scenario.id}:invest`,
      scenarioId: scenario.id,
      kind: 'contribution',
      title: `Invest ${dollars(monthly)} a month in your eligible investments`,
      why: `Toward ${dollars(target.targetPortfolioCents)}, which would cover 12 of 12 months a year at an illustrative ${pct}% withdrawal rate. No end date is shown: that would need return assumptions.`,
      amountCents: monthly,
      targetBucket: 'investments',
      targetCents: target.targetPortfolioCents,
      optional: false,
      decision: 'proposed',
      history: [],
      dependsOn: [],
    }),
  ];
}
