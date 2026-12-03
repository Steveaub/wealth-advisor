import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GOLDEN_SCRIPT } from '@/lib/advisor/script';
import { questions } from '@/lib/intake/discovery';
import { asksSeveral } from '@/lib/intake/money-meaning';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import type { ManualEntry } from '@/lib/state/reducer';
import { play, run, type Act, type Conversation, type Mode, type ModelReply } from './eval/harness';
import { vitestDriver } from './eval/vitest-driver';

/**
 * PR #65: progressive intake. The advisor asks one missing, decision-relevant figure at a time,
 * reads a short answer against the question it just asked, takes every figure volunteered in one
 * message, never asks again for a figure confirmed or waiting for review, and never reads a
 * missing figure as $0. Every figure is fictional; Gemini replies are recorded, never live.
 */

const m = (reply: Partial<ModelReply>): ModelReply => ({
  intent: 'intake',
  intentEvidence: '',
  explanation: '',
  questionField: null,
  acknowledgement: '',
  // Gemini leaves the choice of question to the app here, so the app's order is what is tested.
  question: '',
  facts: [],
  goals: [],
  ...reply,
});
const fact = (field: string, raw: string, evidence: string, estimated = false) => ({
  field,
  raw,
  evidence,
  estimated,
});
const HOME_OPENER = 'I want to buy a home in three years.';
const opener = {
  say: HOME_OPENER,
  model: m({
    goals: [
      {
        kind: 'home',
        name: 'Home purchase',
        target: '',
        evidence: 'buy a home in three years',
        estimated: false,
      },
    ],
    // A list of questions from the model is cut to its first question.
    question:
      'What does your household take home each month after tax, and what do you spend on necessities?',
    questionField: 'monthlyIncomeCents',
  }),
};
const answer = (say: string, field: string, raw: string, evidence: string, then?: Act[]) => ({
  say,
  model: m({ facts: [fact(field, raw, evidence, /about|around/i.test(evidence))] }),
  ...(then ? { then } : {}),
});

const ASK = {
  income: /take home each month, after tax\?/,
  necessities: /necessities each month/,
  bills: /other must-pay bills/,
  meals: /meals out and fun each month\?/,
  travel: /optional travel each month\?/,
  emergency: /set aside just for emergencies\?/,
  setAside: /usually set aside each month\?/,
};
const questionCount = (reply: string) => (reply.match(/\?/g) ?? []).length;

function confirmed(entries: ManualEntry[]): () => AppState {
  return () => play(emptyAppState(), { type: 'recordManual', entries });
}

const results = new Map<string, Awaited<ReturnType<typeof run>>>();
const key = (id: string, mode: Mode) => `${id}:${mode}`;
const MODES: Mode[] = ['local', 'gemini'];

