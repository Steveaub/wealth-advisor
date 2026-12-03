import { describe, expect, it } from 'vitest';
import { emptyState, type Fact, type Field, type IntakeRequest } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import {
  correctionTarget,
  factProblem,
  oneFieldPerAmount,
  questionFor,
} from '@/lib/intake/money-meaning';

/**
 * Categorization integrity (Codex technical-health audit, P1). An amount needs evidence for its
 * own category, and one occurrence of an amount is never two additive notes. Both proposers (the
 * local parser and Gemini) go through factProblem and oneFieldPerAmount. Route-level cases with
 * engine figures are the cat-* conversations in src/test/eval/conversations.ts. Fictional data.
 */

const request = (message: string, asked = ''): IntakeRequest => ({
  message,
  turnId: 'turn_cat',
  history: asked ? [{ role: 'model', text: asked }] : [],
  state: emptyState(),
  consent: true,
  providerConsent: true,
});
const problem = (message: string, field: Field, amount: number, evidence = message, asked = '') =>
  factProblem(request(message, asked), field, amount, evidence).problem;

describe('Defect A: one expense, one category', () => {
  const groceries = 'Our groceries are $800 a month.';
  it('"Our groceries are $800 a month" is necessities, never bills, fun or savings', () => {
    expect(problem(groceries, 'monthlyEssentialsCents', 800)).toBeNull();
    for (const field of [
      'monthlyCommittedCents',
      'monthlyDiningEntertainmentCents',
      'monthlyDiscretionaryTravelCents',
      'monthlySavingsCents',
    ] as const)
      expect(problem(groceries, field, 800), field).not.toBeNull();
  });

  it('one amount for two categories together is neither of them', () => {
    const said = 'Groceries and eating out come to $800 a month.';
    expect(problem(said, 'monthlyEssentialsCents', 800)).toBe('wrong_category');
    expect(problem(said, 'monthlyDiningEntertainmentCents', 800)).toBe('wrong_category');
  });

  it('one quoted amount claimed by two categories is never two notes', () => {
    // Both categories are named in the amount's own clause, so each passes on its own words.
    const said = '$800 a month goes to our rent bill.';
    const input = request(said);
    const facts = [
      proposedFact(input, 'monthlyEssentialsCents', '$800', said),
      proposedFact(input, 'monthlyCommittedCents', '$800', said),
    ].filter((f) => f !== null);
    expect(facts).toHaveLength(2);
    expect(oneFieldPerAmount(input, facts)).toEqual([]);
  });

  it('two separate $800s keep their own categories', () => {
    const said = 'Groceries are $800 a month and our electricity bill is $800 a month.';
    const input = request(said);
    expect(problem(said, 'monthlyEssentialsCents', 800, 'Groceries are $800 a month')).toBeNull();
    expect(
      problem(said, 'monthlyCommittedCents', 800, 'our electricity bill is $800 a month'),
    ).toBeNull();
    const facts = [
      proposedFact(input, 'monthlyEssentialsCents', '$800', 'Groceries are $800 a month'),
      proposedFact(input, 'monthlyCommittedCents', '$800', 'our electricity bill is $800 a month'),
    ].filter((f) => f !== null);
    expect(oneFieldPerAmount(input, facts).map((f) => f.field)).toEqual([
      'monthlyEssentialsCents',
      'monthlyCommittedCents',
    ]);
  });

  it('a lone amount answering a question about that category needs no category words', () => {
    expect(
      problem(
        '$1,000 a month.',
        'monthlyDiningEntertainmentCents',
        1000,
        '$1,000 a month',
        'About how much goes to meals out and fun each month?',
      ),
    ).toBeNull();
    expect(
      problem(
        '$1,000 a month.',
        'monthlyCommittedCents',
        1000,
        '$1,000 a month',
        'About how much goes to meals out and fun each month?',
      ),
    ).not.toBeNull();
  });

  it('the guided journey wording still reads as before', () => {
    const cashflow =
      'We take home $8,500 a month. Necessities are $4,000 including $2,200 rent, other bills are $500 for the car payment, and we spend $1,000 on meals out and fun and $700 on travel.';
    expect(problem(cashflow, 'monthlyEssentialsCents', 4000, 'Necessities are $4,000')).toBeNull();
    expect(problem(cashflow, 'monthlyCommittedCents', 500, 'other bills are $500')).toBeNull();
    expect(
      problem(cashflow, 'monthlyDiningEntertainmentCents', 1000, '$1,000 on meals out'),
    ).toBeNull();
    expect(problem(cashflow, 'monthlyDiscretionaryTravelCents', 700, '$700 on travel')).toBeNull();
    const saving = 'We have $12,000 in emergency savings and plan to save $1,500 a month.';
    expect(problem(saving, 'monthlySavingsCents', 1500, 'plan to save $1,500 a month')).toBeNull();
  });

  it('a total is still never one component', () => {
    const total = 'Our total household spending is $6,000 a month.';
    expect(problem(total, 'monthlyEssentialsCents', 6000)).toBe('total_not_component');
  });
});

