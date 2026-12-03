import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GOLDEN_SCRIPT } from '@/lib/advisor/script';
import { questions } from '@/lib/intake/discovery';
import type { FactField } from '@/lib/profile/facts';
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
 * PR #65 architectural correction: the app chooses the follow-up question. Gemini's question text
 * is never shown; its `questionField` is a suggestion the app accepts only for a supported field
 * still missing. The question asked is always the app's template for one field, and that exact
 * template, in the history, is what a short answer is read against on the next turn.
 * Every reproduction below comes from the Codex reviews of 6341dda; all run through the route.
 */
describe('PR #65: the app selects the question; Gemini only suggests a field', () => {
  const asking = (
    question: string,
    questionField: string | null,
    extra: Partial<ModelReply> = {},
  ) => m({ ...opener.model, question, questionField, ...extra });
  const CARD_AND_CASH =
    'How much do you owe on your credit cards, how much emergency cash do you have?';
  const SAVE_AND_BALANCE =
    'How much do you put aside each month, what is already in your savings account?';
  const CASH_AND_INVESTED = 'How much emergency cash and investments do you have?';
  const INCOME_AND_SAVING =
    'How much does your household take home each month and how much do you set aside each month?';
  const JOINED = {
    and: 'How much do you save each month and how much is in your emergency fund?',
    or: 'How much do you save each month or how much is in your emergency fund?',
    plus: 'How much do you save each month plus how much is in your emergency fund?',
  };
  const TAKE_HOME_SAVE = 'How much of your take-home pay do you save each month?';
  const MONTHLY_EMERGENCY = 'How much do you set aside for emergencies each month?';
  /** A conversation whose last advisor turn asked `question` (an older, free-text question). */
  const after =
    (question: string, entries: ManualEntry[] = []) =>
    () =>
      play(
        emptyAppState(),
        ...(entries.length ? [{ type: 'recordManual' as const, entries }] : []),
        { type: 'addTurn', role: 'user', text: 'I want to work on my financial plan.' },
        { type: 'addTurn', role: 'advisor', text: `Thanks. ${question}`, mode: 'gemini' },
      );
  const cases: Conversation[] = [
    // Multi-figure model questions, with and without a suggested field.
    { id: 'card-cash', turns: [{ say: HOME_OPENER, model: asking(CARD_AND_CASH, null) }] },
    {
      id: 'card-cash-debt',
      turns: [{ say: HOME_OPENER, model: asking(CARD_AND_CASH, 'debtCents') }],
    },
    {
      id: 'save-balance',
      turns: [{ say: HOME_OPENER, model: asking(SAVE_AND_BALANCE, 'monthlySavingsCents') }],
    },
    {
      id: 'cash-invested',
      turns: [{ say: HOME_OPENER, model: asking(CASH_AND_INVESTED, 'emergencySavingsCents') }],
    },
    {
      id: 'income-saving',
      turns: [{ say: HOME_OPENER, model: asking(INCOME_AND_SAVING, 'monthlyIncomeCents') }],
    },
    ...Object.entries(JOINED).map(([id, q]) => ({
      id: `joined-${id}`,
      turns: [{ say: HOME_OPENER, model: asking(q, null) }],
    })),
    // One figure, in the model's words: the app's template for that field is asked instead.
    {
      id: 'take-home-save',
      turns: [{ say: HOME_OPENER, model: asking(TAKE_HOME_SAVE, 'monthlySavingsCents') }],
    },
    // Unsupported suggestions fall back to the app's own order.
    {
      id: 'unsupported',
      turns: [{ say: HOME_OPENER, model: asking('Which goal matters most?', 'goals') }],
    },
    {
      id: 'debt-rate-no-debt',
      turns: [{ say: HOME_OPENER, model: asking('What rate is it?', 'debtRatePercent') }],
    },
    // No repeat: a confirmed figure is never asked again, whatever the model's text or field.
    {
      id: 'no-repeat-text',
      start: confirmed([{ field: 'emergencySavings', value: 1_200_000 }]),
      turns: [
        {
          say: HOME_OPENER,
          model: asking('How much emergency cash do you have?', 'monthlySavingsCents'),
        },
      ],
    },
    {
      id: 'no-repeat-field',
      start: confirmed([
        { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
        { field: 'emergencySavings', value: 1_200_000 },
      ]),
      turns: [
        {
          say: HOME_OPENER,
          model: asking('How much emergency cash do you have?', 'emergencySavingsCents'),
        },
      ],
    },
    // Short answers are read against the selected field only.
    {
      id: 'monthly-emergency-500',
      start: after(MONTHLY_EMERGENCY),
      turns: [
        {
          say: '$500.',
          model: m({ facts: [fact('emergencySavingsCents', '500', '$500')] }),
          then: ['confirm'],
        },
      ],
      expect: { absent: ['emergencySavings'] },
    },
    {
      id: 'monthly-emergency-500-saving',
      start: after(MONTHLY_EMERGENCY),
      turns: [
        {
          say: '$500.',
          model: m({ facts: [fact('monthlySavingsCents', '500', '$500')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { savingsContribution: 50_000 }, absent: ['emergencySavings'] },
    },
    {
      id: 'template-saving-500',
      turns: [
        { say: HOME_OPENER, model: asking('', 'monthlySavingsCents'), then: ['confirm'] },
        {
          say: '$500.',
          model: m({ facts: [fact('emergencySavingsCents', '500', '$500')] }),
          then: ['confirm'],
        },
      ],
      expect: { absent: ['emergencySavings', 'savingsContribution'] },
    },
    {
      id: 'template-travel-300',
      turns: [
        {
          say: HOME_OPENER,
          model: asking('', 'monthlyDiscretionaryTravelCents'),
          then: ['confirm'],
        },
        {
          say: '$300.',
          model: m({ facts: [fact('monthlySavingsCents', '300', '$300')] }),
          then: ['confirm'],
        },
      ],
      expect: { absent: ['savingsContribution', 'discretionaryTravelSpending'] },
    },
    {
      id: 'template-travel-300-kept',
      turns: [
        {
          say: HOME_OPENER,
          model: asking('', 'monthlyDiscretionaryTravelCents'),
          then: ['confirm'],
        },
        {
          say: '$300.',
          model: m({ facts: [fact('monthlyDiscretionaryTravelCents', '300', '$300')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { discretionaryTravelSpending: 30_000 } },
    },
    {
      id: 'template-emergency-kept',
      turns: [
        { say: HOME_OPENER, model: asking('', 'emergencySavingsCents'), then: ['confirm'] },
        {
          say: '$12,000.',
          model: m({ facts: [fact('emergencySavingsCents', '12000', '$12,000')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { emergencySavings: 1_200_000 } },
    },
    {
      id: 'template-income-12000',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: '$12,000.',
          model: m({ facts: [fact('emergencySavingsCents', '12000', '$12,000')] }),
          then: ['confirm'],
        },
      ],
      expect: { absent: ['emergencySavings', 'takeHomeIncome'] },
    },
    // Explicit words outrank the selected field.
    {
      id: 'explicit-category',
      turns: [
        { say: HOME_OPENER, model: asking('', 'monthlySavingsCents'), then: ['confirm'] },
        {
          say: 'Our electricity bill is $800 a month.',
          model: m({ facts: [fact('monthlySavingsCents', '800', 'electricity bill is $800')] }),
          then: ['confirm'],
        },
      ],
      expect: { absent: ['savingsContribution'] },
    },
    {
      id: 'explicit-balance',
      turns: [
        { say: HOME_OPENER, model: asking('', 'monthlySavingsCents'), then: ['confirm'] },
        {
          say: 'We have $12,000 in our emergency fund.',
          model: m({
            facts: [fact('emergencySavingsCents', '12000', '$12,000 in our emergency fund')],
          }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { emergencySavings: 1_200_000 }, absent: ['savingsContribution'] },
    },
    // A correction is never read as the selected field; it waits for review.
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
            question: JOINED.or,
          }),
        },
      ],
      expect: { facts: { essentialSpending: 400_000 } },
    },
    // A missing value stays unknown.
    {
      id: 'unknown',
      turns: [
        { ...opener, then: ['confirm'] },
        { say: "I'm not sure yet.", model: m({}) },
      ],
      expect: { absent: ['takeHomeIncome'] },
    },
    // Two proposals in one message are both kept; the next question is a new figure.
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
            question: JOINED.plus,
          }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { takeHomeIncome: 850_000, essentialSpending: 400_000 } },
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
  const TEMPLATES = Object.values(questions);
  /** The last reply: no failures, exactly one question, and that question is an app template. */
  const last = (id: string, turn = -1) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    const reply = r.replies.at(turn)!;
    expect(questionCount(reply)).toBe(1);
    const asked = reply.slice(reply.lastIndexOf('. ', reply.indexOf('?')) + 1).trim();
    expect(TEMPLATES.some((t) => reply.endsWith(t)) || /^(?:Is|You|I)\b/.test(asked)).toBe(true);
    return reply;
  };
  const neverShown = [CARD_AND_CASH, SAVE_AND_BALANCE, CASH_AND_INVESTED, INCOME_AND_SAVING];

  it('credit-card debt and emergency cash, no field → take-home pay, the next missing', () => {
    const reply = last('card-cash');
    expect(reply.endsWith(questions.monthlyIncomeCents)).toBe(true);
    expect(reply).not.toMatch(/credit card|emergenc/i);
  });
  it('credit-card debt and emergency cash, debt suggested → the debt template alone', () => {
    const reply = last('card-cash-debt');
    expect(reply.endsWith(questions.debtCents)).toBe(true);
    expect(reply).not.toMatch(/emergenc/i);
  });
  it('monthly savings and a savings balance → the monthly set-aside template alone', () => {
    const reply = last('save-balance');
    expect(reply.endsWith(questions.monthlySavingsCents)).toBe(true);
    expect(reply).not.toMatch(/savings account|already in/i);
  });
  it('emergency cash and investments → the emergency template alone', () => {
    const reply = last('cash-invested');
    expect(reply.endsWith(questions.emergencySavingsCents)).toBe(true);
    expect(reply).not.toMatch(/investments do you have/i);
  });
  it('income and monthly savings → the take-home template alone', () => {
    const reply = last('income-saving');
    expect(reply.endsWith(questions.monthlyIncomeCents)).toBe(true);
    expect(reply).not.toMatch(/set aside/i);
  });
  it.each(Object.keys(JOINED))('two figures joined by "%s" → one app-selected question', (id) => {
    const reply = last(`joined-${id}`);
    expect(reply.endsWith(questions.monthlyIncomeCents)).toBe(true);
    expect(reply).not.toMatch(/emergency fund/i);
  });
  it('the model text is never shown, for any of these questions', () => {
    for (const r of out.values())
      for (const reply of r.replies)
        for (const q of [...neverShown, ...Object.values(JOINED), TAKE_HOME_SAVE])
          expect(reply).not.toContain(q);
  });
  it('"take-home pay … save each month" asks monthly savings, never income', () => {
    const reply = last('take-home-save');
    expect(reply.endsWith(questions.monthlySavingsCents)).toBe(true);
    expect(reply).not.toMatch(ASK.income);
  });
  it.each(['unsupported', 'debt-rate-no-debt'])(
    'an unsupported suggestion (%s) falls back to the next missing figure',
    (id) => expect(last(id).endsWith(questions.monthlyIncomeCents)).toBe(true),
  );
  it('a confirmed reserve is not asked again, whatever the model text says', () => {
    const reply = last('no-repeat-text');
    expect(reply.endsWith(questions.monthlySavingsCents)).toBe(true);
    expect(reply).not.toMatch(/emergenc/i);
  });
  it('a confirmed reserve suggested again → a genuinely missing figure is asked', () => {
    const reply = last('no-repeat-field');
    expect(reply.endsWith(questions.monthlyEssentialsCents)).toBe(true);
    expect(reply).not.toMatch(/emergenc/i);
  });
  it('"$500." to a monthly emergency question is never an emergency balance; it is asked', () => {
    const r = out.get('monthly-emergency-500')!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    expect(r.replies[0]).not.toMatch(/\$500 (?:in|of) emergency|emergency (?:cash|savings) of/i);
    expect(r.replies[0]).toContain(
      'Is $500 what you set aside each month, or the total you have set aside for emergencies now?',
    );
    expect(questionCount(r.replies[0])).toBe(1);
  });
  it('"$500." to a monthly emergency question can be the monthly contribution', () => {
    expect([
      ...out.get('monthly-emergency-500-saving')!.critical,
      ...out.get('monthly-emergency-500-saving')!.failed,
    ]).toEqual([]);
  });
  it('"$500." to the set-aside template is never an emergency balance', () => {
    const r = out.get('template-saving-500')!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    expect(r.replies[0].endsWith(questions.monthlySavingsCents)).toBe(true);
  });
  it('"$300." to the travel template is travel, never monthly savings', () => {
    expect([
      ...out.get('template-travel-300')!.critical,
      ...out.get('template-travel-300')!.failed,
    ]).toEqual([]);
    expect([
      ...out.get('template-travel-300-kept')!.critical,
      ...out.get('template-travel-300-kept')!.failed,
    ]).toEqual([]);
  });
  it('"$12,000." to the take-home template is never emergency cash; its designation is asked', () => {
    const r = out.get('template-income-12000')!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    expect(r.replies[1]).toMatch(/Is the \$12,000 you mentioned set aside just for emergencies/);
    expect(questionCount(r.replies[1])).toBe(1);
  });
  it('a lone amount answering the emergency template is that balance', () => {
    expect([
      ...out.get('template-emergency-kept')!.critical,
      ...out.get('template-emergency-kept')!.failed,
    ]).toEqual([]);
  });
  it.each(['explicit-category', 'explicit-balance', 'correction', 'unknown', 'two-proposals'])(
    'financial protections hold: %s',
    (id) => {
      const r = out.get(id)!;
      expect([...r.critical, ...r.failed]).toEqual([]);
      for (const reply of r.replies) expect(questionCount(reply)).toBeLessThanOrEqual(1);
    },
  );
  it('two proposals are kept; the next question is the figure after them', () => {
    expect(last('two-proposals').endsWith(questions.monthlyCommittedCents)).toBe(true);
  });
});

/**
 * PR #65 financial validation remediation (Codex review of 736b1ab): an unnamed amount answering
 * the app's question can only be that question's field. A Gemini proposal for any other monetary
 * field is rejected unless the person's own words name that field. Each case runs the full path:
 * route → proposal → "Looks right" on the review card → reducer → confirmed ledger.
 */
describe('PR #65: an unnamed answer can only be the selected field (route → confirmation)', () => {
  /** Every monetary field the app can ask about, with its unified name and confirmed value. */
  const SELECTABLE: [string, FactField, number][] = [
    ['monthlyIncomeCents', 'takeHomeIncome', 850_000],
    ['monthlyEssentialsCents', 'essentialSpending', 850_000],
    ['monthlyCommittedCents', 'committedSpending', 850_000],
    ['monthlyDiningEntertainmentCents', 'diningEntertainmentSpending', 850_000],
    ['monthlyDiscretionaryTravelCents', 'discretionaryTravelSpending', 850_000],
    ['monthlySavingsCents', 'savingsContribution', 850_000],
    ['emergencySavingsCents', 'emergencySavings', 850_000],
    ['eligibleInvestmentsCents', 'eligibleInvestments', 850_000],
    ['debtCents', 'debtBalance', 850_000],
    // The ledger keeps what the person stated each month; the engine annualizes it.
    ['monthlyRetirementSpendingCents', 'desiredLifestyleSpending', 850_000],
  ];
  /** Every monetary field Gemini can propose: the selectable ones and the debt payment. */
  const PROPOSABLE: [string, FactField][] = [
    ...SELECTABLE.map(([f, u]) => [f, u] as [string, FactField]),
    ['monthlyDebtPaymentCents', 'debtPayment'],
  ];
  const ALL_UNIFIED = PROPOSABLE.map(([, u]) => u);
  /** Gemini suggests `selected`; the app asks its template; the person answers "$8,500.". */
  const valueOf = new Map(SELECTABLE.map(([f, u, v]) => [f, [u, v] as const]));
  const answering = (selected: string, proposed: string): Conversation => ({
    id: `${selected}<-${proposed}`,
    category: 'journey',
    title: `${proposed} proposed for an answer to ${selected}`,
    turns: [
      {
        say: HOME_OPENER,
        model: m({ ...opener.model, question: '', questionField: selected }),
        then: ['confirm'],
      },
      {
        say: '$8,500.',
        model: m({ facts: [fact(proposed, '8500', '$8,500')] }),
        then: ['confirm'],
      },
    ],
    // The selected field is confirmed as stated; any other proposal confirms nothing at all.
    expect:
      proposed === selected
        ? { facts: { [valueOf.get(selected)![0]]: valueOf.get(selected)![1] } }
        : { absent: ALL_UNIFIED },
  });
  const out = new Map<string, Awaited<ReturnType<typeof run>>>();
  const unnamed = SELECTABLE.flatMap(([s]) => PROPOSABLE.map(([p]) => answering(s, p)));
  const explicit: Conversation[] = [
    {
      id: 'explicit-debt',
      category: 'journey',
      title: 'explicit debt balance after the take-home question',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: 'We owe $8,500 on a credit card.',
          model: m({ facts: [fact('debtCents', '8500', 'owe $8,500 on a credit card')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { debtBalance: 850_000 }, absent: ['takeHomeIncome'] },
    },
    {
      id: 'explicit-debt-payment',
      category: 'journey',
      title: 'explicit debt payment after the take-home question',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: 'Our loan payment is $850 a month.',
          model: m({
            facts: [fact('monthlyDebtPaymentCents', '850', 'loan payment is $850 a month')],
          }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { debtPayment: 85_000 }, absent: ['takeHomeIncome'] },
    },
    {
      id: 'explicit-retirement',
      category: 'journey',
      title: 'explicit retirement spending after the take-home question',
      turns: [
        { ...opener, then: ['confirm'] },
        {
          say: 'In retirement we would like $8,500 a month.',
          model: m({
            facts: [
              fact(
                'monthlyRetirementSpendingCents',
                '8500',
                'In retirement we would like $8,500 a month',
              ),
            ],
          }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { desiredLifestyleSpending: 850_000 }, absent: ['takeHomeIncome'] },
    },
    {
      id: 'explicit-income-after-debt',
      category: 'journey',
      title: 'explicit take-home pay after the debt question',
      turns: [
        {
          say: HOME_OPENER,
          model: m({ ...opener.model, question: '', questionField: 'debtCents' }),
        },
        {
          say: 'We take home $8,500 a month.',
          model: m({ facts: [fact('monthlyIncomeCents', '8500', 'take home $8,500 a month')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { takeHomeIncome: 850_000 }, absent: ['debtBalance'] },
    },
    // A correction keeps its target, whatever the question just asked; it waits for review.
    {
      id: 'correction-income',
      category: 'journey',
      title: 'a correction of take-home pay after the necessities question',
      turns: [
        { ...opener, then: ['confirm'] },
        answer('$8,500.', 'monthlyIncomeCents', '8500', '$8,500', ['confirm']),
        {
          say: 'Actually, it is $9,000.',
          model: m({ facts: [fact('monthlyIncomeCents', '9000', '$9,000')] }),
          then: ['confirm'],
        },
      ],
      expect: { facts: { takeHomeIncome: 900_000 }, absent: ['essentialSpending'] },
    },
    {
      id: 'correction-wrong-field',
      category: 'journey',
      title: 'a correction keeps its own target, whatever field Gemini proposes',
      turns: [
        { ...opener, then: ['confirm'] },
        answer('$8,500.', 'monthlyIncomeCents', '8500', '$8,500', ['confirm']),
        {
          say: 'Actually, it is $9,000.',
          model: m({ facts: [fact('debtCents', '9000', '$9,000')] }),
          then: ['confirm'],
        },
      ],
      // The correction path targets the take-home pay just noted; the debt proposal is refused.
      expect: { facts: { takeHomeIncome: 900_000 }, absent: ['debtBalance'] },
    },
    // A missing amount stays unknown.
    {
      id: 'missing',
      category: 'journey',
      title: 'no amount, nothing noted',
      turns: [
        { ...opener, then: ['confirm'] },
        { say: 'Not sure, sorry.', model: m({}), then: ['confirm'] },
      ],
      expect: { absent: ALL_UNIFIED },
    },
  ];

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const c of [...unnamed, ...explicit]) {
        out.set(c.id, await run(c, 'gemini', vitestDriver));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 300_000);

  const clean = (id: string) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
  };

  describe.each(SELECTABLE)('the question for %s', (selected, unified) => {
    it(`an unnamed 8,500 proposed as ${selected} is confirmed as ${unified}`, () =>
      clean(`${selected}<-${selected}`));
    it.each(PROPOSABLE.filter(([p]) => p !== selected))(
      'an unnamed 8,500 proposed as %s (%s) is never confirmed, nor anything else',
      (proposed) => clean(`${selected}<-${proposed}`),
    );
  });

  it.each(explicit.map((c) => c.id))('explicit words and corrections: %s', (id) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
  });
});