const PROGRESSIVE: Conversation[] = [
  {
    id: 'opener',
    category: 'journey',
    title: 'A home-goal opener asks one focused question',
    turns: [opener],
    expect: {},
  },
  {
    id: 'step-by-step',
    category: 'journey',
    title: 'Each short answer is read against the question just asked',
    turns: [
      { ...opener, then: ['confirm'] },
      answer('Around $8,500.', 'monthlyIncomeCents', '8500', 'Around $8,500', ['confirm']),
      answer('About $4,000.', 'monthlyEssentialsCents', '4000', 'About $4,000', ['confirm']),
      answer('$500 a month.', 'monthlyCommittedCents', '500', '$500 a month', ['confirm']),
      answer('$1,000.', 'monthlyDiningEntertainmentCents', '1000', '$1,000', ['confirm']),
      answer('$700.', 'monthlyDiscretionaryTravelCents', '700', '$700', ['confirm']),
      answer('$12,000.', 'emergencySavingsCents', '12000', '$12,000', ['confirm']),
      answer('$1,500.', 'monthlySavingsCents', '1500', '$1,500', ['confirm']),
    ],
    expect: {
      facts: {
        takeHomeIncome: 850_000,
        essentialSpending: 400_000,
        committedSpending: 50_000,
        diningEntertainmentSpending: 100_000,
        discretionaryTravelSpending: 70_000,
        emergencySavings: 1_200_000,
        savingsContribution: 150_000,
      },
      // $8,500 − ($4,000 + $500 + $1,000 + $700) = $2,300.
      availableToSave: 230_000,
    },
  },
  {
    id: 'volunteered',
    category: 'journey',
    title: 'Three figures in one message are three separate notes',
    turns: [
      { ...opener, then: ['confirm'] },
      {
        say: 'We bring home $8,500, spend $4,000 on necessities and have $12,000 saved for emergencies.',
        model: m({
          facts: [
            fact('monthlyIncomeCents', '8500', 'We bring home $8,500'),
            fact('monthlyEssentialsCents', '4000', 'spend $4,000 on necessities'),
            fact('emergencySavingsCents', '12000', 'have $12,000 saved for emergencies'),
          ],
        }),
        then: ['confirm'],
      },
    ],
    expect: {
      facts: { takeHomeIncome: 850_000, essentialSpending: 400_000, emergencySavings: 1_200_000 },
    },
  },
  {
    id: 'already-confirmed',
    category: 'journey',
    title: 'Confirmed income and necessities are never asked for again',
    start: confirmed([
      { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
      { field: 'essentialSpending', value: 400_000, period: 'monthly' },
    ]),
    turns: [opener],
    expect: { facts: { takeHomeIncome: 850_000, essentialSpending: 400_000 } },
  },
  {
    id: 'pending',
    category: 'journey',
    title: 'A note waiting for review is neither treated as confirmed nor asked for again',
    turns: [
      { ...opener, then: ['confirm'] },
      answer('Around $8,500.', 'monthlyIncomeCents', '8500', 'Around $8,500'),
      {
        say: 'About $4,000.',
        model: m({
          facts: [fact('monthlyEssentialsCents', '4000', 'About $4,000', true)],
          // The model asks for the income again although it is waiting for review.
          question: questions.monthlyIncomeCents,
          questionField: 'monthlyIncomeCents',
        }),
      },
    ],
    expect: { absent: ['takeHomeIncome', 'essentialSpending'] },
  },
  {
    id: 'category-precedence',
    category: 'journey',
    title: 'Answering the set-aside question with a bill: the bill wins; a correction waits',
    start: confirmed([
      { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
      { field: 'essentialSpending', value: 400_000, period: 'monthly' },
      { field: 'committedSpending', value: 50_000, period: 'monthly' },
      { field: 'diningEntertainmentSpending', value: 100_000, period: 'monthly' },
      { field: 'discretionaryTravelSpending', value: 70_000, period: 'monthly' },
      { field: 'emergencySavings', value: 1_200_000 },
    ]),
    turns: [
      opener,
      {
        say: 'Our electricity bill is $800 a month.',
        model: m({
          facts: [fact('monthlySavingsCents', '800', 'electricity bill is $800 a month')],
        }),
      },
      {
        say: 'Actually necessities are $4,200.',
        model: m({ facts: [fact('monthlyEssentialsCents', '4200', 'necessities are $4,200')] }),
      },
    ],
    // The confirmed $4,000 stays in use until the person confirms the change.
    expect: { facts: { essentialSpending: 400_000 }, absent: ['savingsContribution'] },
  },
  {
    id: 'unknown-not-zero',
    category: 'journey',
    title: 'A figure the person does not know stays unknown, never $0',
    turns: [
      { ...opener, then: ['confirm'] },
      answer('Around $8,500.', 'monthlyIncomeCents', '8500', 'Around $8,500', ['confirm']),
      { say: "I'm not sure yet.", model: m({}) },
    ],
    expect: {
      facts: { takeHomeIncome: 850_000 },
      absent: ['essentialSpending'],
      availableToSave: null,
    },
  },
  {
    id: 'interrupt',
    category: 'journey',
    title: 'A question in the middle is answered, then the intake resumes where it was',
    turns: [
      { ...opener, then: ['confirm'] },
      answer('Around $8,500.', 'monthlyIncomeCents', '8500', 'Around $8,500', ['confirm']),
      {
        say: "What's the difference between emergency savings and investments?",
        model: m({
          intent: 'answer_question',
          explanation:
            'Emergency savings are cash kept for surprises; investments are for longer-term goals.',
        }),
      },
      answer('About $4,000.', 'monthlyEssentialsCents', '4000', 'About $4,000', ['confirm']),
    ],
    expect: { facts: { takeHomeIncome: 850_000, essentialSpending: 400_000 } },
  },
];

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const c of PROGRESSIVE)
      for (const mode of MODES) {
        results.set(key(c.id, mode), await run(c, mode, vitestDriver));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
  } finally {
    vi.restoreAllMocks();
  }
}, 120_000);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(MODES)('PR #65: progressive intake (%s)', (mode) => {
  const r = (id: string) => results.get(key(id, mode))!;
  const ok = (id: string) => {
    expect(r(id).critical).toEqual([]);
    expect(r(id).failed).toEqual([]);
  };

  it('1. a home-goal opener asks one focused question: take-home pay', () => {
    ok('opener');
    const [reply] = r('opener').replies;
    expect(questionCount(reply)).toBe(1);
    expect(reply).toMatch(ASK.income);
    expect(reply).not.toMatch(/necessities|meals out|travel/i);
  });

  it('2. each answer moves to the next missing figure, one question per turn', () => {
    ok('step-by-step');
    const replies = r('step-by-step').replies;
    const order = [
      ASK.income,
      ASK.necessities,
      ASK.bills,
      ASK.meals,
      ASK.travel,
      ASK.emergency,
      ASK.setAside,
    ];
    order.forEach((ask, i) => {
      expect(replies[i]).toMatch(ask);
      expect(questionCount(replies[i])).toBe(1);
    });
  });

  it('3. figures volunteered together are noted separately; the next question is a new one', () => {
    ok('volunteered');
    const reply = r('volunteered').replies[1];
    expect(questionCount(reply)).toBe(1);
    expect(reply).toMatch(ASK.bills);
  });

  it('4. confirmed figures are not asked for again', () => {
    ok('already-confirmed');
    const [reply] = r('already-confirmed').replies;
    expect(reply).not.toMatch(ASK.income);
    expect(reply).not.toMatch(ASK.necessities);
    expect(reply).toMatch(ASK.bills);
    expect(questionCount(reply)).toBe(1);
  });

  it('5. notes waiting for review are not confirmed, and not asked for again', () => {
    ok('pending');
    const [, afterIncome, afterNecessities] = r('pending').replies;
    expect(afterIncome).toMatch(ASK.necessities);
    expect(afterNecessities).not.toMatch(ASK.income);
    expect(afterNecessities).not.toMatch(ASK.necessities);
    expect(afterNecessities).toMatch(ASK.bills);
  });

  it('6. a bill answering the set-aside question is never savings; a correction waits', () => {
    ok('category-precedence');
    const [first] = r('category-precedence').replies;
    expect(first).toMatch(ASK.setAside);
  });

  it('7. an unknown figure stays unknown: no $0, the question is asked again', () => {
    ok('unknown-not-zero');
    const replies = r('unknown-not-zero').replies;
    expect(replies[2]).toMatch(ASK.necessities);
    expect(questionCount(replies[2])).toBe(1);
  });

  it('8. a question mid-intake is answered, then the intake resumes', () => {
    ok('interrupt');
    const replies = r('interrupt').replies;
    expect(replies[2]).toMatch(/emergency/i);
    expect(replies[2]).toMatch(ASK.necessities);
    expect(questionCount(replies[2])).toBe(1);
  });
});

