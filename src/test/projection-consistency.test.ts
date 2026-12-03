import { describe, expect, it } from 'vitest';
import { proposeScenario } from '@/lib/advisor/intent-effects';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { answerLine } from '@/lib/intake/response-selection';
import type { Goal } from '@/lib/profile/goals';
import { activeComparison, type HomeComparison } from '@/lib/state/compare';
import type { AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import type { AppAction } from '@/lib/state/reducer';
import { play } from './eval/harness';
import { homeConfirmed } from './eval/starts';

/**
 * PR #64. Figures worked by hand from the guided household: $1,500 planned savings a month;
 * emergency cash $12,000 of a $30,000 target (12 months to fill); the home needs $60,000 with
 * $15,000 saved (30 months). With a $9,000 education goal first (6 months) the current path is
 * reserve month 12, education month 18, home month 48; home alone after the reserve is month 42.
 */
const EDUCATION = (priority: number): Goal => ({
  id: 'goal_education',
  kind: 'education',
  name: 'Education fund',
  targetCents: 900_000,
  savedCents: 0,
  targetMonth: null,
  priority,
  status: 'confirmed',
  proposedBy: 'user',
  confirmedAt: '2026-11-01T12:00:00.000Z',
  recordedAt: '2026-11-01T12:00:00.000Z',
});
/** The confirmed home household with the education goal at `priority` (home is priority 2). */
function withEducation(priority: number): AppState {
  const app = homeConfirmed();
  return { ...app, goals: [...app.goals.map((g) => ({ ...g, priority: 2 })), EDUCATION(priority)] };
}
const HOME_ID = 'goal:home';
const views = (app: AppState) => {
  const d = derive(app);
  return {
    picture: d.engine.goals?.reachedMonth[HOME_ID] ?? null,
    comparison: activeComparison(app, d) as HomeComparison,
    chat: answerLine('When will the home cash be ready?', contextFromApp(app, null)) ?? '',
  };
};
const row = (c: HomeComparison, id: string) => c.rows.find((r) => r.scenario.id === id)!;

describe('PR #64: Chat, Picture and Plan agree on the current path with several goals', () => {
  it('education first: no home-only "Current path"; all three say month 48', () => {
    const v = views(withEducation(1));
    expect(v.picture).toBe(48);
    const a = row(v.comparison, 'A');
    expect(a.outcome).toEqual({ status: 'unavailable', reason: 'goal_order' });
    expect(a.summary).toBeUndefined();
    expect(v.comparison.currentPath).toEqual({ homeMonth: 48, savesFirst: ['Education fund'] });
    expect(v.chat).toMatch(/month 48/);
    expect(v.chat).not.toMatch(/month 42/);
    expect(v.chat).toMatch(/Education fund/);
  });

  it('the withheld current path cannot be chosen as a plan', () => {
    const app = withEducation(1);
    const d = derive(app);
    const out: AppAction[] = [];
    expect(proposeScenario(activeComparison(app, d)!, 'A', d.findings, (x) => out.push(x))).toBe(
      false,
    );
    expect(out).toEqual([]);
  });

  it('alternatives stay, never labeled as the current path', () => {
    const c = views(withEducation(1)).comparison;
    for (const id of ['B', 'C', 'D']) {
      expect(row(c, id).outcome.status).toBe('ready');
      expect(row(c, id).scenario.label).not.toMatch(/current path/i);
    }
  });

  it('education after the home: the current path is option A again, month 42 everywhere', () => {
    const v = views(withEducation(3));
    expect(v.picture).toBe(42);
    expect(row(v.comparison, 'A').summary?.homeMonth).toBe(42);
    expect(v.comparison.currentPath).toBeNull();
    expect(v.chat).toMatch(/month 42/);
  });

  it('a single home goal keeps its results: A 42, B 30, C 32, D 36', () => {
    const v = views(homeConfirmed());
    expect(v.picture).toBe(42);
    expect(v.comparison.rows.map((r) => [r.scenario.id, r.summary?.homeMonth])).toEqual([
      ['A', 42],
      ['B', 30],
      ['C', 32],
      ['D', 36],
    ]);
    expect(v.comparison.currentPath).toBeNull();
  });
});

describe('PR #64: housing costs that leave $0 necessities after the purchase', () => {
  /** Necessities $2,000, rent $2,000 ending at purchase, owner cost $0: all valid inputs. */
  function zeroOwnerCost(): AppState {
    const app = play(homeConfirmed(), {
      type: 'recordManual',
      entries: [{ field: 'essentialSpending', value: 200_000, period: 'monthly' }],
    });
    const home = app.goals.find((g) => g.kind === 'home')!;
    return play(app, {
      type: 'updateGoal',
      id: home.id,
      patch: { home: { currentHousingCents: 200_000, ownerHousingCents: 0 } },
    });
  }

  it('the comparison is unavailable, never a crash and never an invented figure', () => {
    const app = zeroOwnerCost();
    const d = derive(app);
    const c = activeComparison(app, d) as HomeComparison;
    for (const r of c.rows) {
      expect(r.outcome).toEqual({ status: 'unavailable', reason: 'post_purchase_budget' });
      expect(r.summary).toBeUndefined();
    }
    // Today and Safety still work from the confirmed numbers ($8,500 − $4,200 = $4,300).
    expect(d.engine.today.roomCents).toBe(430_000);
    expect(d.engine.safety.status).toBe('ready');
    // The person's values are unchanged.
    const home = app.goals.find((g) => g.kind === 'home')!;
    expect(home.home).toEqual({ currentHousingCents: 200_000, ownerHousingCents: 0 });
  });

  it('Chat says why the home cannot be timed, without a month', () => {
    const line = answerLine(
      'When will the home cash be ready?',
      contextFromApp(zeroOwnerCost(), null),
    );
    expect(line).toMatch(/housing cost after the purchase/i);
    expect(line).not.toMatch(/month \d/);
  });

  it('an ordinary positive owner cost still compares normally', () => {
    const c = views(homeConfirmed()).comparison;
    expect(c.rows.every((r) => r.outcome.status === 'ready')).toBe(true);
  });
});
