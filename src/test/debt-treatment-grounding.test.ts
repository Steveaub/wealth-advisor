import { describe, expect, it } from 'vitest';
import { emptyState, type IntakeRequest } from '@/lib/intake/contracts';
import { proposedFact } from '@/lib/intake/discovery';

/**
 * Second private live test (2026-11-19, docs/CONVERSATION_EVAL.md): Gemini proposed "the debt
 * payment is already included in your other bills" from "the $500 payment is that loan", and the
 * app accepted it. "Included" takes the payment out of the hard-month budget, so an ungrounded
 * "included" can overstate emergency runway. Whether a payment is inside the other bills is now
 * read from the person's own sentence, for every proposer (the local parser and Gemini share
 * proposedFact). Fictional data only.
 */

const request = (message: string): IntakeRequest => ({
  message,
  turnId: 'turn_debt',
  history: [],
  state: emptyState(),
  consent: true,
  providerConsent: true,
});
const treatment = (message: string, raw: string, evidence: string) =>
  proposedFact(request(message), 'debtPaymentTreatment', raw, evidence)?.value ?? null;

const LIVE =
  'We spend about $1,000 a month eating out and on fun, and $700 on travel. We keep $12,000 in an emergency fund, and we still owe $18,000 on the car; the $500 payment is that loan.';

describe('a debt payment is "included in the other bills" only when the person says so', () => {
  it('live failure: "the $500 payment is that loan" says which loan, not where the payment is counted', () => {
    expect(treatment(LIVE, 'included', 'the $500 payment is that loan')).toBeNull();
    expect(treatment(LIVE, 'separate', 'the $500 payment is that loan')).toBeNull();
  });

  it('inclusion in the bills is accepted when stated, whoever proposed it', () => {
    const founder = 'That $350 is already included in the $500 of other bills I mentioned.';
    expect(treatment(founder, 'included', founder)).toBe('included');
    const guided =
      'We owe $18,000 on the car, and that payment is already in the $500. We can set aside $1,500 a month.';
    expect(treatment(guided, 'included', 'that payment is already in the $500')).toBe('included');
    expect(
      treatment(
        'Our other bills are $800, and that covers the $300 loan payment.',
        'included',
        'that covers the $300 loan payment',
      ),
    ).toBe('included');
  });

  it('a negated inclusion is never read as included', () => {
    const message = "The $500 car payment isn't included in our other bills.";
    expect(treatment(message, 'included', message)).toBeNull();
    expect(treatment(message, 'separate', message)).toBe('separate');
    const not = 'That $350 is not part of the $500 of other bills.';
    expect(treatment(not, 'included', not)).toBeNull();
    expect(treatment(not, 'separate', not)).toBe('separate');
  });

  it('a payment stated on top of the bills is separate, and only then', () => {
    const plus =
      'Rent and other necessities come to $4,000, plus $500 a month for the car payment.';
    expect(treatment(plus, 'separate', '$500 a month for the car payment')).toBe('separate');
    expect(treatment(plus, 'included', '$500 a month for the car payment')).toBeNull();
    const extra = 'We also pay $250 a month on a student loan, separate from our bills.';
    expect(treatment(extra, 'separate', extra)).toBe('separate');
  });

  it('"unknown" needs no grounding: it never reaches the engines and keeps the question open', () => {
    expect(treatment(LIVE, 'unknown', 'the $500 payment is that loan')).toBe('unknown');
  });
});