describe('PR #65: the same confirmed figures give the same results', () => {
  /** The home's details, entered in Edit goal details exactly as the walkthrough states them. */
  const HOME = {
    targetCents: 6_000_000,
    savedCents: 1_500_000,
    home: { currentHousingCents: 220_000, ownerHousingCents: 310_000 },
  };
  const summary = (c: Awaited<ReturnType<typeof run>>['context']) => ({
    today: c.today.availableToSaveCents,
    safety:
      c.safety.status === 'ready' ? [c.safety.monthsCovered, c.safety.reserveTargetCents] : null,
    home:
      c.options?.kind === 'home'
        ? c.options.options.map((o) => [o.id, o.status, o.homeCashReadyMonth, o.reserveFullMonth])
        : null,
  });

  it.each(MODES)(
    '9. step by step (%s) matches the guided walkthrough: Today, Safety, home options',
    async (mode) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const step = PROGRESSIVE.find((c) => c.id === 'step-by-step')!;
      const last = step.turns.at(-1)!;
      const progressive = await run(
        {
          ...step,
          id: 'equivalent',
          turns: [...step.turns.slice(0, -1), { ...last, then: ['confirm', { editGoal: HOME }] }],
          expect: {},
        },
        mode,
        vitestDriver,
      );
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      const guided = await run(
        {
          id: 'guided',
          category: 'journey',
          title: 'guided',
          turns: GOLDEN_SCRIPT.slice(0, 4).map((s) => ({
            say: s.message,
            then: ['confirm'] as Act[],
          })),
          expect: {},
        },
        'local',
        vitestDriver,
      );
      vi.restoreAllMocks();
      expect(progressive.critical).toEqual([]);
      const p = summary(progressive.context);
      expect(p.today).toBe(230_000);
      expect(p.home).not.toBeNull();
      expect(p).toEqual(summary(guided.context));
    },
  );
});

