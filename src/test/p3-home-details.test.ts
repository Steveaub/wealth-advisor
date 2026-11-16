import { describe, expect, it } from 'vitest';
import { proposalsFrom, staleGoalIds } from '@/components/advisor/advisor-bridge';
import { goalDetails } from '@/components/advisor/labels';
import type { AdvisorContext } from '@/lib/advisor/engine-context';
import { homeGoalDetails } from '@/lib/advisor/home-details';
import type { Goal } from '@/lib/profile/goals';
import { toAdvisorState } from '@/lib/advisor/state-wire';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { createAppReducer, defaultDeps, type AppAction } from '@/lib/state/reducer';

/**
 * P3 (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md): home-goal details from the person's words.
 * Every expected amount is the person's own figure in cents; nothing is computed.
 */
const goal = (over: Partial<AdvisorContext['goals'][number]> = {}) => ({
  id: 'goal_home',
  kind: 'home',
  name: 'Buy a home',
  status: 'confirmed',
  targetCents: 6_000_000,
  savedCents: null,
  targetMonth: null,
  ...over,
});
const ctx = (goals = [goal()]) => ({ goals }) as unknown as AdvisorContext;
const read = (message: string, c = ctx()) => homeGoalDetails(message, c, [], 'turn_a');
const values = (message: string, c = ctx()) =>
  Object.assign(
    {},
    ...read(message, c).goals.map(({ savedCents, currentHousingCents, ownerHousingCents }) => ({
      ...(savedCents !== undefined ? { savedCents } : {}),
      ...(currentHousingCents !== undefined ? { currentHousingCents } : {}),
      ...(ownerHousingCents !== undefined ? { ownerHousingCents } : {}),
    })),
  );

describe('reading home-goal details', () => {
  it('three details in one message, each from its own clause', () => {
    const message =
      'We’ve saved $20,000 toward the down payment, our rent is $2,000 a month, and we expect housing costs of about $2,600 a month after buying.';
    expect(values(message)).toEqual({
      savedCents: 2_000_000,
      currentHousingCents: 200_000,
      ownerHousingCents: 260_000,
    });
    // Every proposal is for the one home goal, quoting the person's own words.
    for (const g of read(message).goals) {
      expect(g.id).toBe('goal_home');
      expect(message).toContain(g.evidence);
      expect(g.targetInMonths).toBeUndefined();
    }
  });

  for (const [message, want] of [
    ['After buying, housing will cost about $2,600 monthly.', { ownerHousingCents: 260_000 }],
    ['Once we own, the mortgage will be $2,400 a month.', { ownerHousingCents: 240_000 }],
    ['We have $15,000 saved for the house.', { savedCents: 1_500_000 }],
    ['Rent is $1,800 per month.', { currentHousingCents: 180_000 }],
  ] as const)
    it(`“${message}”`, () => expect(values(message)).toEqual(want));

  for (const message of [
    // A contribution, a wish or target, a price, a question, a negation, emergency money.
    'We put $500 toward the down payment this month.',
    'We want to save $20,000 for the down payment.',
    'We need $60,000 for the down payment.',
    'The house costs $400,000.',
    'Would rent be $2,000 a month after we move?',
    'We have not saved $20,000 for the house.',
    'Our house emergency fund is $6,000.',
    'We have $12,000 in emergency savings.',
    // Codex PR #57 (8bd6334 read each of these as money saved for the home).
    'We have found a house priced at $400,000.',
    'We’ve set aside $500 for the down payment this month.',
    'We have $12,000 in emergency savings rather than a down payment.',
    'Rather than a down payment, we have $12,000 for emergencies.',
    'The house is listed at $350,000.',
  ])
    it(`nothing for “${message}”`, () => expect(read(message).goals).toEqual([]));

  for (const [message, saved] of [
    // Positive controls: money stated as already saved or held for the home.
    ['We have $12,000 in emergency savings and $20,000 saved for the house.', 2_000_000],
    ['Our down payment savings are $25,000.', 2_500_000],
    ['For the house we have about $18,000.', 1_800_000],
    ['The house is listed at $350,000 and we have $40,000 for the down payment.', 4_000_000],
  ] as const)
    it(`saved ${saved / 100} for “${message}”`, () =>
      expect(values(message)).toEqual({ savedCents: saved }));

  it('a contribution is asked about, unless the turn already offers to record it', () => {
    const said = 'We’ve set aside $500 for the down payment this month.';
    expect(read(said).question).toMatch(/haven’t noted the \$500 as saved for the home/);
    expect(read('We save $500 a month for the house.').question).toMatch(/in total now\?/);
    // A report card for that amount is the existing contribution workflow: no second question.
    expect(homeGoalDetails(said, ctx(), [], 'turn_a', [50_000]).question).toBeNull();
  });

  it('a missing or other period is asked about, never assumed or converted', () => {
    expect(read('Our rent is $2,000.').question).toBe('Is the $2,000 rent per month?');
    const yearly = read('Our rent is $24,000 a year.');
    expect(yearly.goals).toEqual([]);
    expect(yearly.question).toMatch(
      /don’t convert a year amounts\. What is the \$24,000 rent per month\?/,
    );
  });

  it('two amounts for one detail: neither is used, and the person is asked', () => {
    const r = read('Our rent is $2,000 a month and the other rent is $1,500 a month.');
    expect(r.goals).toEqual([]);
    expect(r.question).toMatch(/more than one amount for the rent/);
  });

  it('several home goals, or none: nothing is assigned', () => {
    const two = ctx([goal(), goal({ id: 'goal_cabin', name: 'Lake cabin' })]);
    expect(read('We’ve saved $20,000 toward the down payment.', two).goals).toEqual([]);
    expect(read('We’ve saved $20,000 toward the down payment.', two).question).toMatch(
      /more than one home goal/,
    );
    expect(read('We’ve saved $20,000 toward the down payment.', ctx([])).goals).toEqual([]);
    // Rent alone is an ordinary expense: with no home goal, nothing is asked.
    expect(read('Our rent is $2,000 a month.', ctx([])).question).toBeNull();
    // A discarded goal does not count.
    expect(read('Our rent is $2,000 a month.', ctx([goal({ status: 'discarded' })])).goals).toEqual(
      [],
    );
  });

  it('a home goal proposed in the same message receives the details', () => {
    const r = homeGoalDetails(
      'We want to buy a house. We’ve saved $20,000 toward the down payment.',
      ctx([]),
      [{ id: 'goal_new', kind: 'home', name: 'Buy a house', evidence: 'buy a house', turnId: 't' }],
      'turn_a',
    );
    expect(r.goals).toEqual([expect.objectContaining({ id: 'goal_new', savedCents: 2_000_000 })]);
  });
});

