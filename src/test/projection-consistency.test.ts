import { describe, expect, it } from 'vitest';
import { actionView } from '@/lib/actions/contracts';
import { proposeScenario } from '@/lib/advisor/intent-effects';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { answerLine } from '@/lib/intake/response-selection';
import { pictureModel } from '@/components/advisor/picture-model';
import type { Goal } from '@/lib/profile/goals';
import { activeComparison, type HomeComparison } from '@/lib/state/compare';
import type { AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, defaultDeps, type AppAction } from '@/lib/state/reducer';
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
    expect(v.comparison.currentPath).toEqual({
      homeMonth: 48,
      savesFirst: ['Education fund'],
      waitingOn: [],
    });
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

/**
 * PR #64 remediation. A confirmed goal that comes before the home but is missing a figure (here,
 * the amount already saved) stops the current path there: no home month is shown or offered as
 * option A until it is known, and the unknown amount is never treated as $0. Figures worked by
 * hand: saved $0 gives reserve month 12, education month 18 (+6), home month 48 (+30); education
 * fully saved ($9,000 of $9,000) adds no months, so the home stays at month 42.
 */
const educationWith = (
  savedCents: number | null,
  priority = 1,
  id = 'goal_education',
  name = 'Education fund',
): Goal => ({ ...EDUCATION(priority), id, name, savedCents });
function household(...extra: Goal[]): AppState {
  const app = homeConfirmed();
  return { ...app, goals: [...app.goals.map((g) => ({ ...g, priority: 2 })), ...extra] };
}
const card = (app: AppState, name: string) =>
  pictureModel(derive(app), app.goals).goals.find((g) =>
    name === 'home' ? g.id === HOME_ID : g.name === name,
  )!;

describe('PR #64 remediation: an incomplete goal before the home', () => {
  it('saved amount unknown: no home month anywhere, option A withheld, Chat asks for it', () => {
    const app = household(educationWith(null));
    const v = views(app);
    expect(v.picture).toBeNull();
    expect(card(app, 'Education fund').needs).toBe('Needs: amount already saved');
    const home = card(app, 'home');
    expect(home.verdict).toBeNull();
    expect(home.needs).toMatch(/Education fund/);
    expect(home.needs).not.toMatch(/month/i);
    expect(row(v.comparison, 'A').outcome).toEqual({ status: 'unavailable', reason: 'goal_order' });
    expect(v.comparison.currentPath?.homeMonth).toBeNull();
    expect(v.chat).not.toMatch(/month \d/);
    expect(v.chat).toMatch(/already saved for the Education fund\?/);
    // Nothing the person confirmed changes.
    expect(app.goals.find((g) => g.id === 'goal_education')?.savedCents).toBeNull();
  });

  it('saved amount confirmed at $0: reserve 12, education 18, home 48 in every view', () => {
    const app = household(educationWith(0));
    const d = derive(app);
    expect(d.engine.goals?.reachedMonth).toMatchObject({ goal_education: 18, [HOME_ID]: 48 });
    expect(d.engine.goals?.reachedMonth.reserve ?? 12).toBe(12);
    const v = views(app);
    expect(card(app, 'home').verdict).toMatch(/month 48/);
    expect(v.comparison.currentPath?.homeMonth).toBe(48);
    expect(v.chat).toMatch(/month 48/);
  });

  it('education fully saved: no delay, the home stays at month 42', () => {
    const v = views(household(educationWith(900_000)));
    expect(v.picture).toBe(42);
    expect(v.comparison.currentPath?.homeMonth).toBe(42);
    expect(v.chat).toMatch(/month 42/);
  });

  it('education after the home with its saved amount unknown: home month 42, A offered', () => {
    const app = household(educationWith(null, 3));
    const v = views(app);
    expect(v.picture).toBe(42);
    expect(row(v.comparison, 'A').summary?.homeMonth).toBe(42);
    expect(v.comparison.currentPath).toBeNull();
    expect(v.chat).toMatch(/month 42/);
    expect(card(app, 'home').verdict).toMatch(/month 42/);
  });

  it('two incomplete goals before the home: both named, one question at a time', () => {
    const app = household(
      educationWith(null),
      educationWith(null, 1, 'goal_wedding', 'Wedding fund'),
    );
    const v = views(app);
    expect(v.picture).toBeNull();
    expect(row(v.comparison, 'A').outcome.status).toBe('unavailable');
    expect(v.comparison.currentPath?.homeMonth).toBeNull();
    expect(v.chat).toMatch(/Education fund/);
    expect(v.chat).toMatch(/Wedding fund/);
    expect(v.chat.match(/\?/g)).toHaveLength(1);
    expect(card(app, 'home').needs).toMatch(/Education fund.*Wedding fund/);
  });

  it('an option A step proposed before education was added cannot be accepted after', () => {
    const reducer = createAppReducer(defaultDeps);
    const start = homeConfirmed();
    const d0 = derive(start);
    const chosen: AppAction[] = [];
    expect(
      proposeScenario(activeComparison(start, d0)!, 'A', d0.findings, (a) => chosen.push(a)),
    ).toBe(true);
    const proposed = chosen.reduce(reducer, { app: start, notices: [], hydrated: true }).app;
    const later = { ...proposed, goals: household(educationWith(null)).goals };
    const after = reducer(
      { app: later, notices: [], hydrated: true },
      {
        type: 'decide',
        id: 'A:reserve',
        decision: 'accepted',
      },
    );
    expect(after.app.actions.find((a) => a.id === 'A:reserve')?.decision).toBe('proposed');
    expect(after.notices.join(' ')).toMatch(/numbers changed/i);
    // And it cannot be proposed fresh.
    const d = derive(later);
    expect(proposeScenario(activeComparison(later, d)!, 'A', d.findings, () => {})).toBe(false);
  });

  it('options B to D stay as alternatives for the home alone, never the current path', () => {
    const v = views(household(educationWith(null)));
    for (const id of ['B', 'C', 'D']) {
      expect(row(v.comparison, id).outcome.status).toBe('ready');
      expect(row(v.comparison, id).scenario.label).not.toMatch(/current path/i);
    }
    const ctx = contextFromApp(household(educationWith(null)), null);
    expect(answerLine('When is the home cash ready on option B?', ctx)).toMatch(/option B/i);
  });
});