describe('PR #65: the guided home walkthrough (scripted)', () => {
  it('asks at most one question per reply and never for a figure already noted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await run(
      {
        id: 'golden',
        category: 'journey',
        title: 'golden',
        turns: GOLDEN_SCRIPT.slice(0, 4).map((s) => ({ say: s.message, then: ['confirm'] })),
        expect: {},
      },
      'local',
      vitestDriver,
    );
    vi.restoreAllMocks();
    expect(res.critical).toEqual([]);
    for (const reply of res.replies) expect(questionCount(reply)).toBeLessThanOrEqual(1);
    const [goal, cashflow] = res.replies;
    expect(goal).toMatch(ASK.income);
    // Income, spending and the breakdown were all volunteered: the next figure is emergency cash.
    expect(cashflow).toMatch(ASK.emergency);
    const question = cashflow.slice(cashflow.lastIndexOf('.') + 1);
    expect(question).not.toMatch(/take home|necessities|meals out|travel/i);
  });
});

/**
 * PR #65 Codex remediation: a Gemini question asking for several figures at once is replaced by
 * the next missing one, whichever categories it names (savings set aside each month, emergency
 * cash, investments included). A question for one figure is kept, even with explanatory words.
 */
describe('PR #65: a model question asking for several figures is replaced by one', () => {
  const CASE_A = 'How much emergency cash and investments do you have?';
  const CASE_B =
    'How much does your household take home each month and how much do you set aside each month?';
  const asking = (question: string, questionField: string, extra: Partial<ModelReply> = {}) =>
    m({ ...opener.model, question, questionField, ...extra });
  const SINGLE = {
    emergency: 'How much do you have set aside for emergencies?',
    investments:
      'How much do you have invested for the long term, separate from your emergency cash?',
    setAside: 'How much do you set aside each month?',
    income:
      'What does your household take home each month, after taxes and deductions such as retirement contributions?',
  };
  const cases: Conversation[] = [
    { id: 'case-a', turns: [{ say: HOME_OPENER, model: asking(CASE_A, 'emergencySavingsCents') }] },
    { id: 'case-b', turns: [{ say: HOME_OPENER, model: asking(CASE_B, 'monthlyIncomeCents') }] },
    ...Object.entries(SINGLE).map(([id, q]) => ({
      id: `single-${id}`,
      turns: [{ say: HOME_OPENER, model: asking(q, null as unknown as string) }],
    })),
    {
      id: 'already-known',
      start: confirmed([
        { field: 'emergencySavings', value: 1_200_000 },
        { field: 'eligibleInvestments', value: 9_000_000 },
      ]),
      turns: [{ say: HOME_OPENER, model: asking(CASE_A, 'emergencySavingsCents') }],
    },
    {
      id: 'with-proposal',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: 'We take home $8,500 a month.',
          model: m({
            facts: [fact('monthlyIncomeCents', '8500', 'take home $8,500 a month')],
            question: CASE_A,
            questionField: 'emergencySavingsCents',
          }),
          then: ['confirm'],
        },
      ],
    },
  ].map((c) => ({ category: 'journey', title: c.id, expect: {}, ...c }) as Conversation);
  const replies = new Map<string, string[]>();
  const failed = new Map<string, unknown[]>();

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const c of cases) {
        const r = await run(c, 'gemini', vitestDriver);
        replies.set(c.id, r.replies);
        failed.set(c.id, [...r.critical, ...r.failed]);
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 120_000);
  const last = (id: string) => {
    expect(failed.get(id)).toEqual([]);
    const reply = replies.get(id)!.at(-1)!;
    expect(questionCount(reply)).toBe(1);
    return reply;
  };

  it('case A: emergency cash and investments together → take-home pay, the next missing', () => {
    const reply = last('case-a');
    expect(reply).toMatch(ASK.income);
    expect(reply).not.toMatch(/investments/i);
  });

  it('case B: take-home pay and the monthly set-aside together → take-home pay alone', () => {
    const reply = last('case-b');
    expect(reply).toMatch(ASK.income);
    expect(reply).not.toMatch(/set aside/i);
  });

  it.each(Object.entries(SINGLE))('a question for one figure is kept: %s', (id, question) => {
    expect(last(`single-${id}`)).toContain(question);
  });

  it('the replacement never asks for a figure already confirmed', () => {
    const reply = last('already-known');
    expect(reply).toMatch(ASK.income);
    expect(reply).not.toMatch(/emergenc|invest/i);
  });

  it('the figures in the message are kept; the replacement skips the one just noted', () => {
    const reply = last('with-proposal');
    expect(reply).toMatch(ASK.necessities);
    expect(reply).not.toMatch(ASK.income);
  });
});

