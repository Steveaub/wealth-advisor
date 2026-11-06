import { money } from '@/components/format';
import {
  dependencySatisfied,
  type Action,
  type ActionView,
  type ProgressEntry,
} from '@/lib/actions/contracts';
import { INVESTMENTS_BUCKET, RESERVE_BUCKET, bucketBalanceCents } from '@/lib/actions/lifecycle';
import type { Finding } from '@/lib/advice/contracts';
import { FACT_FIELDS, type FactField } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import type { GoalChange } from '@/lib/state/contracts';
import type { Comparison, ScenarioSummary } from '@/lib/state/compare';
import type { Derived } from '@/lib/state/derive';
import type { Scenario } from '@/lib/scenarios/contracts';
import { fieldLabel, oneDecimal } from './labels';
import type { PictureModel } from './picture-model';

/** Display model for the plan checklist (spec §2.4 S7–S8, §4.5). Labels only; no new figures. */
export const NOT_VERIFIED = 'reported · not verified';

export interface ActionItem {
  action: Action;
  view: ActionView;
  status: string;
  months: string | null;
  waitingFor: string | null;
  badge: string | null;
  progress: { now: string; target: string; reported: boolean; value: number; max: number } | null;
  log: string[];
  canStart: boolean;
  canReportAmount: boolean;
  /** information: the fact the person is asked for. */
  asks: FactField | null;
}

export interface PlanModel {
  proposed: ActionItem[];
  nextUp: ActionItem[];
  waiting: ActionItem[];
  done: ActionItem[];
}

export function bucketName(bucket: string, goals: readonly Goal[]) {
  if (bucket === RESERVE_BUCKET) return 'emergency cash';
  if (bucket === INVESTMENTS_BUCKET) return 'investments';
  const g = goals.find((x) => x.id === bucket);
  return g ? `the ${g.name.toLowerCase()} fund` : 'the goal fund';
}

type PlanApp = {
  actions: readonly Action[];
  goals: readonly Goal[];
  progress: readonly ProgressEntry[];
  goalChanges: readonly GoalChange[];
};

/** Provenance comes from the ledger (reserve) or the append-only goal-change log (goals). */
function reportedBalance(d: Derived, bucket: string, changes: readonly GoalChange[]) {
  const balance = bucketBalanceCents(d.engine, bucket);
  const fromReports =
    bucket === RESERVE_BUCKET
      ? d.inputs.sources.emergencySavings?.provenance.includes('user_reported_change') === true
      : bucket === INVESTMENTS_BUCKET
        ? d.inputs.sources.eligibleInvestments?.provenance.includes('user_reported_change') === true
        : changes.some((c) => c.goalId === bucket && c.provenance === 'user_reported');
  return { balance, reported: fromReports };
}

function statusLabel(a: Action, v: ActionView): string {
  if (v.decision === 'proposed') return a.optional ? 'Optional — not selected' : 'Proposed';
  if (v.decision === 'dismissed') return 'Not in your plan';
  switch (v.progress) {
    case 'not_started':
      return 'Accepted — not started';
    case 'active_reported':
      return 'Started · you reported';
    case 'target_reached_reported':
      return 'Target reached · based on your reports';
    case 'ended':
      return 'Ended';
    case 'stopped_early':
      return 'Stopped early · you reported — let’s reassess';
    case 'done_reported':
      return 'Done · you reported';
    default:
      return '';
  }
}

function waitingText(a: Action, d: Derived, app: PlanApp) {
  const unmet = a.dependsOn.filter((dep) => !dependencySatisfied(dep, d.plan));
  if (!unmet.length) return null;
  const parts = unmet.map((dep) => {
    const p = app.actions.find((x) => x.id === dep.actionId);
    if (!p) return 'a step that is no longer in the plan';
    if (dep.condition === 'target_reached' && p.kind === 'contribution' && p.targetBucket) {
      const name = bucketName(p.targetBucket, app.goals);
      const { balance, reported } = reportedBalance(d, p.targetBucket, app.goalChanges);
      const now = balance === null ? '' : ` (now ${money(balance)}${reported ? ', reported' : ''})`;
      return `${name} reaches ${money(p.targetCents!)}${now}`;
    }
    const verb = {
      accepted: 'you accept',
      started: 'you start',
      done: 'you finish',
      target_reached: 'you finish',
    }[dep.condition];
    return `${verb} “${p.title}”`;
  });
  return `Waiting — starts when ${parts.join(' and ')}`;
}

