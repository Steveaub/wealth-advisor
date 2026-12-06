/**
 * Continuous fictional conversation regression (MOCKED provider).
 *
 * The mocked model replies here are written the way a real model tends to answer: they
 * restate the person's numbers, occasionally add an arithmetic claim, ask a question that
 * was already answered, or drift back to retirement. These tests check that our pipeline
 * keeps the natural answer, removes only what is unsafe, never re-asks supplied facts and
 * never lets unconfirmed notes reach the calculators. They do not measure real model quality.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  confirmed,
  emptyState,
  review,
  responseSchema,
  type IntakeRequest,
  type IntakeResponse,
  type IntakeState,
} from './contracts';
import { converseIntake } from './gemini';
import { intakeSummary } from './finance';
import { proposedFact, questions } from './discovery';

const say = {
  household:
    'My wife and I take home $9,200 a month and we have 1 kid. We want to buy a bigger house in about three years and retire someday.',
  today:
    'Hold on, before retirement, how are we doing right now? Necessities run $4,500, other must-pay bills are $600, meals out $800, and we have $27,000 in emergency savings and $85,000 invested, plus $9,000 on a credit card.',
  debt: 'The card is at 24% and we pay $350 a month, which is already part of the $600 in bills. Should we pay off the card first or keep saving for the house?',
  retire: 'OK, back to retirement. We’d like to retire at 60 and spend about $7,000 a month.',
  correct: 'Actually, I was wrong: we have $95,000 invested, not $85,000.',
};

const model = (extra: Record<string, unknown>) => ({
  intent: 'intake',
  intentEvidence: '',
  acknowledgement: '',
  explanation: '',
  question: 'What would you like to look at next?',
  questionField: null,
  facts: [],
  goals: [],
  ...extra,
});

// What a reasonable model might return for each turn, including realistic mistakes.
const replies = {
  household: model({
    intentEvidence: 'take home $9,200 a month',
    acknowledgement: 'Thanks, that gives me a good starting picture of your household.',
    explanation:
      'With a house in about three years and retirement later, the near-term goal will shape how much flexibility you have today.',
    question: 'About how much goes to necessities each month, such as housing and groceries?',
    questionField: 'monthlyEssentialsCents',
    facts: [
      { field: 'householdNote', raw: '', evidence: 'My wife and I', estimated: false },
      { field: 'dependents', raw: '1', evidence: 'we have 1 kid', estimated: false },
      {
        field: 'monthlyIncomeCents',
        raw: '9200',
        evidence: 'take home $9,200 a month',
        estimated: false,
      },
    ],
    goals: [
      {
        kind: 'home',
        name: 'Bigger house',
        target: '',
        evidence: 'buy a bigger house in about three years',
        estimated: false,
      },
      {
        kind: 'retirement',
        name: 'Retirement',
        target: '',
        evidence: 'retire someday',
        estimated: false,
      },
    ],
  }),
  today: model({
    intent: 'current_finances',
    intentEvidence: 'how are we doing right now?',
    acknowledgement: 'Happy to look at today first.',
    explanation:
      'You mentioned $27,000 set aside for emergencies, which is a real cushion. That leaves you $3,300 a month after spending. The credit card balance is the piece I would want to understand best, because card interest can quietly outrun other progress. Your investments are long-term money, not backup cash.',
    // Realistic drift: the model steers back to retirement during a review.
    question: questions.monthlyRetirementSpendingCents,
    questionField: 'monthlyRetirementSpendingCents',
    facts: [
      {
        field: 'monthlyEssentialsCents',
        raw: '4500',
        evidence: 'Necessities run $4,500',
        estimated: false,
      },
      {
        field: 'monthlyCommittedCents',
        raw: '600',
        evidence: 'other must-pay bills are $600',
        estimated: false,
      },
      {
        field: 'monthlyDiningEntertainmentCents',
        raw: '800',
        evidence: 'meals out $800',
        estimated: false,
      },
      {
        field: 'emergencySavingsCents',
        raw: '27000',
        evidence: '$27,000 in emergency savings',
        estimated: false,
      },
      {
        field: 'eligibleInvestmentsCents',
        raw: '85000',
        evidence: '$85,000 invested',
        estimated: false,
      },
      {
        field: 'debtCents',
        raw: '9000',
        evidence: '$9,000 on a credit card',
        estimated: false,
      },
    ],
  }),
  debt: model({
    intent: 'answer_question',
    intentEvidence: 'Should we pay off the card first or keep saving for the house?',
    acknowledgement: 'Thanks, and good catch that the $350 is already inside your bills.',
    explanation:
      'At 24%, the card is very likely your most expensive money, so paying it down usually beats growing a house fund that earns far less. Paying it off would save about $2,160 a year. The trade-off is timing: faster payoff can push the house back or shrink the down payment. Keep the emergency cash intact either way, so a surprise does not go back on the card.',
    // Realistic mistake: asks for the rate that was just given.
    question: questions.debtRatePercent,
    questionField: 'debtRatePercent',
    facts: [
      { field: 'debtRatePercent', raw: '24', evidence: 'The card is at 24%', estimated: false },
      {
        field: 'monthlyDebtPaymentCents',
        raw: '350',
        evidence: 'we pay $350 a month',
        estimated: false,
      },
      {
        field: 'debtPaymentTreatment',
        raw: 'included',
        evidence: 'which is already part of the $600 in bills',
        estimated: false,
      },
      // Realistic double-count mistake: the component proposed as the bill total.
      {
        field: 'monthlyCommittedCents',
        raw: '350',
        evidence: 'we pay $350 a month',
        estimated: false,
      },
    ],
  }),
  retire: model({
    intent: 'resume_intake',
    // Straight apostrophe while the person typed a curly one.
    intentEvidence: "OK, back to retirement. We'd like to retire at 60",
    acknowledgement: 'Back to retirement it is.',
    explanation:
      'Retiring at 60 on about $7,000 a month in today’s dollars gives us a clear lifestyle target to model once you confirm it.',
    // Realistic repeat: asks for the spending just supplied.
    question: questions.monthlyRetirementSpendingCents,
    questionField: 'monthlyRetirementSpendingCents',
    facts: [
      { field: 'retirementAge', raw: '60', evidence: 'retire at 60', estimated: false },
      {
        field: 'monthlyRetirementSpendingCents',
        raw: '7000',
        evidence: 'spend about $7,000 a month',
        estimated: true,
      },
    ],
  }),
  correct: model({
    intentEvidence: 'we have $95,000 invested',
    acknowledgement: 'No problem, I’ve noted $95,000 invested as a correction.',
    question: 'How much do you usually set aside each month?',
    questionField: 'monthlySavingsCents',
    facts: [
      {
        field: 'eligibleInvestmentsCents',
        raw: '95000',
        evidence: 'we have $95,000 invested',
        estimated: false,
      },
    ],
  }),
};

function enable() {
  vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
  vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function provider(data: unknown) {
  const fetch = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(data) }] } },
        ],
      }),
    ),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

/** Mirrors the page: bounded history, active notes only, user reviews afterwards. */
class Conversation {
  state: IntakeState = emptyState();
  history: IntakeRequest['history'] = [];
  async send(message: string): Promise<IntakeResponse> {
    const result = responseSchema.parse(
      await converseIntake({
        message,
        turnId: crypto.randomUUID(),
        history: this.history.slice(-12),
        state: this.state,
        consent: true,
        providerConsent: true,
      }),
    );
    for (const note of [...result.facts, ...result.goals]) expect(message).toContain(note.evidence);
    this.state = {
      facts: [...this.state.facts, ...result.facts],
      goals: [...this.state.goals, ...result.goals],
    };
    this.history.push({ role: 'user', text: message }, { role: 'model', text: result.reply });
    return result;
  }
  confirm(result: IntakeResponse) {
    for (const n of [...result.facts, ...result.goals]) this.state = review(this.state, n.id, true);
  }
}
const questionCount = (reply: string) => (reply.match(/\?/g) ?? []).length;

