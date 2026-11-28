import { describe, expect, it } from 'vitest';
import { emptyState, type Field, type IntakeRequest } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { factProblem, oneFieldPerAmount } from '@/lib/intake/money-meaning';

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