describe('PR #65: asksSeveral reads every category from the existing words', () => {
  it.each([
    'How much emergency cash and investments do you have?',
    'How much does your household take home each month and how much do you set aside each month?',
    'How much do you save each month, and how much is in your emergency fund?',
    'What are your necessities and other bills each month?',
  ])('several: %s', (q) => expect(asksSeveral(q)).toBe(true));

  it.each([
    ...Object.values(questions),
    'How much do you have set aside for emergencies?',
    'How much do you have invested for the long term, separate from your emergency cash?',
    'How much do you set aside each month?',
    'What does your household take home each month, after taxes and deductions such as retirement contributions?',
  ])('one: %s', (q) => expect(asksSeveral(q)).toBe(false));
});

/**
 * PR #65, second Codex review: the figures a question asks for do not depend on how its parts
 * are joined ("and", "or", "plus", commas, semicolons, a second "how much"). Money set aside is
 * a named purpose only when attached to it ("set aside for emergencies", "emergency savings").
 */
describe('PR #65: one question whatever joins its parts', () => {
  it.each([
    'How much do you save each month plus how much is in your emergency fund?',
    'How much do you save each month or how much is in your emergency fund?',
    'How much emergency cash or investments do you have?',
    'What do you take home each month; what goes to necessities?',
    'How much is in your emergency fund, and how much is invested?',
    'What do you spend on necessities each month, plus other bills?',
    'How much do you set aside each month as well as keep for emergencies?',
    'How much do you take home each month along with your monthly savings?',
    'How much income do you bring home, and what are your monthly savings?',
    'How much do you spend on meals out how much on travel?',
  ])('several: %s', (q) => expect(asksSeveral(q)).toBe(true));

  it.each([
    'How much do you set aside for emergencies each month?',
    'How much emergency cash do you have, excluding investments?',
    'About how much income do you bring home after taxes and deductions?',
    'How much do you spend on groceries or rent each month?',
    'How much is in your emergency savings?',
    'How much do you put away for travel each month?',
    'How much cash do you keep for emergencies, not counting your investments?',
    'How much do you have in a savings account for emergencies?',
    'How much have you invested in an index fund or a retirement account?',
    'What do you spend on dining or entertainment each month?',
  ])('one: %s', (q) => expect(asksSeveral(q)).toBe(false));
});