describe('the goal reducer and bridge keep one canonical goal', () => {
  const NOW = new Date('2026-11-02T12:00:00Z');
  let n = 0;
  const newId = (p: string) => `${p}_${'abcdefghij'[n++ % 10]}`;
  const reducer = createAppReducer({ ...defaultDeps, now: () => NOW, newId });
  const play = (app: AppState, ...actions: AppAction[]) =>
    actions.reduce(reducer, { app, notices: [], hydrated: true });
  const confirmed: Goal = {
    id: 'goal_home',
    kind: 'home',
    name: 'Buy a home',
    targetCents: 6_000_000,
    savedCents: null,
    targetMonth: null,
    priority: 1,
    home: { currentHousingCents: null, ownerHousingCents: null },
    status: 'provisional',
    proposedBy: 'user',
    recordedAt: '2026-11-01T12:00:00.000Z',
  };
  const start = () =>
    play(
      emptyAppState(),
      { type: 'proposeGoals', goals: [confirmed] },
      { type: 'confirmGoals', ids: ['goal_home'] },
    ).app;
  const detail = (app: AppState, message: string, field: object) =>
    proposalsFrom(
      {
        facts: [],
        goals: [
          {
            id: 'goal_home',
            kind: 'home',
            name: 'Buy a home',
            evidence: message,
            turnId: 't',
            ...field,
          },
        ],
      },
      message,
      NOW,
      app.goals,
      newId,
      app.goalRevisions,
    ).goals[0];

  it('a second detail is laid over the pending change, so the first is kept', () => {
    let app = start();
    app = play(app, {
      type: 'upsertGoal',
      goal: detail(app, 'saved $20,000', { savedCents: 2_000_000 }),
    }).app;
    app = play(app, {
      type: 'upsertGoal',
      goal: detail(app, 'rent is $2,000 a month', { currentHousingCents: 200_000 }),
    }).app;
    expect(app.goalRevisions).toHaveLength(1);
    expect(app.goalRevisions[0].savedCents).toBe(2_000_000);
    expect(app.goalRevisions[0].home?.currentHousingCents).toBe(200_000);
    // The confirmed goal is unchanged until the person confirms.
    expect(app.goals[0].savedCents).toBeNull();
  });

  it('Edit goal details is refused while a chat change waits, so the change cannot go stale', () => {
    let app = start();
    app = play(app, {
      type: 'upsertGoal',
      goal: detail(app, 'saved $20,000', { savedCents: 2_000_000 }),
    }).app;
    const edited = play(app, {
      type: 'updateGoal',
      id: 'goal_home',
      patch: { targetCents: 7_000_000 },
    });
    expect(edited.app).toEqual(app);
    expect(edited.notices).toEqual([expect.stringMatching(/waiting for review/)]);
    // After review, the form edits the same goal.
    app = play(app, { type: 'confirmGoals', ids: ['goal_home'] }).app;
    app = play(app, { type: 'updateGoal', id: 'goal_home', patch: { targetCents: 7_000_000 } }).app;
    expect(app.goals[0]).toMatchObject({
      targetCents: 7_000_000,
      savedCents: 2_000_000,
      status: 'confirmed',
    });
  });

  it('a reply that arrives after a form edit keeps the newer target (Codex PR #57)', () => {
    const sent = start();
    // The target changes in Edit goal details while the rent correction is on its way.
    const now = play(sent, {
      type: 'updateGoal',
      id: 'goal_home',
      patch: { targetCents: 7_000_000 },
    }).app;
    const turn = {
      goals: [
        {
          id: 'goal_home',
          kind: 'home' as const,
          name: 'Buy a home',
          currentHousingCents: 210_000,
          evidence: 'rent is $2,100 a month',
          turnId: 't',
        },
      ],
    };
    expect(staleGoalIds(turn, sent, now).size).toBe(0);
    let app = play(now, {
      type: 'upsertGoal',
      goal: detail(now, 'rent is $2,100 a month', turn.goals[0]),
    }).app;
    app = play(app, { type: 'confirmGoals', ids: ['goal_home'] }).app;
    expect(app.goals[0]).toMatchObject({
      targetCents: 7_000_000,
      home: { currentHousingCents: 210_000 },
      status: 'confirmed',
    });
    // The same field changed meanwhile: which value is meant cannot be told, so it fails closed.
    const rentEdited = play(sent, {
      type: 'updateGoal',
      id: 'goal_home',
      patch: { home: { currentHousingCents: 220_000, ownerHousingCents: null } },
    }).app;
    expect([...staleGoalIds(turn, sent, rentEdited)]).toEqual(['goal_home']);
  });

  it('“Not right” drops only the pending change', () => {
    let app = start();
    app = play(app, {
      type: 'upsertGoal',
      goal: detail(app, 'saved $20,000', { savedCents: 2_000_000 }),
    }).app;
    app = play(app, { type: 'discardGoals', ids: ['goal_home'] }).app;
    expect(app.goalRevisions).toEqual([]);
    expect(app.goals[0]).toMatchObject({ status: 'confirmed', savedCents: null });
  });
});