function logLine(e: ProgressEntry, a: Action, goals: readonly Goal[]) {
  const ahead = e.aheadOfPlan ? ' · ahead of plan' : '';
  if (e.kind === 'contribution')
    return `You reported ${money(e.amountCents!)} to ${bucketName(a.targetBucket ?? '', goals)} · not verified${ahead}`;
  const what = { started: 'starting', stopped: 'stopping', done: 'finishing' }[e.kind];
  return `You reported ${what} · not verified${ahead}`;
}

export function planModel(app: PlanApp, d: Derived): PlanModel {
  const items = app.actions.map((a): ActionItem => {
    const view = d.views.get(a.id)!;
    const entries = app.progress.filter((e) => e.actionId === a.id);
    const balance =
      a.kind === 'contribution' && a.targetBucket
        ? reportedBalance(d, a.targetBucket, app.goalChanges)
        : null;
    const isTarget = view.progress === 'target_reached_reported';
    const name =
      a.targetBucket === RESERVE_BUCKET
        ? 'Reserve'
        : a.targetBucket === INVESTMENTS_BUCKET
          ? 'Investments'
          : 'Home';
    return {
      action: a,
      view,
      status: statusLabel(a, view),
      months:
        a.fromMonth === undefined
          ? null
          : a.throughMonth === undefined || a.throughMonth === a.fromMonth
            ? `Month ${a.fromMonth}`
            : `Months ${a.fromMonth}–${a.throughMonth}`,
      waitingFor: view.readiness === 'waiting' ? waitingText(a, d, app) : null,
      badge: view.aheadOfPlan
        ? isTarget
          ? `${name} target reached · reported ahead of plan`
          : 'reported ahead of plan'
        : null,
      progress:
        balance && balance.balance !== null && a.targetCents
          ? {
              now: money(balance.balance),
              target: money(a.targetCents),
              reported: balance.reported,
              value: Math.min(balance.balance, a.targetCents),
              max: a.targetCents,
            }
          : null,
      log: entries.map((e) => logLine(e, a, app.goals)),
      canStart: (a.kind === 'spending_change' || a.kind === 'contribution') && !a.startReport,
      canReportAmount: a.kind === 'contribution',
      asks: a.kind === 'information' ? (a.requestedField ?? infoField(a)) : null,
    };
  });
  const by = (g: ActionView['group']) => items.filter((i) => i.view.group === g);
  return {
    proposed: items.filter((i) => i.view.decision === 'proposed'),
    nextUp: by('next_up'),
    waiting: by('waiting'),
    done: by('done'),
  };
}

/** buildPlan names information actions `<scenario>:info:<field>`; the field is what we ask for. */
export function infoField(a: Action): FactField | null {
  const m = /:info:([A-Za-z]+)$/.exec(a.id);
  return m && (FACT_FIELDS as string[]).includes(m[1]) ? (m[1] as FactField) : null;
}

// ---- Compare wording ----

const months = (n: number) => `${n} ${n === 1 ? 'month' : 'months'}`;

/** The tradeoff each scenario must state (spec §2.3), worded from its engine result. */
export function tradeoffLines(
  scenario: Scenario,
  s: ScenarioSummary,
  codes: readonly string[],
  goalTargetCents: number | null,
): string[] {
  const out: string[] = [];
  const vs = s.monthsVsTarget;
  if (vs !== null && vs < 0) out.push(`Home cash ready ${months(-vs)} before your target`);
  if (vs === 0) out.push('Home cash ready on your target');
  if (
    !codes.includes('thin_safety_at_purchase') &&
    s.reserveMonth !== null &&
    s.reserveMonth < s.homeMonth &&
    vs !== null &&
    vs <= 0
  )
    out.push('Emergency cash is fully funded before the purchase');
  if (codes.includes('goal_delayed') && vs !== null)
    out.push(`Safest order, but the home goal slips ${months(vs)}`);
  if (codes.includes('thin_safety_at_purchase') && s.post.topUpMonths) {
    const n = s.post.topUpMonths.through - s.post.topUpMonths.from + 1;
    out.push(
      `You'd move in with ${oneDecimal(s.post.runwayMonths)} months of safety and need ${money(s.post.topUpCents)} more, which takes ${months(n)} at the ${money(s.post.roomCents)} post-purchase room`,
    );
  }
  for (const w of s.windows.filter((x) => x.deltaCents < 0))
    out.push(
      `${money(-w.deltaCents)}/mo less ${fieldLabel(w.field)} for months ${w.fromMonth}–${w.throughMonth}`,
    );
  if (codes.includes('smaller_goal')) {
    const override = Object.values(scenario.levers.goalTargetOverrides)[0];
    if (override !== undefined)
      out.push(
        `No lifestyle change, but a ${money(override)} down payment and closing budget${goalTargetCents === null ? '' : ` instead of ${money(goalTargetCents)}`}`,
      );
  }
  if (codes.includes('set_aside_exceeds_post_purchase_room'))
    out.push(
      `After purchase the ${money(s.monthlyCents)} set-aside no longer fits; it drops to the new room, ${money(s.post.roomCents)}, and tops up the reserve first`,
    );
  if (s.unallocatedCents > 0)
    out.push(`${money(s.unallocatedCents)} left set aside, not assigned to any goal`);
  return out;
}

