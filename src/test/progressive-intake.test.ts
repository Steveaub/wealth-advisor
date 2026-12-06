import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GOLDEN_SCRIPT } from '@/lib/advisor/script';
import { questions } from '@/lib/intake/discovery';
import type { FactField } from '@/lib/profile/facts';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { snapshotOf } from '@/lib/state/derive';
import { parseStored } from '@/lib/state/persistence';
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
const MODES: Mode[] = ['local', 'gemini', 'openai'];

/**
 * PR #67 integration: every recorded-model case below also runs through the OpenAI route, with
 * the same recorded replies in OpenAI's envelope. Each returns the Gemini result for the section's
 * own assertions; the pair is compared at the end of the file (same outcome, same replies).
 */
type Twin = {
  id: string;
  gemini: Awaited<ReturnType<typeof run>>;
  openai: Awaited<ReturnType<typeof run>>;
};
const TWINS: Twin[] = [];
async function runAI(c: Conversation): Promise<Awaited<ReturnType<typeof run>>> {
  const gemini = await run(c, 'gemini', vitestDriver);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  const openai = await run(c, 'openai', vitestDriver);
  TWINS.push({ id: c.id, gemini, openai });
  return gemini;
}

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
      // A free-text question selects no field: the bare amount stays unknown (evidence contract).
      expect: { absent: ['savingsContribution', 'emergencySavings'] },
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
        out.set(c.id, await runAI(c));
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
  it('"$500." to a free-text monthly emergency question stays unknown, whatever is proposed', () => {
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
        out.set(c.id, await runAI(c));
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

/**
 * PR #65 financial evidence integrity (Codex review of 328cd36). The contract: a monetary
 * proposal must be grounded in one amount occurrence, and its category must be named by the
 * words that describe that occurrence. Words about other money nearby ("After my loan payment",
 * "my car loan is still outstanding") never authorize it. The app's question supplies the
 * category only for an otherwise unnamed answer, and never overrides explicit words. After a
 * clarification, which selects no field, an unnamed amount stays unknown. Every case runs the
 * production route, the review card's "Looks right" and the reducer; negative cases check that
 * the unsupported field is never confirmed.
 */
describe('PR #65: each amount is only what its own words describe (route → confirmation)', () => {
  const at = (selected: string) => ({
    say: HOME_OPENER,
    model: m({ ...opener.model, question: '', questionField: selected }),
    then: ['confirm'] as Act[],
  });
  const one = (say: string, field: string, raw: string, evidence = say) => ({
    say,
    model: m({ facts: [fact(field, raw, evidence)] }),
    then: ['confirm'] as Act[],
  });
  const INCOME_ON_RECORD = confirmed([
    { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
  ]);
  const A = 'After my loan payment, my monthly take-home income is $8,500.';
  const B = 'My car loan payment is $450 a month.';
  const C =
    'My take-home pay is $8,500 a month, and I put $600 a month into my retirement account.';
  const D = 'Actually, I take home $9,000 a month after tax; my car loan is still outstanding.';
  const E = 'We owe $12,000 on our car loan.';
  const BOTH = "We owe $9,000 on a credit card and we're paying $350 a month toward it.";
  type Case = [
    id: string,
    turns: Conversation['turns'],
    expect: Conversation['expect'],
    start?: () => AppState,
  ];
  const CASES: Case[] = [
    // The six Codex reproductions.
    [
      'A-debt',
      [at('monthlyIncomeCents'), one(A, 'debtCents', '8500')],
      { absent: ['debtBalance'] },
    ],
    [
      'A-payment',
      [at('monthlyIncomeCents'), one(A, 'monthlyDebtPaymentCents', '8500')],
      { absent: ['debtPayment'] },
    ],
    ['B-debt', [at('monthlyIncomeCents'), one(B, 'debtCents', '450')], { absent: ['debtBalance'] }],
    [
      'C-retirement',
      [
        at('monthlyIncomeCents'),
        one(
          C,
          'monthlyRetirementSpendingCents',
          '600',
          'I put $600 a month into my retirement account',
        ),
      ],
      { absent: ['desiredLifestyleSpending'] },
    ],
    [
      'D-debt',
      [one(D, 'debtCents', '9000')],
      { facts: { takeHomeIncome: 850_000 }, absent: ['debtBalance'] },
      INCOME_ON_RECORD,
    ],
    [
      'E-income',
      [at('monthlyIncomeCents'), one(E, 'monthlyIncomeCents', '12000')],
      { absent: ['takeHomeIncome'] },
    ],
    [
      'F-clarified',
      [
        at('monthlyIncomeCents'),
        { say: '$8,500.', model: m({ facts: [fact('emergencySavingsCents', '8500', '$8,500')] }) },
        one('$8,500.', 'debtCents', '8500'),
      ],
      { absent: ['debtBalance', 'emergencySavings', 'takeHomeIncome'] },
    ],
    // The same messages, correctly classified, are kept.
    [
      'A-income',
      [at('monthlyIncomeCents'), one(A, 'monthlyIncomeCents', '8500')],
      { facts: { takeHomeIncome: 850_000 } },
    ],
    [
      'B-payment',
      [at('monthlyIncomeCents'), one(B, 'monthlyDebtPaymentCents', '450')],
      { facts: { debtPayment: 45_000 } },
    ],
    [
      'C-income',
      [
        at('monthlyIncomeCents'),
        one(C, 'monthlyIncomeCents', '8500', 'My take-home pay is $8,500 a month'),
      ],
      { facts: { takeHomeIncome: 850_000 } },
    ],
    [
      'E-debt',
      [at('monthlyIncomeCents'), one(E, 'debtCents', '12000')],
      { facts: { debtBalance: 1_200_000 } },
    ],
    [
      'F-short-answer',
      [at('monthlyIncomeCents'), one('$8,500.', 'monthlyIncomeCents', '8500')],
      { facts: { takeHomeIncome: 850_000 } },
    ],
    // Debt principal versus debt payment.
    [
      'principal-and-payment',
      [
        at('debtCents'),
        {
          say: BOTH,
          model: m({
            facts: [
              fact('debtCents', '9000', 'owe $9,000 on a credit card'),
              fact('monthlyDebtPaymentCents', '350', 'paying $350 a month toward it'),
            ],
          }),
          then: ['confirm'],
        },
      ],
      { facts: { debtBalance: 900_000, debtPayment: 35_000 } },
    ],
    [
      'payment-as-principal',
      [at('debtCents'), one(BOTH, 'debtCents', '350', 'paying $350 a month toward it')],
      { absent: ['debtBalance'] },
    ],
    [
      'principal-as-payment',
      [
        at('debtCents'),
        one(BOTH, 'monthlyDebtPaymentCents', '9000', 'owe $9,000 on a credit card'),
      ],
      { absent: ['debtPayment'] },
    ],
    // Retirement contribution versus retirement spending.
    [
      'retirement-spending',
      [
        at('monthlyIncomeCents'),
        one(
          'In retirement we would like $8,500 a month.',
          'monthlyRetirementSpendingCents',
          '8500',
        ),
      ],
      { facts: { desiredLifestyleSpending: 850_000 } },
    ],
    [
      'retirement-spend-sentence',
      [
        at('monthlyIncomeCents'),
        one(
          'OK, back to retirement. We’d like to retire at 60 and spend about $7,000 a month.',
          'monthlyRetirementSpendingCents',
          '7000',
          'spend about $7,000 a month',
        ),
      ],
      { facts: { desiredLifestyleSpending: 700_000 } },
    ],
    [
      'retirement-contribution',
      [
        at('monthlyIncomeCents'),
        one(
          'I contribute $600 a month to my 401k for retirement.',
          'monthlyRetirementSpendingCents',
          '600',
        ),
      ],
      { absent: ['desiredLifestyleSpending'] },
    ],
    [
      'retirement-account-balance',
      [
        at('monthlyIncomeCents'),
        one(
          'We have $50,000 in our retirement account.',
          'monthlyRetirementSpendingCents',
          '50000',
        ),
      ],
      { absent: ['desiredLifestyleSpending'] },
    ],
    // Monthly savings flow versus an existing balance.
    [
      'flow-as-saving',
      [
        at('monthlySavingsCents'),
        one('We save $500 a month for emergencies.', 'monthlySavingsCents', '500'),
      ],
      { facts: { savingsContribution: 50_000 } },
    ],
    [
      'flow-as-balance',
      [
        at('monthlySavingsCents'),
        one('We save $500 a month for emergencies.', 'emergencySavingsCents', '500'),
      ],
      { absent: ['emergencySavings'] },
    ],
    [
      'balance-as-balance',
      [
        at('monthlySavingsCents'),
        one('We have $12,000 in our emergency fund.', 'emergencySavingsCents', '12000'),
      ],
      { facts: { emergencySavings: 1_200_000 } },
    ],
    [
      'balance-as-saving',
      [
        at('monthlySavingsCents'),
        one('We have $12,000 in our emergency fund.', 'monthlySavingsCents', '12000'),
      ],
      { absent: ['savingsContribution'] },
    ],
    // Income before versus after loan payments.
    [
      'before-loan-income',
      [
        at('monthlyIncomeCents'),
        one('Before my loan payment, I take home $8,500 a month.', 'monthlyIncomeCents', '8500'),
      ],
      { facts: { takeHomeIncome: 850_000 } },
    ],
    [
      'before-loan-payment',
      [
        at('monthlyIncomeCents'),
        one(
          'Before my loan payment, I take home $8,500 a month.',
          'monthlyDebtPaymentCents',
          '8500',
        ),
      ],
      { absent: ['debtPayment'] },
    ],
    [
      'left-after-loan',
      [
        at('monthlyIncomeCents'),
        one('After my loan payment, I have $8,500 left.', 'monthlyDebtPaymentCents', '8500'),
      ],
      { absent: ['debtPayment'] },
    ],
    [
      'pay-on-card',
      [
        at('monthlyIncomeCents'),
        one('I pay $1,000 a month on my card.', 'monthlyDebtPaymentCents', '1000'),
      ],
      { facts: { debtPayment: 100_000 } },
    ],
    [
      'pay-on-card-as-debt',
      [at('monthlyIncomeCents'), one('I pay $1,000 a month on my card.', 'debtCents', '1000')],
      { absent: ['debtBalance'] },
    ],
    [
      'pay-groceries',
      [
        at('monthlyIncomeCents'),
        one('We pay $900 a month for groceries.', 'monthlyEssentialsCents', '900'),
      ],
      { facts: { essentialSpending: 90_000 } },
    ],
    [
      'pay-groceries-as-payment',
      [
        at('monthlyIncomeCents'),
        one('We pay $900 a month for groceries.', 'monthlyDebtPaymentCents', '900'),
      ],
      { absent: ['debtPayment'] },
    ],
    // Explicit categories versus inherited context.
    [
      'explicit-over-selected',
      [
        at('monthlySavingsCents'),
        one('Our electricity bill is $800 a month.', 'monthlySavingsCents', '800'),
      ],
      { absent: ['savingsContribution'] },
    ],
    [
      'explicit-other-field',
      [at('monthlyIncomeCents'), one('We owe $2,000 on a credit card.', 'debtCents', '2000')],
      { facts: { debtBalance: 200_000 } },
    ],
    // Corrections versus new financial facts.
    [
      'correction',
      [
        at('monthlyIncomeCents'),
        one('$8,500.', 'monthlyIncomeCents', '8500'),
        one('Actually, it is $9,000.', 'monthlyIncomeCents', '9000', '$9,000'),
      ],
      { facts: { takeHomeIncome: 900_000 } },
    ],
    [
      'new-fact-not-correction',
      [one('Actually, we also owe $2,000 on a card.', 'debtCents', '2000', 'owe $2,000 on a card')],
      { facts: { takeHomeIncome: 850_000, debtBalance: 200_000 } },
      INCOME_ON_RECORD,
    ],
    [
      'correction-mislabelled',
      [one(D, 'monthlyIncomeCents', '9000', 'I take home $9,000 a month after tax')],
      { facts: { takeHomeIncome: 900_000 }, absent: ['debtBalance'] },
      INCOME_ON_RECORD,
    ],
  ];
  const out = new Map<string, Awaited<ReturnType<typeof run>>>();

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const [id, turns, expect, start] of CASES) {
        const c: Conversation = {
          id,
          category: 'journey',
          title: id,
          turns,
          expect,
          ...(start ? { start } : {}),
        };
        out.set(id, await runAI(c));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 300_000);

  it.each(CASES.map(([id]) => id))('%s', (id) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
  });

  it('F: the first bare answer is asked about; the repeat after the clarification stays unknown', () => {
    const replies = out.get('F-clarified')!.replies;
    expect(replies[1]).toMatch(/Is the \$8,500 you mentioned/);
    expect(replies[2].endsWith(questions.monthlyIncomeCents)).toBe(true);
  });
});

/**
 * PR #65 monetary evidence and double-counting audit (Codex review of ba7e74c). Paired correct
 * and incorrect readings of the same words. A debt payment needs words linking it to an actual
 * debt; a living expense named as such ("rent payment", "insurance payment") is never one. A
 * payment toward a debt is never its balance, and a repayment with no period of its own is not
 * assumed monthly. One amount occurrence is one note. Route → proposal → "Looks right" →
 * reducer; every negative case checks the wrong figure is never confirmed.
 */
describe('PR #65: paired evidence for debts, payments and contributions (route → confirmation)', () => {
  /** No goal, so rent stays a living expense (a home goal reads it as current housing). */
  const ask = (selected: string) => ({
    say: 'I want to get my finances in order.',
    model: m({ questionField: selected }),
    then: ['confirm'] as Act[],
  });
  const say = (text: string, ...facts: ReturnType<typeof fact>[]) => ({
    say: text,
    model: m({ facts }),
    then: ['confirm'] as Act[],
  });
  const RENT = 'My rent payment is $1,800 a month.';
  const INSURANCE = 'My insurance payment is $250 a month.';
  const TOWARD = 'I pay $300 toward my car loan.';
  const LEFT = 'I have $12,000 left on my loan.';
  const MONTHLY_TOWARD = 'I pay $450 a month toward my loan.';
  const OWED_PAID = 'I have $12,000 owed on my car loan and $450 paid monthly.';
  const GROCERIES = 'I pay $900 a month for groceries.';
  const SAVINGS = 'I put $500 a month into savings.';
  const K401 = 'I put $600 a month into my 401(k).';
  const SAME_DOLLARS = 'My rent payment is $800 a month and my card payment is $800 a month.';
  const CLUB = 'My club membership payment is $350 monthly, and I still owe on my car loan.';
  const CLUB_QUOTE = 'My club membership payment is $350 monthly';
  type Case = [id: string, turns: Conversation['turns'], expect: Conversation['expect']];
  const I = 'monthlyIncomeCents';
  const CASES: Case[] = [
    // Codex blockers.
    [
      'A rent → necessities',
      [ask(I), say(RENT, fact('monthlyEssentialsCents', '1800', RENT))],
      { facts: { essentialSpending: 180_000 } },
    ],
    [
      'A rent ↛ debt payment',
      [ask(I), say(RENT, fact('monthlyDebtPaymentCents', '1800', RENT))],
      { absent: ['debtPayment'] },
    ],
    [
      'A rent → necessities only, never both',
      [
        ask(I),
        say(
          RENT,
          fact('monthlyEssentialsCents', '1800', RENT),
          fact('monthlyDebtPaymentCents', '1800', RENT),
        ),
      ],
      { facts: { essentialSpending: 180_000 }, absent: ['debtPayment'] },
    ],
    [
      'A insurance → other bills',
      [ask(I), say(INSURANCE, fact('monthlyCommittedCents', '250', INSURANCE))],
      { facts: { committedSpending: 25_000 } },
    ],
    [
      'A insurance ↛ debt payment',
      [ask(I), say(INSURANCE, fact('monthlyDebtPaymentCents', '250', INSURANCE))],
      { absent: ['debtPayment'] },
    ],
    [
      'B repayment ↛ debt balance',
      [ask(I), say(TOWARD, fact('debtCents', '300', TOWARD))],
      { absent: ['debtBalance'] },
    ],
    [
      'B repayment ↛ monthly payment (cadence unconfirmed)',
      [ask(I), say(TOWARD, fact('monthlyDebtPaymentCents', '300', TOWARD))],
      { absent: ['debtPayment', 'debtBalance'] },
    ],
    // Balance versus payment.
    [
      'balance left → debt balance',
      [ask(I), say(LEFT, fact('debtCents', '12000', LEFT))],
      { facts: { debtBalance: 1_200_000 } },
    ],
    [
      'balance left ↛ debt payment',
      [ask(I), say(LEFT, fact('monthlyDebtPaymentCents', '12000', LEFT))],
      { absent: ['debtPayment'] },
    ],
    [
      'monthly toward → debt payment',
      [ask(I), say(MONTHLY_TOWARD, fact('monthlyDebtPaymentCents', '450', MONTHLY_TOWARD))],
      { facts: { debtPayment: 45_000 } },
    ],
    [
      'monthly toward ↛ debt balance',
      [ask(I), say(MONTHLY_TOWARD, fact('debtCents', '450', MONTHLY_TOWARD))],
      { absent: ['debtBalance'] },
    ],
    [
      'owed and paid → two facts',
      [
        ask(I),
        say(
          OWED_PAID,
          fact('debtCents', '12000', '$12,000 owed on my car loan'),
          fact('monthlyDebtPaymentCents', '450', '$450 paid monthly'),
        ),
      ],
      { facts: { debtBalance: 1_200_000, debtPayment: 45_000 } },
    ],
    [
      'owed and paid ↛ swapped',
      [
        ask(I),
        say(
          OWED_PAID,
          fact('debtCents', '450', '$450 paid monthly'),
          fact('monthlyDebtPaymentCents', '12000', '$12,000 owed on my car loan'),
        ),
      ],
      { absent: ['debtBalance', 'debtPayment'] },
    ],
    [
      'owed and paid ↛ one amount reused',
      [
        ask(I),
        say(
          OWED_PAID,
          fact('debtCents', '12000', '$12,000 owed on my car loan'),
          fact('monthlyDebtPaymentCents', '12000', '$12,000 owed on my car loan'),
        ),
      ],
      { facts: { debtBalance: 1_200_000 }, absent: ['debtPayment'] },
    ],
    // Living expenses versus debt payments.
    [
      'groceries → necessities',
      [ask(I), say(GROCERIES, fact('monthlyEssentialsCents', '900', GROCERIES))],
      { facts: { essentialSpending: 90_000 } },
    ],
    [
      'groceries ↛ debt payment',
      [ask(I), say(GROCERIES, fact('monthlyDebtPaymentCents', '900', GROCERIES))],
      { absent: ['debtPayment'] },
    ],
    [
      'equal dollars, separate occurrences → both',
      [
        ask(I),
        say(
          SAME_DOLLARS,
          fact('monthlyEssentialsCents', '800', 'rent payment is $800 a month'),
          fact('monthlyDebtPaymentCents', '800', 'card payment is $800 a month'),
        ),
      ],
      { facts: { essentialSpending: 80_000, debtPayment: 80_000 } },
    ],
    [
      'explicit category beats the question',
      [ask('monthlyCommittedCents'), say(RENT, fact('monthlyCommittedCents', '1800', RENT))],
      { absent: ['committedSpending'] },
    ],
    [
      'omitted period ↛ monthly payment',
      [
        ask(I),
        say(
          'My card payment is $200.',
          fact('monthlyDebtPaymentCents', '200', 'card payment is $200'),
        ),
      ],
      { absent: ['debtPayment'] },
    ],
    // Contributions versus balances and spending.
    [
      'savings flow → monthly set-aside',
      [ask(I), say(SAVINGS, fact('monthlySavingsCents', '500', SAVINGS))],
      { facts: { savingsContribution: 50_000 } },
    ],
    [
      'savings flow ↛ emergency balance',
      [ask(I), say(SAVINGS, fact('emergencySavingsCents', '500', SAVINGS))],
      { absent: ['emergencySavings'] },
    ],
    [
      'savings flow ↛ investments balance',
      [ask(I), say(SAVINGS, fact('eligibleInvestmentsCents', '500', SAVINGS))],
      { absent: ['eligibleInvestments'] },
    ],
    [
      '401(k) answering the set-aside question → set-aside',
      [ask('monthlySavingsCents'), say(K401, fact('monthlySavingsCents', '600', K401))],
      { facts: { savingsContribution: 60_000 } },
    ],
    [
      '401(k) ↛ retirement spending',
      [ask(I), say(K401, fact('monthlyRetirementSpendingCents', '600', K401))],
      { absent: ['desiredLifestyleSpending'] },
    ],
    // Income next to a debt; one occurrence offered as two figures.
    [
      'income beside a debt → income and debt',
      [
        ask(I),
        say(
          'I get paid $9,000 a month and owe $2,000 on a card.',
          fact('monthlyIncomeCents', '9000', 'I get paid $9,000 a month'),
          fact('debtCents', '2000', 'owe $2,000 on a card'),
        ),
      ],
      { facts: { debtBalance: 200_000 }, absent: ['debtPayment'] },
    ],
    [
      'income beside a debt ↛ debt payment',
      [
        ask(I),
        say(
          'I get paid $9,000 a month and owe $2,000 on a card.',
          fact('monthlyDebtPaymentCents', '9000', 'I get paid $9,000 a month'),
        ),
      ],
      { absent: ['debtPayment'] },
    ],
    [
      'one loan payment offered as bills and debt payment → neither guessed',
      [
        ask(I),
        say(
          'My car loan payment is $450 a month.',
          fact('monthlyCommittedCents', '450', 'car loan payment is $450 a month'),
          fact('monthlyDebtPaymentCents', '450', 'car loan payment is $450 a month'),
        ),
      ],
      { absent: ['committedSpending', 'debtPayment'] },
    ],
    [
      'one balance offered as debt and payment → debt only',
      [
        ask(I),
        say(LEFT, fact('debtCents', '12000', LEFT), fact('monthlyDebtPaymentCents', '12000', LEFT)),
      ],
      { facts: { debtBalance: 1_200_000 }, absent: ['debtPayment'] },
    ],
    // What a payment is for comes from its own words, never from a debt elsewhere (Codex 88b269f).
    [
      'club membership payment beside a car loan ↛ debt payment',
      [ask(I), say(CLUB, fact('monthlyDebtPaymentCents', '350', CLUB_QUOTE))],
      { absent: ['debtPayment'] },
    ],
    [
      'paying for the club beside a car loan ↛ debt payment',
      [
        ask(I),
        say(
          'I pay $350 a month for my club, and I still owe on my car loan.',
          fact('monthlyDebtPaymentCents', '350', 'I pay $350 a month for my club'),
        ),
      ],
      { absent: ['debtPayment'] },
    ],
    [
      'gym membership payment beside a card balance → balance only',
      [
        ask(I),
        say(
          'My gym membership payment is $60 a month and I owe $2,000 on a card.',
          fact('monthlyDebtPaymentCents', '60', 'gym membership payment is $60 a month'),
          fact('debtCents', '2000', 'I owe $2,000 on a card'),
        ),
      ],
      { facts: { debtBalance: 200_000 }, absent: ['debtPayment'] },
    ],
    [
      'control: car payment → debt payment',
      [
        ask(I),
        say(
          'My car payment is $450 a month.',
          fact('monthlyDebtPaymentCents', '450', 'My car payment is $450 a month'),
        ),
      ],
      { facts: { debtPayment: 45_000 } },
    ],
    [
      'control: paying for a student loan → debt payment',
      [
        ask(I),
        say(
          'I pay $300 a month for my student loan.',
          fact('monthlyDebtPaymentCents', '300', 'I pay $300 a month for my student loan'),
        ),
      ],
      { facts: { debtPayment: 30_000 } },
    ],
    [
      'control: unnamed payment after a card balance → debt payment',
      [
        ask(I),
        say(
          'I owe $9,000 on a credit card and pay $350 a month.',
          fact('debtCents', '9000', 'I owe $9,000 on a credit card'),
          fact('monthlyDebtPaymentCents', '350', 'pay $350 a month'),
        ),
      ],
      { facts: { debtBalance: 900_000, debtPayment: 35_000 } },
    ],
    // A correction keeps its target.
    [
      'correction of a pending payment',
      [
        ask(I),
        {
          ...say(MONTHLY_TOWARD, fact('monthlyDebtPaymentCents', '450', MONTHLY_TOWARD)),
          then: [],
        },
        say('Sorry, I meant $500.', fact('monthlyDebtPaymentCents', '500', '$500')),
      ],
      { facts: { debtPayment: 50_000 } },
    ],
  ];
  const out = new Map<string, Awaited<ReturnType<typeof run>>>();

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const [id, turns, expect] of CASES) {
        out.set(id, await runAI({ id, category: 'journey', title: id, turns, expect }));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 300_000);

  it.each(CASES.map(([id]) => id))('%s', (id) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
  });

  it('a repayment with no period is asked about, never assumed monthly', () => {
    const reply = out.get('B repayment ↛ monthly payment (cadence unconfirmed)')!.replies[1];
    expect(reply).toContain('Is $300 a monthly amount, or does it cover some other period?');
  });
});