describe('Defect B: unnamed savings are never investments', () => {
  it('"We have $20,000 saved" is asked about, not filed as investments', () => {
    expect(problem('We have $20,000 saved.', 'eligibleInvestmentsCents', 20000)).toBe(
      'unclear_bucket',
    );
    expect(problem('We have $20,000 saved.', 'emergencySavingsCents', 20000)).toBe(
      'unclear_bucket',
    );
  });

  it('investment and emergency words support their own balances', () => {
    expect(
      problem('We have $20,000 invested in an index fund.', 'eligibleInvestmentsCents', 20000),
    ).toBeNull();
    expect(
      problem('We have $20,000 set aside for emergencies.', 'emergencySavingsCents', 20000),
    ).toBeNull();
    expect(
      problem('We have $20,000 set aside for emergencies.', 'eligibleInvestmentsCents', 20000),
    ).toBe('wrong_bucket');
  });

  it('home-designated savings are neither emergency cash nor investments', () => {
    const home = 'We have $20,000 saved for the down payment.';
    expect(problem(home, 'emergencySavingsCents', 20000)).toBe('wrong_bucket');
    expect(problem(home, 'eligibleInvestmentsCents', 20000)).toBe('wrong_bucket');
  });

  it('the local parser notes nothing for unnamed savings', () => {
    const turn = localDiscovery(request('We have $20,000 saved.'));
    expect(turn.facts.filter((f) => f.field.endsWith('Cents'))).toEqual([]);
  });
});

/**
 * Codex review of PR #62. The person's named category outranks the advisor's earlier prose, the
 * same expense is never counted under a second category, and a quote covering several equal
 * amounts is matched to the clause that names each note's category. Route-level cases with
 * engine figures are the cat62-* conversations in src/test/eval/conversations.ts.
 */
describe('PR #62 review 1: the person’s named category wins', () => {
  const advisor =
    'Your necessities are already on record. How much would you like to set aside each month?';

  it('an electricity bill answering a savings question is neither necessities nor savings', () => {
    const said = 'Our electricity bill is $800 a month.';
    expect(problem(said, 'monthlyEssentialsCents', 800, said, advisor)).toBe('wrong_category');
    expect(problem(said, 'monthlySavingsCents', 800, said, advisor)).toBe('wrong_category');
    expect(problem(said, 'monthlyCommittedCents', 800, said, advisor)).toBeNull();
  });

  it('a category named only outside the question is never inherited', () => {
    expect(problem('$800 a month.', 'monthlyEssentialsCents', 800, '$800 a month', advisor)).toBe(
      'wrong_category',
    );
    // PR #65 evidence contract: only the app's own questions select a field. A free-text
    // question, like this older advisor turn, lends none: the bare amount stays unknown.
    expect(problem('$800 a month.', 'monthlySavingsCents', 800, '$800 a month', advisor)).toBe(
      'wrong_category',
    );
  });

  it('emergencies named outside the question do not make a lone balance emergency cash', () => {
    const asked = 'Your emergency fund is on record. How much do you have invested?';
    expect(problem('$20,000.', 'emergencySavingsCents', 20000, '$20,000', asked)).toBe(
      'unclear_bucket',
    );
    // PR #65 evidence contract: a free-text question selects no field; the app's own
    // investments question does (route tests in progressive-intake.test.ts).
    expect(problem('$20,000.', 'eligibleInvestmentsCents', 20000, '$20,000', asked)).toBe(
      'wrong_category',
    );
  });
});

