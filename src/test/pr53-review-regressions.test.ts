import { describe, expect, it } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { localRequests, unresolvedReportQuestion } from '@/lib/advisor/requests';
import type { AppState } from '@/lib/state/contracts';
import { emergencyAccepted, retirementAccepted } from './eval/starts';

/**
 * Independent review of PR #53 at 628718e. Since Gemini's requests are no longer used, the
 * app's own parser drafts every report card, so its reading of amount and destination must be
 * right. End-to-end outcomes (the confirmed amount and the resulting balance) are asserted by
 * the evaluation conversations contribution-two-destinations-two-sentences and
 * contribution-ira, in both modes.
 */
const reports = (app: AppState, message: string) =>
  localRequests(message, contextFromApp(app)).filter((r) => r.type === 'draft_report');

describe('P2: a reported amount takes its destination from its own sentence only', () => {
  it('Codex reproduction: the brokerage $500 never becomes emergency savings; the $900 does', () => {
    expect(
      reports(
        emergencyAccepted(),
        'Into our brokerage account, I moved $500 yesterday. I added $900 into emergency savings.',
      ),
    ).toEqual([{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$900' }]);
  });

  it('the same in the other order', () => {
    expect(
      reports(
        emergencyAccepted(),
        'I added $900 into emergency savings. Into our brokerage account, I moved $500 yesterday.',
      ),
    ).toEqual([{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$900' }]);
  });

  for (const message of [
    // Two amounts, no destinations: which went where is unknown.
    'I moved $500 yesterday. I added $900 today.',
    // One named, one not: the unnamed amount might be emergency savings too.
    'I moved $500 yesterday. I added $900 into emergency savings.',
    // Both name the same step: two reports at once are ambiguous.
    'I moved $500 into emergency savings. I added $900 into emergency savings.',
    // A destination in the next sentence is not this amount's destination.
    'I moved $500 yesterday. Emergency savings matter to us.',
    // Taken from the bucket, not put in.
    'I moved $500 from emergency savings into our brokerage account.',
  ])
    it(`no card when the destination cannot be bound safely: “${message}”`, () => {
      expect(reports(emergencyAccepted(), message)).toEqual([]);
    });

  it('positive control: a contribution plus the resulting balance still offers the card', () => {
    expect(
      reports(
        emergencyAccepted(),
        'I moved $500 into emergency savings. Our emergency savings are now $12,500.',
      ),
    ).toEqual([{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$500' }]);
  });

  it('positive control: one unnamed report with one accepted step still offers the card', () => {
    expect(reports(emergencyAccepted(), 'I moved $500 this month.')).toEqual([
      { type: 'draft_report', stepId: 'planned:reserve', evidence: '$500' },
    ]);
  });
});

describe('P3: retirement account names reach the investment step', () => {
  for (const message of [
    'I contributed $500 to my IRA.',
    'I put $500 into my 401(k).',
    'I added $500 to our brokerage account.',
  ])
    it(`“${message}” offers the investment report card`, () => {
      const [card, ...rest] = reports(retirementAccepted(), message);
      expect(rest).toEqual([]);
      expect(card).toMatchObject({ type: 'draft_report', evidence: '$500' });
      expect(card.stepId).toMatch(/invest/);
    });

  it('an IRA contribution is never filed under emergency savings', () => {
    expect(reports(emergencyAccepted(), 'I contributed $500 to my IRA.')).toEqual([]);
  });
});

describe('P2, second review: a destination belongs to its amount’s own clause, not its sentence', () => {
  const ask = (app: AppState, message: string) =>
    unresolvedReportQuestion(message, contextFromApp(app));

  it('Codex reproduction: “…I moved $500; there is $12,000 in emergency savings.” offers nothing', () => {
    const message =
      'Into our brokerage account, I moved $500; there is $12,000 in emergency savings.';
    expect(reports(emergencyAccepted(), message)).toEqual([]);
    // The $500 is bound to the brokerage account, so there is nothing to ask either.
    expect(ask(emergencyAccepted(), message)).toBeNull();
  });

  for (const message of [
    'I moved $500 and there is $12,000 in emergency savings.',
    'I moved $500, there is $12,000 in emergency savings.',
    'I moved $500 yesterday: emergency savings are $12,000.',
    'Into our brokerage account, I moved $500 into emergency savings.',
  ])
    it(`unbound or conflicting destination: no card, and the person is asked: “${message}”`, () => {
      expect(reports(emergencyAccepted(), message)).toEqual([]);
      expect(ask(emergencyAccepted(), message)).toMatch(
        /couldn’t tell which account the \$500 you mentioned went into/,
      );
    });

  it('two clauses, two destinations: only the emergency amount gets its card', () => {
    expect(
      reports(
        emergencyAccepted(),
        'I moved $500 to our brokerage account; I added $900 into emergency savings.',
      ),
    ).toEqual([{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$900' }]);
  });

  it('positive control: “…$500 into emergency savings and $300 into investments” reports the $500', () => {
    expect(
      reports(
        emergencyAccepted(),
        'I moved $500 into emergency savings and $300 into our investments.',
      ),
    ).toEqual([{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$500' }]);
  });

  it('no question when the card is offered, or when nothing was reported', () => {
    expect(ask(emergencyAccepted(), 'I moved $500 into emergency savings.')).toBeNull();
    expect(ask(emergencyAccepted(), 'Our emergency savings are $12,000.')).toBeNull();
    expect(ask(emergencyAccepted(), 'What if we saved $500 a month?')).toBeNull();
  });
});