describe('continuous ten-minute fictional conversation (mocked Gemini)', () => {
  it('answers, adapts to interruptions, avoids re-asking and keeps calculations confirmation-gated', async () => {
    enable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = new Conversation();

    // 1. Household finances and multiple goals.
    provider(replies.household);
    const t1 = await c.send(say.household);
    expect(t1.mode).toBe('gemini');
    expect(t1.goals.map((g) => g.kind)).toEqual(['home', 'retirement']);
    expect(t1.reply).toContain('About how much goes to necessities');
    expect(t1.reply).not.toContain('retirement to cover'); // retirement is not forced
    expect(confirmed(c.state).monthlyIncomeCents).toBeUndefined();
    c.confirm(t1);
    expect(confirmed(c.state).monthlyIncomeCents).toBe(920000);

    // 2. Interruption to discuss current finances.
    const fetch2 = provider(replies.today);
    const t2 = await c.send(say.today);
    expect(t2.mode).toBe('gemini');
    expect(t2.intent).toBe('current_finances');
    expect(t2.reply).toContain('You mentioned $27,000'); // grounded number survives
    expect(t2.reply).not.toContain('3,300'); // invented arithmetic removed
    expect(t2.reply).toContain('card interest can quietly outrun');
    expect(t2.reply).not.toContain('retirement to cover'); // deferred as asked
    expect(t2.reply).toContain('What interest rates apply to your credit cards?');
    expect(questionCount(t2.reply)).toBe(1);
    expect(t2.reply).not.toContain('emergency cash covers about'); // nothing confirmed yet
    expect(intakeSummary(c.state).runway).toBeNull();
    const sent = JSON.parse(JSON.parse(fetch2.mock.calls[0][1].body).contents[0].parts[0].text);
    expect(sent.alreadyAnswered).toEqual(
      expect.arrayContaining(['monthlyIncomeCents', 'dependents']),
    );
    expect(sent.stillMissing).toContain('debtRatePercent');
    c.confirm(t2);
    const runway = intakeSummary(c.state).runway!;
    expect(runway.toFixed(1)).toBe('4.9'); // 27000 / (4500 + 600 + 800 / 2)

    // 3 + 4. High-interest debt vs house, with the payment already inside bills.
    const before = intakeSummary(c.state);
    provider(replies.debt);
    const t3 = await c.send(say.debt);
    expect(t3.mode).toBe('gemini');
    expect(t3.intent).toBe('answer_question');
    expect(t3.reply).toContain('At 24%, the card is very likely your most expensive money');
    expect(t3.reply).toContain('push the house back');
    expect(t3.reply).toContain('emergency cash intact');
    expect(t3.reply).not.toContain('2,160'); // invented savings figure removed
    expect(t3.reply).not.toContain('What interest rate'); // already supplied
    expect(t3.reply).toContain('awaiting your confirmation');
    expect(questionCount(t3.reply)).toBe(1);
    expect(t3.facts.map((f) => f.field)).toEqual([
      'debtRatePercent',
      'monthlyDebtPaymentCents',
      'debtPaymentTreatment',
    ]); // the bill total is not replaced by its component
    expect(intakeSummary(c.state)).toEqual(before); // pending
    c.confirm(t3);
    expect(confirmed(c.state).monthlyCommittedCents).toBe(60000);
    expect(intakeSummary(c.state)).toEqual(before); // confirmed, still not double-counted

    // 5. Return to retirement after changing topics.
    provider(replies.retire);
    const t4 = await c.send(say.retire);
    expect(t4.mode).toBe('gemini');
    expect(t4.intent).toBe('resume_intake');
    expect(t4.reply).toContain('Retiring at 60 on about $7,000 a month');
    expect(t4.reply).not.toContain('retirement to cover'); // never re-asked
    expect(questionCount(t4.reply)).toBe(1);
    const spending = t4.facts.find((f) => f.field === 'monthlyRetirementSpendingCents')!;
    expect(spending).toMatchObject({ value: 700000, status: 'estimated' });
    expect(t4.facts.find((f) => f.field === 'retirementAge')).toMatchObject({ value: 60 });
    expect(intakeSummary(c.state).funded).toBeNull(); // estimate not yet confirmed
    c.confirm(t4);
    const fundedBefore = intakeSummary(c.state).funded!;
    expect(fundedBefore.toFixed(2)).toBe('0.49'); // 85000 * 4% / 84000 * 12
    expect(c.state.facts.find((f) => f.id === spending.id)?.estimated).toBe(true);

    // 6. Correct previously reported information.
    provider(replies.correct);
    const t5 = await c.send(say.correct);
    expect(t5.mode).toBe('gemini');
    expect(t5.reply).toContain('$95,000');
    expect(confirmed(c.state).eligibleInvestmentsCents).toBe(8500000); // old value until confirmed
    expect(intakeSummary(c.state).funded).toBe(fundedBefore);
    c.confirm(t5);
    expect(confirmed(c.state).eligibleInvestmentsCents).toBe(9500000);
    expect(
      c.state.facts.filter((f) => f.field === 'eligibleInvestmentsCents').map((f) => f.status),
    ).toEqual(['superseded', 'confirmed']);
    expect(intakeSummary(c.state).funded!).toBeGreaterThan(fundedBefore);

    // Diagnostics are categories only: no message text, figures or credentials.
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('ungrounded_number');
    expect(logged).toContain('repeated_question');
    expect(logged).not.toMatch(/\d{3}|test-only-gemini-key|credit card|house/);
  });

  it('keeps the same conversation coherent when the provider is rate limited', async () => {
    enable();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
    const c = new Conversation();
    c.confirm(await c.send(say.household));
    const debt = await c.send(say.debt);
    expect(debt.fallbackReason).toBe('rate_limited');
    expect(debt.reply).not.toContain('What interest rate');
    const t = await c.send(say.retire);
    expect(t.mode).toBe('local');
    expect(t.fallbackReason).toBe('rate_limited');
    // The founder-test failure: fallback re-asked for spending that was just supplied.
    expect(t.facts.map((f) => [f.field, f.value])).toEqual(
      expect.arrayContaining([
        ['monthlyRetirementSpendingCents', 700000],
        ['retirementAge', 60],
      ]),
    );
    expect(t.reply).not.toContain('retirement to cover');
  });
});