describe('one known debt payment is never also other bills (route → confirmation → save → reload)', () => {
  const ask = (selected: string) => ({
    say: 'I want to get my finances in order.',
    model: m({ questionField: selected }),
    then: ['confirm'] as Act[],
  });
  const say = (text: string, ...facts: ReturnType<typeof fact>[]) => ({
    say: text,
    model: m({ facts }),
    then: ['confirm'] as Act[],
  });
  const C = 'monthlyCommittedCents';
  const bills = (text: string, raw = '450') => say(text, fact(C, raw, text.replace(/\.$/, '')));
  const PAYMENT = 'I pay $450 a month toward my car loan';
  const separate = (then: Act[] = ['confirm']) => ({
    ...say(
      `${PAYMENT}, and that payment is separate from our other bills.`,
      fact('monthlyDebtPaymentCents', '450', PAYMENT),
      fact('debtPaymentTreatment', 'separate', 'that payment is separate from our other bills'),
    ),
    then,
  });
  const KNOWN = 'Is $450 a month the debt payment you already gave me, or a different bill?';
  const KEPT = { debtPayment: 45_000, debtPaymentTreatment: 'separate' };
  type Case = [
    id: string,
    turns: Conversation['turns'],
    expect: Conversation['expect'],
    asked?: string,
  ];
  const I = 'monthlyIncomeCents';
  const CASES: Case[] = [
    // The same obligation said again under other bills: asked about, never confirmed.
    [
      'car loan payment repeated as bills',
      [ask(I), separate(), bills('My car loan payment is $450 a month.')],
      { facts: KEPT, absent: ['committedSpending'] },
      KNOWN,
    ],
    [
      'car payment repeated as bills',
      [ask(I), separate(), bills('My car payment is $450 a month.')],
      { facts: KEPT, absent: ['committedSpending'] },
      'Is $450 a month the debt payment you already gave me',
    ],
    [
      '"that same" payment offered as bills',
      [ask(I), separate(), bills('That same $450 car loan payment is one of our must-pay bills.')],
      { facts: KEPT, absent: ['committedSpending'] },
    ],
    [
      'repayment words repeated as bills',
      [ask(I), separate(), bills('I pay $450 a month toward my car loan.')],
      { facts: KEPT, absent: ['committedSpending'] },
    ],
    [
      'payment still waiting for review, repeated as bills',
      [ask(I), separate([]), bills('My car loan payment is $450 a month.')],
      { absent: ['committedSpending'] },
      KNOWN,
    ],
    [
      'another debt payment offered as bills is asked about too',
      [ask(I), separate(), bills('My student loan payment is $200 a month.', '200')],
      { facts: KEPT, absent: ['committedSpending'] },
      'Is $200 a month the debt payment you already gave me, or a different bill?',
    ],
    // Controls: an equal amount that is another obligation is still other bills.
    [
      'control: other bills of the same amount',
      [ask(I), separate(), bills('Our other must-pay bills are $450 a month.')],
      { facts: { ...KEPT, committedSpending: 45_000 } },
    ],
    [
      'control: a $450 daycare bill',
      [ask(I), separate(), bills('Our daycare bill is $450 a month.')],
      { facts: { ...KEPT, committedSpending: 45_000 } },
    ],
    [
      'control: a bare answer to the bills question that leaves the payment out',
      [ask(I), separate(), ask(C), bills('$450.')],
      { facts: { ...KEPT, committedSpending: 45_000 } },
      'What other must-pay bills do you have each month, not counting the debt payment you already gave me?',
    ],
    [
      'control: bills first, then the payment',
      [ask(I), bills('Our other must-pay bills are $900 a month.', '900'), separate()],
      { facts: { ...KEPT, committedSpending: 90_000 } },
    ],
    [
      'control: payment included in a bills total',
      [
        ask(I),
        say(
          `${PAYMENT}, and that payment is included in our other bills.`,
          fact('monthlyDebtPaymentCents', '450', PAYMENT),
          fact('debtPaymentTreatment', 'included', 'that payment is included in our other bills'),
        ),
        bills('Our other must-pay bills are $900 a month, including the car loan payment.', '900'),
      ],
      {
        facts: { debtPayment: 45_000, debtPaymentTreatment: 'included', committedSpending: 90_000 },
      },
    ],
  ];
  const out = new Map<string, Awaited<ReturnType<typeof run>>>();
  /** A full fictional profile, so Today and Safety are calculated, with true bills of $200. */
  const PROFILE = [
    ask(I),
    say('We take home $6,000 a month.', fact(I, '6000', 'We take home $6,000 a month')),
    say(
      'Necessities are $2,000 a month.',
      fact('monthlyEssentialsCents', '2000', 'Necessities are $2,000 a month'),
    ),
    bills('Our other must-pay bills are $200 a month.', '200'),
    say(
      'Meals out and fun are $300 a month.',
      fact('monthlyDiningEntertainmentCents', '300', 'Meals out and fun are $300 a month'),
    ),
    say(
      'Travel is $100 a month.',
      fact('monthlyDiscretionaryTravelCents', '100', 'Travel is $100 a month'),
    ),
    say(
      'We have $9,000 set aside for emergencies.',
      fact('emergencySavingsCents', '9000', 'We have $9,000 set aside for emergencies'),
    ),
    separate(),
    bills('My car loan payment is $450 a month.'),
  ];

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const [id, turns, expect] of [
        ...CASES,
        ['full profile', PROFILE, { facts: { committedSpending: 20_000 } }] as Case,
      ]) {
        out.set(id, await runAI({ id, category: 'journey', title: id, turns, expect }));
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }, 300_000);

  it.each(CASES.map(([id]) => id))('%s', (id) => {
    const r = out.get(id)!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    const asked = CASES.find(([c]) => c === id)![3];
    if (asked) expect(r.replies.join(' ')).toContain(asked);
  });

  it('after save and reload, Today and Safety count the $450 payment once', () => {
    const r = out.get('full profile')!;
    expect([...r.critical, ...r.failed]).toEqual([]);
    const saved = parseStored(JSON.stringify(r.app));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const confirmedFacts = saved.state.ledger.filter((f) => f.status === 'confirmed');
    expect(
      confirmedFacts.filter((f) => f.field === 'committedSpending').map((f) => f.value),
    ).toEqual([20_000]);
    const { engine } = snapshotOf(saved.state);
    // $2,000 + $200 + $300 + $100 + the $450 payment once.
    expect(engine.today).toMatchObject({ status: 'complete', spendingCents: 305_000 });
    // $2,000 + $200 + $450 once + half of $300.
    expect(engine.safety).toMatchObject({
      status: 'ready',
      input: { monthlyEmergencyBudgetCents: 280_000 },
    });
  });
});