describe('review wording', () => {
  it('names each detail, and the after-purchase cost as an estimate', () => {
    expect(
      goalDetails({
        savedCents: 2_000_000,
        home: { currentHousingCents: 200_000, ownerHousingCents: 260_000 },
      }),
    ).toBe('saved $20,000 · rent $2,000/mo · housing after buying $2,600/mo (estimate)');
    expect(goalDetails({ savedCents: null })).toBe('');
  });
});

describe('a new goal’s id never disables the engine view', () => {
  // A server UUID with nine digits across its dashes reads as a possible account number.
  const uuid = '3f2a1234-5678-4abc-9def-0123456789ab';
  it('is re-issued as letters, so the advisor state is still sent', () => {
    const message = 'We want to buy a house.';
    const { goals } = proposalsFrom(
      {
        facts: [],
        goals: [
          { id: uuid, kind: 'home', name: 'Buy a house', evidence: 'buy a house', turnId: 't' },
        ],
      },
      message,
      new Date('2026-11-02T12:00:00Z'),
      [],
      (p) => `${p}_abc`,
    );
    expect(goals[0].id).toBe('goal_abc');
    const app = { ...emptyAppState(), goals };
    expect(toAdvisorState(app)).not.toBeNull();
  });
  it('a safe id, such as the scripted journey’s, is kept', () => {
    const { goals } = proposalsFrom(
      {
        facts: [],
        goals: [{ id: 'goal:home', kind: 'home', name: 'Home', evidence: 'home', turnId: 't' }],
      },
      'A home.',
      new Date('2026-11-02T12:00:00Z'),
      [],
      (p) => `${p}_abc`,
    );
    expect(goals[0].id).toBe('goal:home');
  });
});
