import { describe, expect, it } from 'vitest';
import { emptyState, type IntakeRequest, type IntakeState } from '@/lib/intake/contracts';
import { proposedFact } from '@/lib/intake/discovery';

/**
 * Whether a debt payment is already inside the other bills changes the hard-month budget:
 * "included" leaves the payment out of it. It is taken only from a plain statement that links
 * that payment to those bills, for every proposer (the local parser and Gemini share
 * proposedFact). Anything else is asked about. Live test 2026-11-19 and the Codex review of
 * PR #61 (6dd4cb0). Route-level cases are in src/test/eval/conversations.ts (codex61-*).
 * Fictional data only.
 */

const request = (message: string, state: IntakeState = emptyState()): IntakeRequest => ({
  message,
  turnId: 'turn_debt',
  history: [],
  state,
  consent: true,
  providerConsent: true,
});
const treatment = (message: string, raw: string, evidence = message, state?: IntakeState) =>
  proposedFact(request(message, state), 'debtPaymentTreatment', raw, evidence)?.value ?? null;

const LOAN = 'We’re paying $300 a month on a student loan. ';

describe('the live failure', () => {
  it('"the $500 payment is that loan" names the loan, not where the payment is counted', () => {
    const live =
      'We spend about $1,000 a month eating out and on fun, and $700 on travel. We keep $12,000 in an emergency fund, and we still owe $18,000 on the car; the $500 payment is that loan.';
    expect(treatment(live, 'included', 'the $500 payment is that loan')).toBeNull();
    expect(treatment(live, 'separate', 'the $500 payment is that loan')).toBeNull();
  });
});

describe('Codex P2 1: inclusion of another expense says nothing about the payment', () => {
  it.each([
    'Our $150 internet bill is included in the $500 of other bills.',
    'Utilities are already included in our bills.',
    'Our other bills include insurance and the phone.',
    'The $500 of other bills covers utilities.',
    'Our internet payment is included in our other bills.',
    'We pay $150 a month for internet, which is already part of the $500 in bills.',
    'We pay $150 a month for internet. That $150 is included in our other bills.',
  ])('%s', (said) => {
    expect(treatment(LOAN + said, 'included', said)).toBeNull();
    expect(treatment(LOAN + said, 'separate', said)).toBeNull();
  });
});

describe('Codex P2 2: a negated inclusion is separate, never included', () => {
  it.each([
    'Our other bills do not include the student loan payment.',
    'Our other bills don’t include that payment.',
    'The student loan payment doesn’t count as part of our bills.',
    'That payment isn’t included in our other bills.',
    'The loan payment is not part of the $500 of other bills.',
    'That payment is separate from our other bills.',
  ])('%s', (said) => {
    expect(treatment(LOAN + said, 'included', said)).toBeNull();
    expect(treatment(LOAN + said, 'separate', said)).toBe('separate');
  });
});

describe('Codex P2 3: questions, uncertainty and contradictions establish nothing', () => {
  it.each([
    'Is that payment already included in the $500 of other bills?',
    'Does our $500 of other bills include the loan payment?',
    'I think it might be included in our other bills, but I’m not sure.',
    'The loan payment is probably part of our bills.',
    'I don’t know whether that payment is included in our other bills.',
    'That payment is included in our other bills. Actually no, it’s separate from them.',
    // Codex recheck of fe01ee8: two opposite predicates sharing one named payment subject.
    'The $300 car payment is included in our other bills and is also on top of those bills.',
    'The car payment is part of our bills but is separate from them.',
    'That payment isn’t part of our other bills and is included in the $500.',
    'The loan payment is on top of our bills, and is already included in them.',
  ])('%s', (said) => {
    expect(treatment(LOAN + said, 'included', said)).toBeNull();
    expect(treatment(LOAN + said, 'separate', said)).toBeNull();
  });
});

describe('plain statements about the payment and the bills are accepted', () => {
  it('included, in the forms people use', () => {
    const founder =
      "The credit card interest rate is 24%, and we're paying $350 a month toward it. That $350 is already included in the $500 of other bills I mentioned.";
    expect(
      treatment(founder, 'included', 'That $350 is already included in the $500 of other bills'),
    ).toBe('included');
    const guided =
      'We owe $18,000 on the car, and that payment is already in the $500. We can set aside $1,500 a month.';
    expect(treatment(guided, 'included', 'that payment is already in the $500')).toBe('included');
    const which =
      'The card is at 24% and we pay $350 a month, which is already part of the $600 in bills.';
    expect(treatment(which, 'included', 'which is already part of the $600 in bills')).toBe(
      'included',
    );
    const whichNot = 'The card is at 24% and we pay $350 a month, which isn’t part of our bills.';
    expect(treatment(whichNot, 'included', whichNot)).toBeNull();
    expect(treatment(whichNot, 'separate', whichNot)).toBe('separate');
    for (const said of [
      'That payment is already included in the $500 of other bills.',
      'Our other bills already include the student loan payment.',
      'The $500 of other bills covers that payment.',
      'The $300 is part of our other bills.',
    ])
      expect(treatment(LOAN + said, 'included', said), said).toBe('included');
  });

  it('one payment, two different expenses: each relationship stays with its own subject', () => {
    const both =
      'That payment is already included in the $500 of other bills, and utilities are on top of those bills.';
    expect(treatment(LOAN + both, 'included', both)).toBe('included');
    const same = 'That payment is included in our other bills and is counted in the $500 total.';
    expect(treatment(LOAN + same, 'included', same)).toBe('included');
    const apart = 'That payment is separate from our bills, and internet is included in them.';
    expect(treatment(LOAN + apart, 'separate', apart)).toBe('separate');
  });

  it('a payment amount from an earlier note counts as the payment', () => {
    const state: IntakeState = {
      facts: [
        {
          id: 'f_pay',
          field: 'monthlyDebtPaymentCents',
          value: 30_000,
          evidence: 'paying $300 a month on a student loan',
          turnId: 'turn_0',
          status: 'proposed',
          estimated: false,
          source: 'user_report',
        },
      ],
      goals: [],
    };
    const said = 'That $300 is included in our other bills.';
    expect(treatment(said, 'included', said, state)).toBe('included');
    // A different amount is another expense.
    const other = 'That $150 is included in our other bills.';
    expect(treatment(other, 'included', other, state)).toBeNull();
  });

  it('"plus $500" says the payment is on top of necessities, not where it sits in the bills', () => {
    const plus =
      'Rent and other necessities come to $4,000, plus $500 a month for the car payment.';
    expect(treatment(plus, 'separate', '$500 a month for the car payment')).toBeNull();
    expect(treatment(plus, 'included', '$500 a month for the car payment')).toBeNull();
  });

  it('"unknown" needs no grounding: it never reaches the engines and keeps the question open', () => {
    expect(treatment(LOAN + 'Not sure.', 'unknown', 'Not sure.')).toBe('unknown');
  });
});