describe('safe fallback diagnostics', () => {
  const input = (message = 'Hello, I take home $5000 a month') => ({
    message,
    turnId: 't',
    history: [],
    state: emptyState(),
    consent: true as const,
    providerConsent: true,
  });
  it.each([
    ['timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['network', () => Promise.reject(new TypeError('fetch failed test-only-gemini-key'))],
    ['http_error', () => Promise.resolve(new Response('secret body', { status: 500 }))],
    [
      'incomplete',
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS' }] })),
        ),
    ],
    ['invalid_json', () => Promise.resolve(new Response('not json'))],
    [
      'schema_mismatch',
      () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [
                { finishReason: 'STOP', content: { parts: [{ text: '{"reply":"x"}' }] } },
              ],
            }),
          ),
        ),
    ],
  ] as const)('reports %s as a category without content', async (reason, impl) => {
    enable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockImplementation(impl));
    const r = await converseIntake(input());
    expect(r.mode).toBe('local');
    expect(r.fallbackReason).toBe(reason);
    const logged = warn.mock.calls.flat().join(' ');
    // Category, plus allowlisted provider tokens for HTTP errors and schema paths with issue
    // codes for a format mismatch; never bodies, values or keys.
    expect(logged).toMatch(
      new RegExp(
        `^\\[intake\\] local fallback: ${reason}( http=\\d{3}( [a-z]+=[A-Za-z_|]+)*| issues=[A-Za-z0-9_.?:,]+)?$`,
      ),
    );
    expect(logged + JSON.stringify(r)).not.toMatch(/test-only-gemini-key|secret body/);
  });
  it('withholds explicit trading instructions as unsafe advice', async () => {
    enable();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    provider(model({ explanation: 'You should invest in index funds now.' }));
    expect((await converseIntake(input())).fallbackReason).toBe('unsafe_advice');
  });
  it('keeps a negated guarantee but drops an affirmative one', async () => {
    enable();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    provider(
      model({
        explanation: 'This is not a guarantee of any outcome. This plan is guaranteed to work.',
      }),
    );
    const r = await converseIntake(input());
    expect(r.mode).toBe('gemini');
    expect(r.reply).toContain('not a guarantee');
    expect(r.reply).not.toContain('guaranteed to work');
  });
  it('matches curly and straight apostrophes but stores the person’s exact words', () => {
    // A payment needs words linking it to a debt (PR #65 evidence audit): "the card".
    const message = 'We’re paying $350 a month toward the card.';
    const f = proposedFact(
      input(message),
      'monthlyDebtPaymentCents',
      '350',
      "We're paying $350 a month",
    );
    expect(f?.evidence).toBe('We’re paying $350 a month');
    expect(message).toContain(f!.evidence);
  });
});