export function compareReady(c: Comparison | null) {
  if (c === null) return false;
  if (c.kind === 'retirement') return c.options.length > 0;
  return c.kind === 'reserve' ? c.rows.length > 0 : c.rows.some((r) => r.summary);
}

// ---- What changed ----

/** Headline figures as shown; a change is any figure whose displayed value differs. */
function headlines(m: PictureModel): Record<string, string> {
  const out: Record<string, string> = {};
  if (m.today.status === 'complete') {
    out['Monthly spending'] = m.today.spending;
    out['Available to save'] = m.today.room;
    if (m.today.unassigned) out['Not yet allocated'] = m.today.unassigned;
  } else if (m.today.status === 'preliminary')
    out['Available to save before missing items'] = m.today.roomBeforeMissing;
  if (m.safety.status === 'ready') {
    const tag = m.safety.reported ? ` (${NOT_VERIFIED})` : '';
    out['Emergency savings'] = `${m.safety.cash}${tag}`;
    out['Months of coverage'] = `${m.safety.runway} months${tag}`;
    out['Reserve target'] = m.safety.target;
    out['Still needed for reserve'] = m.safety.gap;
  }
  if (m.freedom.status === 'ready') {
    const tag = m.freedom.reported ? ` (${NOT_VERIFIED})` : '';
    out['Eligible investments'] = `${m.freedom.investments}${tag}`;
    out['Lifestyle coverage'] = `${m.freedom.funded} of 12 months per year${tag}`;
  }
  for (const g of m.goals) if (g.verdict) out[g.name] = g.verdict;
  return out;
}

export function whatChanged(before: PictureModel, after: PictureModel) {
  const a = headlines(before);
  const b = headlines(after);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys
    .filter((k) => a[k] !== b[k])
    .map((k) => ({ label: k, from: a[k] ?? 'not shown', to: b[k] ?? 'not shown' }));
}

// ---- Findings ----

/**
 * Whether any finding needs the Plan view, its only lasting home. The one exception is the
 * missing-results gap: the Picture already names those inputs as "Needs: …".
 */
export function findingsNeedPlan(findings: readonly Finding[]): boolean {
  return findings.some((f) => f.id !== 'info_gap:results');
}

/** One sentence per finding, using only its figures; "could", never "should" (spec §4.4). */
export function findingText(f: Finding): string {
  const x = f.figures;
  switch (f.rule) {
    case 'deficit':
      return `Spending is ${money(x.shortfallPerMonthCents)} a month above income.`;
    case 'info_gap':
      return f.reasonCodes.includes('debt_rate_unknown')
        ? `We can’t compare paying down your ${money(x.debtBalanceCents)} debt with your other goals until we know its rate.`
        : `Some results are waiting on: ${f.gaps.map(fieldLabel).join(', ')}.`;
    case 'goal_off_target':
      return x.monthsLate === undefined
        ? 'At your planned monthly savings, this goal is not reached within the planning horizon.'
        : `At your planned monthly savings, home cash is ready in month ${x.reachedMonth}, ${months(x.monthsLate)} after your target. You could compare ways to close that.`;
    case 'reserve_gap':
      return `Emergency savings are ${money(x.shortfallCents)} short of the ${money(x.reserveTargetCents)} target (${(x.runwayMonthsTenths / 10).toFixed(1)} months today).`;
    case 'unassigned_room':
      return `${money(x.unassignedRoomCents)} a month available to save isn’t allocated yet.`;
    case 'debt_rate_screen':
      return 'This debt’s rate is at or above the screening level; you could compare paying it down with your goals.';
    default:
      return f.rule.replace(/_/g, ' ');
  }
}
