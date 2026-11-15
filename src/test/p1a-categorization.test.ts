import { describe, expect, it } from 'vitest';
import type { Field } from '@/lib/intake/contracts';
import { clarifyingQuestion, factProblem } from '@/lib/intake/money-meaning';

/**
 * P1a (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md): each amount is judged in its own words.
 * Emergency cash needs words saying it is for emergencies (or a lone answer to the emergency
 * question); money earmarked for a home is never emergency cash or investments; a total is
 * never one spending category. Each refusal that the person can resolve gets one question.
 */
const said = (message: string, history: { role: 'user' | 'model'; text: string }[] = []) => ({
  message,
  history,
});
const problem = (message: string, field: Field, amount: number, evidence = message, history = []) =>
  factProblem(said(message, history), field, amount, evidence).problem;

describe('emergency cash is designated money, never assumed', () => {
  for (const [message, amount] of [
    ['We earn $8,000 a month after tax and have $20,000 saved.', 20_000],
    ['We have $20,000 in savings.', 20_000],
    ['Our savings account has $15,000.', 15_000],
    ['There is $5,000 in the bank.', 5_000],
  ] as const)
    it(`unnamed savings ask instead: “${message}”`, () => {
      expect(problem(message, 'emergencySavingsCents', amount)).toBe('unclear_bucket');
    });

  for (const [message, amount] of [
    ['The $20,000 is our home deposit fund, not emergency savings.', 20_000],
    ['We have $20,000 saved toward the house.', 20_000],
    ['We have $20,000 for the down payment.', 20_000],
    ['We set aside $30,000 for the mortgage.', 30_000],
  ] as const)
    it(`home money is never emergency cash or investments: “${message}”`, () => {
      expect(problem(message, 'emergencySavingsCents', amount)).not.toBeNull();
      expect(problem(message, 'eligibleInvestmentsCents', amount)).toBe('wrong_bucket');
    });

  for (const [message, amount] of [
    ['We have $9,000 in emergency savings.', 9_000],
    ['Our rainy day fund is $4,000.', 4_000],
    ['Emergency fund: $12,000.', 12_000],
    ['Our house emergency fund is $6,000.', 6_000],
    ['We keep $4,000 set aside for emergencies.', 4_000],
  ] as const)
    it(`named emergency cash is still accepted: “${message}”`, () => {
      expect(problem(message, 'emergencySavingsCents', amount)).toBeNull();
    });

  it('a lone amount answering the emergency question is accepted', () => {
    const history = [
      { role: 'model' as const, text: 'How much cash is set aside just for emergencies?' },
    ];
    expect(
      factProblem(said('$12,000.', history), 'emergencySavingsCents', 12_000, '$12,000').problem,
    ).toBeNull();
  });

  it('two amounts answering the emergency question are not assumed to be emergency cash', () => {
    const history = [
      { role: 'model' as const, text: 'How much cash is set aside just for emergencies?' },
    ];
    expect(
      factProblem(said('$12,000 and $3,000.', history), 'emergencySavingsCents', 12_000, '$12,000')
        .problem,
    ).toBe('unclear_bucket');
  });

  it('investments without home words keep today’s rule', () => {
    expect(
      problem('We have $80,000 in investments.', 'eligibleInvestmentsCents', 80_000),
    ).toBeNull();
  });
});

describe('a total is never one spending category', () => {
  for (const [message, field] of [
    ['We spend about $4,000 a month in total.', 'monthlyEssentialsCents'],
    ['Altogether we spend $4,000 a month.', 'monthlyEssentialsCents'],
    ['Everything comes to $4,000 a month.', 'monthlyCommittedCents'],
    ['Overall we spend $4,000 a month.', 'monthlyDiningEntertainmentCents'],
    ['All in, it is $4,000 a month.', 'monthlyDiscretionaryTravelCents'],
  ] as const)
    it(`“${message}” is not ${field}`, () => {
      expect(problem(message, field, 4_000)).toBe('total_not_component');
    });

  for (const [message, field, amount] of [
    ['Our total essentials are $3,000 a month.', 'monthlyEssentialsCents', 3_000],
    ['Rent and groceries total $2,500 a month.', 'monthlyEssentialsCents', 2_500],
    ['Other bills come to $400 a month in total.', 'monthlyCommittedCents', 400],
    ['Travel is $200 a month overall.', 'monthlyDiscretionaryTravelCents', 200],
  ] as const)
    it(`a named category with total words is still that category: “${message}”`, () => {
      expect(problem(message, field, amount)).toBeNull();
    });

  it('a component beside a total keeps its own clause', () => {
    const message = 'Our essentials are $2,800 a month and we spend $4,000 a month in total.';
    expect(
      problem(message, 'monthlyEssentialsCents', 2_800, 'Our essentials are $2,800 a month'),
    ).toBeNull();
    expect(
      problem(message, 'monthlyEssentialsCents', 4_000, 'we spend $4,000 a month in total'),
    ).toBe('total_not_component');
  });

  it('income is not affected by total words', () => {
    expect(
      problem('In total we take home $7,000 a month.', 'monthlyIncomeCents', 7_000),
    ).toBeNull();
  });
});