/**
 * PR #64, second remediation. Known balances are today's facts; the current-path timeline is a
 * forecast. An earlier goal missing its saved amount stops the forecast, never the balances.
 * Figures worked by hand: the home has $15,000 of $60,000; option B (home first, reserve
 * unchanged) reaches the home in month 30 ($45,000 at $1,500 a month); a reported $45,000
 * contribution brings the home to $60,000, its target, which the top-up waits on.
 */
describe('PR #64: balances stay known when the current path cannot be timed', () => {
  const reducer = createAppReducer(defaultDeps);
  const HOME_STEP = 'B:goal:goal:home';
  const TOPUP = 'B:topup';
  function acceptedB(app: AppState) {
    const d = derive(app);
    const chosen: AppAction[] = [];
    expect(proposeScenario(activeComparison(app, d)!, 'B', d.findings, (a) => chosen.push(a))).toBe(
      true,
    );
    const proposed = chosen.reduce(reducer, { app, notices: [], hydrated: true });
    return proposed.app.actions
      .map((a): AppAction => ({ type: 'decide', id: a.id, decision: 'accepted' }))
      .reduce(reducer, proposed);
  }
  const report = (s: ReturnType<typeof acceptedB>, cents: number, expected: number) =>
    reducer(s, {
      type: 'reportContribution',
      id: HOME_STEP,
      amountCents: cents,
      operationId: 'report_home_45000',
      expectedBalanceCents: expected,
    });
  function stepViews(app: AppState) {
    const ctx = { actions: app.actions, engine: derive(app).engine, planMonth: 1 };
    return Object.fromEntries(app.actions.map((a) => [a.id, actionView(a, ctx)]));
  }

  it('education saved unknown: a reported $45,000 brings the home to target; the top-up is ready', () => {
    const start = household(educationWith(null));
    // Option B plans for the home alone and works without the education figure.
    expect(row(views(start).comparison, 'B').summary?.homeMonth).toBe(30);
    expect(derive(start).engine.balances[HOME_ID]).toBe(1_500_000);

    const accepted = acceptedB(start);
    expect(accepted.notices).toEqual([]);
    expect(stepViews(accepted.app)[TOPUP].readiness).toBe('waiting');

    const after = report(accepted, 4_500_000, 1_500_000);
    expect(after.app.goals.find((g) => g.id === HOME_ID)?.savedCents).toBe(6_000_000);
    expect(derive(after.app).engine.balances[HOME_ID]).toBe(6_000_000);
    const v = stepViews(after.app);
    expect(v[HOME_STEP].progress).toBe('target_reached_reported');
    expect(v[TOPUP]).toMatchObject({ readiness: 'ready', progress: 'not_started' });

    // The forecast still waits on education; nothing treats its unknown amount as $0.
    const now = views(after.app);
    expect(now.picture).toBeNull();
    expect(row(now.comparison, 'A').outcome.status).toBe('unavailable');
    expect(now.comparison.currentPath?.homeMonth).toBeNull();
    expect(now.chat).toMatch(/already saved for the Education fund\?/);
    expect(after.app.goals.find((g) => g.id === 'goal_education')?.savedCents).toBeNull();

    // Accepted steps and the report are kept as they were; only the progress record is added.
    const strip = (app: AppState) =>
      app.actions.map(({ id, decision, kind, amountCents, targetCents, targetBucket }) => ({
        id,
        decision,
        kind,
        amountCents,
        targetCents,
        targetBucket,
      }));
    expect(strip(after.app)).toEqual(strip(accepted.app));
    expect(after.app.progress.slice(accepted.app.progress.length)).toHaveLength(1);
    // Reporting the same operation again changes nothing.
    expect(report(after, 4_500_000, 1_500_000).app.progress).toEqual(after.app.progress);
  });

  it('two incomplete earlier goals: the home balance is still known, the forecast still waits', () => {
    const app = household(
      educationWith(null),
      educationWith(null, 1, 'goal_wedding', 'Wedding fund'),
    );
    const d = derive(app);
    expect(d.engine.balances[HOME_ID]).toBe(1_500_000);
    expect(d.engine.goals).toBeNull();
    expect(views(app).comparison.currentPath?.homeMonth).toBeNull();
  });

  it('entering education saved as $0 through the reducer restores month 48 everywhere', () => {
    const s = reducer(
      { app: household(educationWith(null)), notices: [], hydrated: true },
      { type: 'updateGoal', id: 'goal_education', patch: { savedCents: 0 } },
    );
    const v = views(s.app);
    expect(v.picture).toBe(48);
    expect(v.comparison.currentPath?.homeMonth).toBe(48);
    expect(v.chat).toMatch(/month 48/);
    expect(derive(s.app).engine.balances).toMatchObject({
      goal_education: 0,
      [HOME_ID]: 1_500_000,
    });
  });

  it('entering education as fully saved through the reducer gives month 42', () => {
    const s = reducer(
      { app: household(educationWith(null)), notices: [], hydrated: true },
      { type: 'updateGoal', id: 'goal_education', patch: { savedCents: 900_000 } },
    );
    const v = views(s.app);
    expect(v.picture).toBe(42);
    expect(v.comparison.currentPath?.homeMonth).toBe(42);
  });
});
