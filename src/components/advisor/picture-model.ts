import { money } from '@/components/format';
import { RESERVE_BUCKET, bucketBalanceCents } from '@/lib/actions/lifecycle';
import { incompleteBefore } from '@/lib/finance/snapshot';
import type { Trace } from '@/lib/finance/trace';
import type { FactField } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import { GOAL_FIGURE_LABEL } from '@/lib/profile/planning';
import type { GoalChange } from '@/lib/state/contracts';
import type { Derived } from '@/lib/state/derive';
import { fieldLabel, needs, oneDecimal } from './labels';

/**
 * Display model for Today / Safety / Freedom and the goals band. Every figure is an engine
 * result, formatted here; nothing is computed from raw facts, and a missing value is a "Needs: …"
 * state, never $0.
 */
export type TodayModel =
  | {
      status: 'complete';
      income: string;
      spending: string;
      room: string;
      setAside: string | null;
      unassigned: string | null;
      setAsideExceedsRoom: boolean;
      /** Complete but built on unconfirmed or estimated numbers. */
      preliminary: boolean;
    }
  | {
      status: 'preliminary';
      income: string;
      knownSpending: string;
      roomBeforeMissing: string;
      missing: string;
      label: string;
    }
  | { status: 'blocked'; needs: string };

export type SafetyModel =
  | {
      status: 'ready';
      cash: string;
      runway: string;
      budget: string;
      target: string;
      gap: string;
      reported: boolean;
      preliminary: boolean;
    }
  | { status: 'blocked' | 'invalid'; needs: string };

export type FreedomModel =
  | {
      status: 'ready';
      funded: string;
      annualFunding: string;
      investments: string;
      /** The investments balance includes contributions the person reported (never verified). */
      reported: boolean;
      preliminary: boolean;
    }
  | { status: 'blocked' | 'invalid'; needs: string };

export interface GoalModel {
  id: string;
  name: string;
  status: Goal['status'];
  saved: string | null;
  /** The saved amount includes contributions the person reported (never verified). */
  savedReported: boolean;
  target: string | null;
  /** "Home cash ready month 42, 6 months after your target", or null with `needs`. */
  verdict: string | null;
  needs: string | null;
}

export interface PictureModel {
  today: TodayModel;
  safety: SafetyModel;
  freedom: FreedomModel;
  goals: GoalModel[];
  traces: Record<string, Trace>;
}

function preparedNeeds(p: { status: 'blocked'; missing: string[]; conflicts: string[] }) {
  if (p.conflicts.length)
    return `Needs confirmation: ${[...new Set(p.conflicts.map(fieldLabel))].join(', ')}`;
  return needs(p.missing);
}

function today(d: Derived): TodayModel {
  const t = d.engine.today;
  const c = d.inputs.cashflow;
  if (t.status === 'blocked') {
    const missing: FactField[] = [];
    if (c.incomeCents === null) missing.push('takeHomeIncome');
    if (c.necessitiesCents === null) missing.push('essentialSpending');
    return { status: 'blocked', needs: needs(missing) };
  }
  const income = money(c.incomeCents!);
  if (t.status === 'preliminary') {
    const names = t.missing.map(fieldLabel);
    return {
      status: 'preliminary',
      income,
      knownSpending: money(t.knownSpendingCents),
      roomBeforeMissing: money(t.roomBeforeMissingCents),
      missing: names.join(', '),
      label: `Preliminary — missing: ${names.join(', ')}`,
    };
  }
  return {
    status: 'complete',
    income,
    spending: money(t.spendingCents!),
    room: money(t.roomCents!),
    setAside: t.setAsideCents === null ? null : money(t.setAsideCents),
    unassigned: t.unassignedRoomCents === null ? null : money(t.unassignedRoomCents),
    setAsideExceedsRoom: t.setAsideExceedsRoom === true,
    preliminary: d.engine.todayBasis === 'preliminary',
  };
}

function safety(d: Derived): SafetyModel {
  const s = d.engine.safety;
  if (s.status === 'blocked') return { status: 'blocked', needs: preparedNeeds(s) };
  if (s.status === 'invalid') return { status: 'invalid', needs: needs(s.fields) };
  const reported = d.inputs.sources.emergencySavings?.provenance.includes('user_reported_change');
  return {
    status: 'ready',
    cash: money(bucketBalanceCents(d.engine, RESERVE_BUCKET)!),
    runway: oneDecimal(s.input.emergencyRunwayMonths),
    budget: money(s.input.monthlyEmergencyBudgetCents),
    target: money(s.input.reserveTargetCents),
    gap: money(s.input.shortfallCents),
    reported: reported === true,
    preliminary: s.basis === 'preliminary',
  };
}

function freedom(d: Derived): FreedomModel {
  const f = d.engine.freedom;
  if (f.status === 'blocked') return { status: 'blocked', needs: preparedNeeds(f) };
  if (f.status === 'invalid') return { status: 'invalid', needs: needs(f.fields) };
  return {
    status: 'ready',
    funded: oneDecimal(f.input.cappedFundedMonthsPerYear),
    annualFunding: money(f.input.modeledAnnualFundingCents),
    investments:
      d.inputs.freedom.status === 'ready'
        ? money(d.inputs.freedom.input.eligibleInvestmentsCents)
        : '',
    reported:
      d.inputs.sources.eligibleInvestments?.provenance.includes('user_reported_change') === true,
    preliminary: f.basis === 'preliminary',
  };
}

function goalNeeds(g: Goal): string[] {
  const out: string[] = [];
  if (g.targetCents === null) out.push(`${g.name.toLowerCase()} target`);
  if (g.savedCents === null) out.push('amount already saved');
  if (g.home?.currentHousingCents === null) out.push('current rent');
  if (g.home?.ownerHousingCents === null) out.push('housing cost after purchase');
  return out;
}