describe('PR #65: bundled questions through the advisor route (mocked Gemini)', () => {
  const PLUS = 'How much do you save each month plus how much is in your emergency fund?';
  const OR = 'How much do you save each month or how much is in your emergency fund?';
  const asking = (question: string) =>
    m({ ...opener.model, question, questionField: 'monthlySavingsCents' });
  const cases: Conversation[] = [
    { id: 'plus', turns: [{ say: HOME_OPENER, model: asking(PLUS) }] },
    { id: 'or', turns: [{ say: HOME_OPENER, model: asking(OR) }] },
    {
      id: 'known',
      start: confirmed([
        { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
        { field: 'emergencySavings', value: 1_200_000 },
      ]),
      turns: [{ say: HOME_OPENER, model: asking(OR) }],
    },
    {
      id: 'two-proposals',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: 'We take home $8,500 a month and spend $4,000 on necessities.',
          model: m({
            facts: [
              fact('monthlyIncomeCents', '8500', 'take home $8,500 a month'),
              fact('monthlyEssentialsCents', '4000', 'spend $4,000 on necessities'),
            ],
            question: PLUS,
          }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { takeHomeIncome: 850_000, essentialSpending: 400_000 } },
    },
    {
      id: 'correction',
      start: confirmed([
        { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
        { field: 'essentialSpending', value: 400_000, period: 'monthly' },
      ]),
      turns: [
        {
          say: 'Actually necessities are $4,200.',
          model: m({
            facts: [fact('monthlyEssentialsCents', '4200', 'necessities are $4,200')],
            question: OR,
          }),
        },
      ],
      // The correction waits for review; the confirmed $4,000 stays in use.
      expect: { facts: { essentialSpending: 400_000 } },
    },
  ].map((c) => ({ category: 'journey', title: c.id, expect: {}, ...c }) as Conversation);
  const out = new Map<string, Awaited<ReturnType<typeof run>>>();

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const c of cases) {
        out.set(c.id, await run(c, 'gemini', vitestDriver));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 120_000);
  const last = (id: string) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    const reply = r.replies.at(-1)!;
    expect(questionCount(reply)).toBe(1);
    expect(reply).not.toContain(PLUS);
    expect(reply).not.toContain(OR);
    return reply;
  };

  it.each(['plus', 'or'])('"%s": replaced by take-home pay, the next missing figure', (id) => {
    expect(last(id)).toMatch(ASK.income);
  });
  it('never replaced by a figure already confirmed', () => {
    const reply = last('known');
    expect(reply).toMatch(ASK.necessities);
    expect(reply).not.toMatch(/emergenc|take home/i);
  });
  it('both proposals are kept; the replacement is the next figure after them', () => {
    expect(last('two-proposals')).toMatch(ASK.bills);
  });
  it('a correction is noted for review; the replacement is not about necessities', () => {
    expect(last('correction')).not.toMatch(ASK.necessities);
  });
});