describe('one clarifying question in the person’s own words', () => {
  it('asks what unnamed savings are for', () => {
    const message = 'We earn $8,000 a month after tax and have $20,000 saved.';
    expect(
      clarifyingQuestion(said(message), [
        { field: 'emergencySavingsCents', raw: '$20,000', evidence: 'have $20,000 saved' },
      ]),
    ).toBe(
      'Is the $20,000 you mentioned set aside just for emergencies, or is it for something else, like a home or investments?',
    );
  });

  it('does not ask when the person already said the money is for the home', () => {
    const message = 'The $20,000 is our home deposit fund, not emergency savings.';
    expect(
      clarifyingQuestion(said(message), [
        { field: 'emergencySavingsCents', raw: '$20,000', evidence: message },
      ]),
    ).toBeNull();
  });

  it('asks whether a total is all spending', () => {
    const message = 'We take home $7,000 a month and spend about $4,000 a month in total.';
    expect(
      clarifyingQuestion(said(message), [
        {
          field: 'monthlyEssentialsCents',
          raw: '$4,000',
          evidence: 'spend about $4,000 a month in total',
        },
      ]),
    ).toBe(
      'Is $4,000 a month all of your spending, or only necessities? I use necessities, other required bills, meals out and fun, and travel separately.',
    );
  });
});

describe('Codex PR #55 P1: home earmarking wins, and a negated bucket is no evidence', () => {
  for (const [message, amount] of [
    // No comma: "not emergency savings" is in the amount's own clause.
    ['The $20,000 is our home deposit fund not emergency savings.', 20_000],
    ['We have $20,000 in investments earmarked for a home.', 20_000],
    ['Our brokerage account holds $20,000 for the down payment.', 20_000],
    ['We keep $15,000 in a reserve account for the house.', 15_000],
  ] as const)
    it(`never emergency cash or investments: “${message}”`, () => {
      expect(problem(message, 'emergencySavingsCents', amount)).toBe('wrong_bucket');
      expect(problem(message, 'eligibleInvestmentsCents', amount)).toBe('wrong_bucket');
    });

  for (const [message, field, amount] of [
    ['We have $8,000 saved, not emergency savings.', 'emergencySavingsCents', 8_000],
    ['We have $8,000 saved that is not for emergencies.', 'emergencySavingsCents', 8_000],
  ] as const)
    it(`a negated bucket is not a designation: “${message}”`, () => {
      expect(problem(message, field, amount)).not.toBeNull();
    });

  for (const [message, field, amount] of [
    ['Our house emergency fund is $6,000.', 'emergencySavingsCents', 6_000],
    ['Our home emergency fund is $6,000.', 'emergencySavingsCents', 6_000],
    ['We have $5,000 for emergencies, not for the house.', 'emergencySavingsCents', 5_000],
    ['We have $80,000 invested, not for the house.', 'eligibleInvestmentsCents', 80_000],
    ['We have $9,000 in emergency savings.', 'emergencySavingsCents', 9_000],
    ['We have $80,000 in investments.', 'eligibleInvestmentsCents', 80_000],
  ] as const)
    it(`positive control still accepted: “${message}”`, () => {
      expect(problem(message, field, amount)).toBeNull();
    });
});

describe('Codex PR #55 P2: a category a total merely includes does not name the amount', () => {
  for (const [message, field] of [
    [
      'Our total household spending is $6,000 a month including rent and groceries.',
      'monthlyEssentialsCents',
    ],
    ['Our total household spending including bills is $6,000 a month.', 'monthlyCommittedCents'],
    ['Our total household spending including bills is $6,000 a month.', 'monthlyEssentialsCents'],
    [
      'Overall we spend $6,000 a month such as travel and dining.',
      'monthlyDiscretionaryTravelCents',
    ],
  ] as const)
    it(`“${message}” is not ${field}`, () => {
      expect(problem(message, field, 6_000)).toBe('total_not_component');
    });

  for (const [message, field, amount] of [
    ['Our total essentials are $3,000 per month.', 'monthlyEssentialsCents', 3_000],
    ['Our total essentials are $3,000 a month.', 'monthlyEssentialsCents', 3_000],
    ['Our essentials including rent are $3,000 a month.', 'monthlyEssentialsCents', 3_000],
    ['Total bills, including insurance, are $500 a month.', 'monthlyCommittedCents', 500],
  ] as const)
    it(`positive control still accepted: “${message}”`, () => {
      expect(problem(message, field, amount)).toBeNull();
    });
});