describe('PR #67: the OpenAI route keeps every #65 and #66 outcome (recorded replies)', () => {
  it('gives the same outcome, replies, notes and confirmations as Gemini, case by case', () => {
    expect(TWINS.length).toBeGreaterThan(100);
    const differ = TWINS.filter(
      (t) =>
        JSON.stringify([t.openai.critical, t.openai.failed, t.openai.replies]) !==
          JSON.stringify([t.gemini.critical, t.gemini.failed, t.gemini.replies]) ||
        JSON.stringify(t.openai.app.ledger.map((f) => [f.field, f.value, f.status])) !==
          JSON.stringify(t.gemini.app.ledger.map((f) => [f.field, f.value, f.status])),
    ).map((t) => t.id);
    expect(differ).toEqual([]);
    expect(TWINS.every((t) => t.openai.critical.length === 0 && t.openai.failed.length === 0)).toBe(
      true,
    );
  });

  /**
   * The three mocked OpenAI route regressions from the Codex review of #67, RECONSTRUCTED here:
   * that review's text is not on GitHub, so these are the closest #65/#66 cases, asserted on
   * the OpenAI run. Replace them with Codex's exact cases if they differ.
   */
  const openaiRun = (id: string) => {
    const t = TWINS.find((x) => x.id === id);
    expect(t, id).toBeDefined();
    return t!.openai;
  };
  it('reconstructed Codex case 1: OpenAI’s own question text is never shown', () => {
    const r = openaiRun('take-home-save');
    expect(r.replies.join(' ')).not.toContain('How much of your take-home pay do you save');
    expect([...r.critical, ...r.failed]).toEqual([]);
  });
  it('reconstructed Codex case 2: a bare amount OpenAI proposes as a debt balance is refused', () => {
    const r = openaiRun('F-clarified');
    expect([...r.critical, ...r.failed]).toEqual([]);
    expect(r.app.ledger.some((f) => f.field === 'debtBalance')).toBe(false);
  });
  it('reconstructed Codex case 3: a known $450 debt payment is never also other bills', () => {
    const r = openaiRun('car loan payment repeated as bills');
    expect([...r.critical, ...r.failed]).toEqual([]);
    expect(r.app.ledger.some((f) => f.field === 'committedSpending')).toBe(false);
    expect(r.replies.join(' ')).toContain('Is $450 a month the debt payment you already gave me');
  });
});