function goals(d: Derived, all: readonly Goal[], changes: readonly GoalChange[]): GoalModel[] {
  const sim = d.engine.goals;
  return all
    .filter((g) => g.status !== 'discarded')
    .map((g): GoalModel => {
      const base = {
        id: g.id,
        name: g.name,
        status: g.status,
        saved: g.savedCents === null ? null : money(g.savedCents),
        savedReported: changes.some((c) => c.goalId === g.id && c.provenance === 'user_reported'),
        target: g.targetCents === null ? null : money(g.targetCents),
      };
      if (g.status === 'provisional') return { ...base, verdict: null, needs: 'Needs: your OK' };
      // Retirement is measured by Lifestyle coverage, not a lump sum or a funded month.
      if (g.kind === 'retirement') {
        const f = freedom(d);
        const pct = Math.round(d.inputs.assumptions.withdrawalRate * 1000) / 10;
        return f.status === 'ready'
          ? {
              ...base,
              verdict: `Lifestyle coverage today: ${f.funded} of 12 months per year at an illustrative ${pct}% withdrawal rate`,
              needs: null,
            }
          : { ...base, verdict: null, needs: f.needs };
      }
      const own = goalNeeds(g);
      if (own.length) return { ...base, verdict: null, needs: `Needs: ${own.join(', ')}` };
      // An earlier goal missing a figure stops the current path before this one (PR #64).
      const earlier = incompleteBefore(d.inputs, g.id).flatMap((x) => {
        const name = all.find((o) => o.id === x.goalId)?.name ?? 'an earlier goal';
        return x.missing.map((m) => `${GOAL_FIGURE_LABEL[m]} for ${name}`);
      });
      if (earlier.length)
        return {
          ...base,
          verdict: null,
          needs: `Needs: ${earlier.join(', ')} (earlier on your current path)`,
        };
      const f = d.engine.feasibility;
      if (f.status === 'infeasible')
        return {
          ...base,
          verdict: null,
          needs: `Your ${money(f.setAsideCents)} set-aside is more than this month’s room of ${money(f.roomCents)}, so no date is shown. Reassess the set-aside or spending first.`,
        };
      if (!sim) {
        const missing: string[] = [];
        if (d.inputs.setAsideCents === null) missing.push('savingsContribution');
        const t = d.engine.today;
        if (t.status === 'preliminary') missing.push(...t.missing);
        if (t.status === 'blocked') {
          if (d.inputs.cashflow.incomeCents === null) missing.push('takeHomeIncome');
          if (d.inputs.cashflow.necessitiesCents === null) missing.push('essentialSpending');
        }
        const s = d.engine.safety;
        if (s.status === 'blocked') missing.push(...s.missing, ...s.conflicts);
        return { ...base, verdict: null, needs: needs(missing) };
      }
      const reached = sim.reachedMonth[g.id];
      const input = d.inputs.goals.find((x) => x.status === 'ready' && x.input.goalId === g.id);
      const deadline = input?.status === 'ready' ? input.input.deadlineMonth : null;
      const cash = g.kind === 'home' ? 'Home cash ready' : `${g.name} funded`;
      if (reached === null || reached === undefined)
        return { ...base, verdict: `${cash}: not within the planning horizon`, needs: null };
      const when =
        reached === 0
          ? `${cash} already`
          : `${cash} month ${reached}${d.engine.goalsBasis === 'preliminary' ? ' (preliminary)' : ''}`;
      if (deadline === null) return { ...base, verdict: when, needs: null };
      const delta = reached - deadline;
      const verdict =
        delta === 0
          ? `${when}, on your target`
          : delta > 0
            ? `${when}, ${delta} ${delta === 1 ? 'month' : 'months'} after your target`
            : `${when}, ${-delta} ${delta === -1 ? 'month' : 'months'} before your target`;
      return { ...base, verdict, needs: null };
    });
}

export function pictureModel(
  d: Derived,
  allGoals: readonly Goal[],
  goalChanges: readonly GoalChange[] = [],
): PictureModel {
  return {
    today: today(d),
    safety: safety(d),
    freedom: freedom(d),
    goals: goals(d, allGoals, goalChanges),
    traces: d.engine.traces,
  };
}

export const GOAL_QUESTION = 'What would you like your money to help you accomplish?';

/**
 * The advisor's first line. Finances-first, it reads Today and Safety in one sentence from engine
 * figures and names what is missing; goal-first (or with nothing yet), it asks about goals.
 */
export function opener(m: PictureModel): string {
  const parts: string[] = [];
  if (m.today.status === 'complete')
    parts.push(
      `Today ${m.today.spending} goes out each month, leaving ${m.today.room} available to save`,
    );
  else if (m.today.status === 'preliminary')
    parts.push(
      `Before ${m.today.missing}, you have ${m.today.roomBeforeMissing} available to save each month (preliminary)`,
    );
  if (m.safety.status === 'ready')
    parts.push(`your emergency savings cover ${m.safety.runway} months of a hard-month budget`);
  if (!parts.length) return GOAL_QUESTION;
  const missing = [m.today, m.safety, m.freedom]
    .flatMap((x) => ('needs' in x ? [x.needs.replace(/^Needs: /, '')] : []))
    .concat(m.today.status === 'preliminary' ? [m.today.missing] : []);
  const still = missing.length ? ` Still missing: ${[...new Set(missing)].join('; ')}.` : '';
  return `${parts.join(', and ')}.${still} ${GOAL_QUESTION}`;
}
