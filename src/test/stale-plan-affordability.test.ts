import { describe, expect, it } from 'vitest';
import {
  draftActions,
  intentEffects,
  proposeScenario,
  sentBasis,
  type Effect,
} from '@/lib/advisor/intent-effects';
import { activeComparison } from '@/lib/state/compare';
import type { AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { planStatus } from '@/lib/state/plan-status';
import { createAppReducer, defaultDeps, type AppAction } from '@/lib/state/reducer';
import { emergencyAccepted, emergencyConfirmed, homeConfirmed } from './eval/starts';

/**
 * PR #63: a proposed step is accepted only if it still fits the person's current confirmed
 * numbers. Figures worked by hand from the guided household: $6,200 monthly spending ($4,000
 * necessities, $500 bills, $1,000 meals and fun, $700 travel), $1,500 planned savings. Take-home
 * $8,500 leaves $2,300 to save; $7,000 leaves $800; $6,200 leaves $0; necessities of $5,000 leave
 * $1,300. Option A sets aside the planned $1,500 a month, so it fits only the first.
 */
const reducer = createAppReducer(defaultDeps);
function run(app: AppState, ...actions: AppAction[]) {
  return actions.reduce(reducer, { app, notices: [], hydrated: true });
}
function choose(app: AppState, optionId: string): AppState {
  const d = derive(app);
  const chosen: AppAction[] = [];
  if (!proposeScenario(activeComparison(app, d)!, optionId, d.findings, (a) => chosen.push(a)))
    throw new Error(`cannot choose ${optionId}`);
  return run(app, ...chosen).app;
}
const income = (cents: number): AppAction => ({
  type: 'recordManual',
  entries: [{ field: 'takeHomeIncome', value: cents, period: 'monthly' }],
});
const accept = (id: string): AppAction => ({ type: 'decide', id, decision: 'accepted' });
const decisionOf = (app: AppState, id: string) => app.actions.find((a) => a.id === id)?.decision;
const room = (app: AppState) => derive(app).engine.today.roomCents;

describe('PR #63: accepting a step checks it against current confirmed numbers', () => {
  it('a proposed $1,500 step cannot be accepted after income drops to $6,200 ($0 to save)', () => {
    const proposed = choose(homeConfirmed(), 'A');
    const step = proposed.actions.find((a) => a.id === 'A:reserve')!;
    expect(step.amountCents).toBe(150_000);
    const changed = run(proposed, income(620_000)).app;
    expect(room(changed)).toBe(0);
    for (const id of ['A:reserve', 'A:goal:goal:home', 'A:topup']) {
      const after = run(changed, accept(id));
      expect(decisionOf(after.app, id)).toBe('proposed');
      expect(after.notices.join(' ')).toMatch(/numbers changed/i);
    }
    // "Accept the required steps" refused for one reason shows that reason once.
    const all = run(changed, accept('A:reserve'), accept('A:goal:goal:home'), accept('A:topup'));
    expect(all.notices).toHaveLength(1);
  });

  it('unchanged numbers: every step of option A is accepted as before', () => {
    const proposed = choose(homeConfirmed(), 'A');
    const ids = proposed.actions.map((a) => a.id);
    const after = run(proposed, ...ids.map(accept));
    expect(after.notices).toEqual([]);
    expect(ids.map((id) => decisionOf(after.app, id))).toEqual(ids.map(() => 'accepted'));
  });

  it('income falls to $7,000 ($800 to save) between proposal and acceptance', () => {
    const changed = run(choose(homeConfirmed(), 'A'), income(700_000)).app;
    expect(room(changed)).toBe(80_000);
    const after = run(changed, accept('A:reserve'));
    expect(decisionOf(after.app, 'A:reserve')).toBe('proposed');
  });

  it('necessities rise to $5,000 ($1,300 to save) after the $1,500 step is proposed', () => {
    const proposed = choose(emergencyConfirmed(), 'planned');
    const changed = run(proposed, {
      type: 'recordManual',
      entries: [{ field: 'essentialSpending', value: 500_000, period: 'monthly' }],
    }).app;
    expect(room(changed)).toBe(130_000);
    const after = run(changed, accept('planned:reserve'));
    expect(decisionOf(after.app, 'planned:reserve')).toBe('proposed');
    expect(after.notices.join(' ')).toMatch(/numbers changed/i);
  });

  it('steps that need no monthly savings stay acceptable: information and a spending cut', () => {
    const changed = run(choose(homeConfirmed(), 'C'), income(620_000)).app;
    const after = run(
      changed,
      accept('C:info:debtInterestRate'),
      accept('C:cut:discretionaryTravelSpending'),
      accept('C:reserve'),
    );
    expect(decisionOf(after.app, 'C:info:debtInterestRate')).toBe('accepted');
    expect(decisionOf(after.app, 'C:cut:discretionaryTravelSpending')).toBe('accepted');
    expect(decisionOf(after.app, 'C:reserve')).toBe('proposed');
  });

  it('an accepted step is never rewritten when income drops; the plan is flagged instead', () => {
    const accepted = emergencyAccepted();
    const before = accepted.actions.find((a) => a.id === 'planned:reserve')!;
    const changed = run(accepted, income(620_000)).app;
    expect(changed.actions.find((a) => a.id === 'planned:reserve')).toEqual(before);
    const d = derive(changed);
    expect(planStatus(changed, activeComparison(changed, d), d.findings, d.inputs).status).toBe(
      'infeasible',
    );
  });

  it('the accept card says why, and changes nothing, when the step no longer fits', () => {
    const changed = run(choose(emergencyConfirmed(), 'planned'), income(620_000)).app;
    const result = draftActions({ kind: 'accept', stepId: 'planned:reserve' }, changed);
    expect(typeof result).toBe('string');
    expect(result).toMatch(/numbers changed/i);
  });
});

describe('PR #63: a reply that lands after the numbers changed', () => {
  function effects(
    sent: AppState,
    now: AppState,
    intents: Parameters<typeof intentEffects>[0],
  ): Effect[] {
    const d = derive(now);
    return intentEffects(intents, {
      app: now,
      comparison: activeComparison(now, d),
      findings: d.findings,
      newOperationId: () => 'report_test',
      sent: sentBasis(sent, null),
    });
  }
  const dispatched = (e: Effect[]) => e.flatMap((x) => (x.kind === 'dispatch' ? [x.action] : []));

  it('the delayed "go with A" proposes nothing after income drops, and says why', () => {
    const sent = homeConfirmed();
    const now = run(sent, income(620_000)).app;
    const out = effects(sent, now, [{ type: 'propose_actions', scenarioId: 'A' }]);
    expect(dispatched(out)).toEqual([]);
    const stale = out.find((x) => x.kind === 'stale');
    expect(stale && stale.kind === 'stale' && stale.text).toMatch(/numbers changed/);
    // Plan opens on today's options, so the person can choose again.
    expect(out).toContainEqual({ kind: 'compareOpen', open: true });
    expect(out).toContainEqual({ kind: 'tab', tab: 'plan' });
  });

  it('with accepted steps, the late choice asks nothing (no replace card) and keeps them', () => {
    const sent = emergencyAccepted();
    const now = run(sent, income(620_000)).app;
    const out = effects(sent, now, [{ type: 'propose_actions', scenarioId: 'all' }]);
    expect(out.some((x) => x.kind === 'draft')).toBe(false);
    expect(dispatched(out)).toEqual([]);
  });

  it('unchanged numbers: the same reply proposes option A as before', () => {
    const app = homeConfirmed();
    const out = effects(app, app, [{ type: 'propose_actions', scenarioId: 'A' }]);
    expect(out.some((x) => x.kind === 'stale')).toBe(false);
    expect(dispatched(out).map((a) => a.type)).toEqual([
      'setScenarios',
      'selectScenario',
      'proposePlan',
    ]);
  });

  it('navigation still works in a late reply: show and compare move the view', () => {
    const sent = homeConfirmed();
    const now = run(sent, income(620_000)).app;
    const out = effects(sent, now, [
      { type: 'show', view: 'today' },
      { type: 'compare', scenarioIds: ['A', 'B', 'C', 'D'] },
    ]);
    expect(out).toEqual([
      { kind: 'tab', tab: 'picture' },
      { kind: 'compareOpen', open: true },
      { kind: 'planAsked' },
      { kind: 'tab', tab: 'plan' },
    ]);
  });

  it('a retried reply proposes the same steps once, never two copies', () => {
    const app = homeConfirmed();
    const intents = [{ type: 'propose_actions', scenarioId: 'A' } as const];
    const once = run(app, ...dispatched(effects(app, app, intents))).app;
    const twice = run(once, ...dispatched(effects(once, once, intents))).app;
    expect(twice.actions.map((a) => a.id)).toEqual(once.actions.map((a) => a.id));
    expect(new Set(twice.actions.map((a) => a.id)).size).toBe(twice.actions.length);
  });
});
