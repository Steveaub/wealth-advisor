import { describe, expect, it } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { balanceOf, draftActions } from '@/lib/advisor/intent-effects';
import { localRequests, unresolvedReportQuestion } from '@/lib/advisor/requests';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema } from '@/lib/intake/contracts';
import type { AppState } from '@/lib/state/contracts';
import { play } from './eval/harness';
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

describe('P2, third review: one amount naming two accounts is never recorded', () => {
  /** One turn through the real advisor path (Gemini mode, the model's request ignored). */
  const turn = (app: AppState, message: string) =>
    advisorTurn(
      {
        mode: 'gemini',
        notice: 'Gemini.',
        reply: 'Thanks for letting me know.',
        facts: [],
        goals: [],
        requests: [{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$500' }],
      },
      requestSchema.parse(
        JSON.parse(
          advisorRequestBody(
            {
              message,
              turnId: 'turn_split',
              history: [],
              state: emptyState(),
              consent: true,
              providerConsent: true,
            },
            app,
          ),
        ),
      ),
    );
  /** Confirms every report card the turn offers, through the reducer; returns emergency cents. */
  const confirmAll = (app: AppState, intents: ReturnType<typeof turn>['intents']) => {
    let next = app;
    for (const [i, intent] of intents.entries())
      if (intent.type === 'draft_report') {
        const actions = draftActions(
          {
            kind: 'report',
            stepId: intent.stepId,
            amountCents: intent.amountCents,
            operationId: `report_split_${i}`,
            balanceCents: balanceOf(next, intent.stepId),
          },
          next,
        );
        if (typeof actions !== 'string') next = play(next, ...actions);
      }
    const s = contextFromApp(next).safety;
    return s.status === 'ready' ? s.emergencySavingsCents : null;
  };

  for (const message of [
    'I moved $500 into emergency savings and my IRA, split equally.',
    'I moved $500 into emergency savings and into my IRA.',
    'I moved $500 into emergency savings or into my IRA.',
    'I moved $500 into my IRA and emergency savings, split equally.',
    'I moved $500 into my IRA or into emergency savings.',
    'I put $500 into our brokerage account and our emergency fund.',
  ])
    it(`no card, a question, and $12,000 unchanged: “${message}”`, () => {
      const app = emergencyAccepted();
      const t = turn(app, message);
      expect(t.intents).toEqual([]);
      expect(t.reply).toMatch(/couldn’t tell which account the \$500 you mentioned went into/);
      expect(confirmAll(app, t.intents)).toBe(1_200_000);
    });

  for (const [label, app, message, emergency] of [
    ['single destination', emergencyAccepted, 'I moved $500 into emergency savings.', 1_250_000],
    [
      'contribution plus resulting balance',
      emergencyAccepted,
      'I moved $500 into emergency savings. Our emergency savings are now $12,500.',
      1_250_000,
    ],
  ] as const)
    it(`positive control (${label}): one card, and confirming it records $500`, () => {
      const t = turn(app(), message);
      expect(t.intents).toEqual([
        expect.objectContaining({
          type: 'draft_report',
          stepId: 'planned:reserve',
          amountCents: 50_000,
        }),
      ]);
      expect(t.reply).not.toMatch(/couldn’t tell/);
      expect(confirmAll(app(), t.intents)).toBe(emergency);
    });

  it('positive control: “I contributed $500 to my IRA.” still offers the investment card', () => {
    const t = turn(retirementAccepted(), 'I contributed $500 to my IRA.');
    expect(t.intents).toEqual([
      expect.objectContaining({ type: 'draft_report', amountCents: 50_000 }),
    ]);
  });
});