describe('PR #62 review 2: one expense across turns is one note', () => {
  const rent = '$800 a month goes to our rent bill.';
  const recorded = (status: Fact['status']): IntakeRequest => ({
    ...request(''),
    state: {
      facts: [
        {
          id: 'fact_rent',
          field: 'monthlyEssentialsCents',
          value: 80000,
          evidence: '$800 a month goes to our rent bill',
          turnId: 'turn_rent',
          status,
          estimated: false,
          source: 'user_report',
        },
      ],
      goals: [],
    },
    history: [
      { role: 'user', text: rent },
      { role: 'model', text: 'Thanks. What else goes out each month?' },
    ],
  });
  const judge = (message: string, field: Field, status: Fact['status'] = 'confirmed') =>
    factProblem({ ...recorded(status), message }, field, 800, message);

  it('“that same rent bill” is never also other bills', () => {
    const same = '$800 a month is what we pay for that same rent bill.';
    expect(judge(same, 'monthlyCommittedCents').problem).toBe('already_recorded');
    expect(judge(same, 'monthlyCommittedCents', 'proposed').problem).toBe('already_recorded');
    const { expression } = judge(same, 'monthlyCommittedCents');
    expect(questionFor('monthlyCommittedCents', 'already_recorded', expression!)).toMatch(
      /already told me about that expense/,
    );
    expect(judge('$800 a month is that same bill.', 'monthlyCommittedCents').problem).toBe(
      'already_recorded',
    );
    // The same field again is that note's own correction path, as before.
    expect(judge(same, 'monthlyEssentialsCents').problem).not.toBe('already_recorded');
  });

  it('an equal amount for another expense stays independently recordable', () => {
    for (const other of [
      'Our electricity bill is $800 a month.',
      'We also pay a separate $800 a month for the office rent bill.',
    ])
      expect(judge(other, 'monthlyCommittedCents').problem, other).toBeNull();
  });

  it('a withdrawn note is not on record', () => {
    const same = '$800 a month is what we pay for that same rent bill.';
    expect(judge(same, 'monthlyCommittedCents', 'discarded').problem).toBeNull();
  });
});

describe('PR #62 review 3: a sentence-wide quote resolves to its own clause', () => {
  const said = 'Groceries are $800 a month, and our electricity bill is $800 a month.';

  it('each note keeps its own $800 when both quote the whole sentence', () => {
    expect(problem(said, 'monthlyEssentialsCents', 800, said)).toBeNull();
    expect(problem(said, 'monthlyCommittedCents', 800, said)).toBeNull();
    const input = request(said);
    const facts = [
      proposedFact(input, 'monthlyEssentialsCents', '$800', said),
      proposedFact(input, 'monthlyCommittedCents', '$800', said),
    ].filter((f) => f !== null);
    expect(oneFieldPerAmount(input, facts).map((f) => f.field)).toEqual([
      'monthlyEssentialsCents',
      'monthlyCommittedCents',
    ]);
  });

  it('two $800s that both name the category are asked about, never the first by default', () => {
    const both = 'Rent is $800 a month and groceries are $800 a month.';
    expect(problem(both, 'monthlyEssentialsCents', 800, both)).toBe('ambiguous');
  });
});

describe('Codex re-review of 6699e35: a named category never inherits the previous field', () => {
  const incomeNote: Fact = {
    id: 'f_income',
    field: 'monthlyIncomeCents',
    value: 850_000,
    evidence: 'take-home income is $8,500 a month',
    turnId: 'turn_0',
    status: 'confirmed',
    estimated: false,
    source: 'user_report',
  };
  const after = (message: string): IntakeRequest => ({
    message,
    turnId: 'turn_1',
    history: [
      { role: 'user', text: 'Our take-home income is $8,500 a month.' },
      { role: 'model', text: 'Thanks, I noted your take-home income.' },
    ],
    state: { facts: [incomeNote], goals: [] },
    consent: true,
    providerConsent: true,
  });

  it.each([
    'Actually, groceries are $800 a month.',
    'Actually, rent is $800 a month.',
    'Sorry, utilities are $800 a month.',
    'Actually, meals out are $800 a month.',
    'Actually, travel is $800 a month.',
    'Actually, we put $800 aside each month.',
  ])('%s', (message) => {
    expect(correctionTarget(after(message))).toBeNull();
  });

  it('an unnamed short correction still corrects the income just given', () => {
    expect(correctionTarget(after('Actually, $9,000 a month.'))).toMatchObject({
      kind: 'field',
      field: 'monthlyIncomeCents',
      previousCents: 850_000,
    });
  });
});
