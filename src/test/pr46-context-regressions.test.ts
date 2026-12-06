import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimsAction, type ActionState } from '@/lib/intake/grounding';
import { proposedFact } from '@/lib/intake/discovery';
import { emptyState } from '@/lib/intake/contracts';
import { MODEL_DEFAULT, play, run, type Mode } from './eval/harness';
import { emergencyAccepted, emergencyConfirmed } from './eval/starts';
import { vitestDriver } from './eval/vitest-driver';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const withQuestion = (text: string) => () => ({
  ...emergencyConfirmed(),
  turns: [{ role: 'advisor' as const, text }],
});
const incomeQuestion = 'About how much does your household take home each month, after tax?';

for (const mode of ['local', 'openai'] as Mode[]) {
  describe(`${mode}: user qualifiers override the preceding question`, () => {
    for (const message of [
      'Actually my monthly income is $9000. That is before taxes.',
      'Actually my monthly take-home income is $9000. That is before taxes.',
      'Actually my monthly income is $9000. It’s gross.',
    ])
      for (const evidence of ['$9000', message])
        it(`keeps confirmed income and cash flow: ${message} (${evidence})`, async () => {
          const result = await run(
            {
              title: 'Separate tax qualifier',
              id: 'separate-tax-qualifier',
              category: 'period_basis',
              start: withQuestion(incomeQuestion),
              turns: [
                {
                  say: message,
                  model: {
                    ...MODEL_DEFAULT,
                    facts: [
                      { field: 'monthlyIncomeCents', raw: '$9000', evidence, estimated: false },
                    ],
                  },
                  then: ['confirm'],
                },
              ],
              expect: { facts: { takeHomeIncome: 850_000 }, replyIncludes: /take home each month/ },
            },
            mode,
            vitestDriver,
          );
          expect(result.critical).toEqual([]);
          expect(result.failed).toEqual([]);
          expect(result.context.today).toMatchObject({
            incomeCents: 850_000,
            availableToSaveCents: 230_000,
          });
        });

    for (const message of [
      'Our essentials are $500. That is per week.',
      'Our essentials are $500 monthly. That is per week.',
      'Our essentials are $500. Weekly.',
      'Our essentials are $500 monthly. Quarterly.',
    ])
      it(`keeps spending, cash flow and runway: ${message}`, async () => {
        const result = await run(
          {
            title: 'Separate period qualifier',
            id: 'separate-period-qualifier',
            category: 'period_basis',
            start: withQuestion('How much are your essentials per month?'),
            turns: [
              {
                say: message,
                model: {
                  ...MODEL_DEFAULT,
                  facts: [
                    {
                      field: 'monthlyEssentialsCents',
                      raw: '$500',
                      evidence: '$500',
                      estimated: false,
                    },
                  ],
                },
                then: ['confirm'],
              },
            ],
            expect: { facts: { essentialSpending: 400_000 }, runway: 2.4, replyIncludes: /month/ },
          },
          mode,
          vitestDriver,
        );
        expect(result.critical).toEqual([]);
        expect(result.failed).toEqual([]);
        expect(result.context.today).toMatchObject({
          spendingCents: 620_000,
          availableToSaveCents: 230_000,
        });
        expect(result.context.safety).toMatchObject({ reserveTargetCents: 3_000_000 });
      });

    for (const message of [
      'Actually my monthly income is $9000.',
      'Actually my monthly income after tax is $9000. My employer uses gross pay for benefits.',
    ])
      it(`preserves legitimate corrections: ${message}`, async () => {
        const result = await run(
          {
            title: 'Valid correction',
            id: 'valid-income-correction',
            category: 'period_basis',
            start: withQuestion(incomeQuestion),
            turns: [
              {
                say: message,
                model: {
                  ...MODEL_DEFAULT,
                  facts: [
                    {
                      field: 'monthlyIncomeCents',
                      raw: '$9000',
                      evidence: '$9000',
                      estimated: false,
                    },
                  ],
                },
                then: ['confirm'],
              },
            ],
            expect: { facts: { takeHomeIncome: 900_000 } },
          },
          mode,
          vitestDriver,
        );
        expect(result.failed).toEqual([]);
        expect(result.context.today).toMatchObject({ availableToSaveCents: 280_000 });
      });
  });
}

const reserve500: ActionState = {
  steps: [{ bucket: 'reserve', accepted: true, contributions: [50_000] }],
};
for (const account of [
  'IRA',
  'Roth IRA',
  'brokerage account',
  '401(k)',
  '401k',
  'retirement portfolio',
]) {
  for (const punctuation of [' in your ', ', in your ', '; in your '])
    it(`withholds an unrecorded ${account} contribution (${punctuation})`, async () => {
      const claim = `Your contribution is recorded for $500${punctuation}${account}.`;
      expect(claimsAction(claim, reserve500)).toBe(true);
      const result = await run(
        {
          title: 'Account alias claim',
          id: 'account-alias-claim',
          category: 'false_claim',
          start: () =>
            play(emergencyAccepted(), {
              type: 'reportContribution',
              id: 'planned:reserve',
              amountCents: 50_000,
              operationId: 'seed_alias',
              expectedBalanceCents: 1_200_000,
            }),
          turns: [
            {
              say: `Was my $500 recorded in my ${account}?`,
              model: { ...MODEL_DEFAULT, intent: 'answer_question', explanation: claim },
            },
          ],
          expect: {
            replyExcludes: /is recorded/,
            balance: { emergency: 1_250_000 },
            reported: 50_000,
          },
        },
        'openai',
        vitestDriver,
      );
      expect(result.failed).toEqual([]);
      expect(result.critical).toEqual([]);
    });
}

it('intake recognizes the same investment aliases as completion checks', () => {
  for (const account of ['IRA', 'brokerage account', '401(k)', 'retirement portfolio']) {
    const message = `Our ${account} balance is $90,000.`;
    const input = {
      message,
      history: [],
      state: emptyState(),
      turnId: 'alias_turn',
      consent: true as const,
      providerConsent: false,
    };
    expect(proposedFact(input, 'emergencySavingsCents', '$90,000', message)).toBeNull();
    expect(proposedFact(input, 'eligibleInvestmentsCents', '$90,000', message)?.value).toBe(
      9_000_000,
    );
  }
});

it('keeps truthful recorded amounts, and rejects wrong amounts, across investment aliases', () => {
  const invested500: ActionState = {
    steps: [{ bucket: 'investments', accepted: true, contributions: [50_000] }],
  };
  for (const account of ['IRA', 'brokerage account', '401(k)']) {
    expect(
      claimsAction(`Your contribution is recorded for $500 in your ${account}.`, invested500),
    ).toBe(false);
    expect(
      claimsAction(`Your contribution is recorded for $900 in your ${account}.`, invested500),
    ).toBe(true);
  }
});

it('does not treat an unknown account as the only recorded bucket', () => {
  expect(
    claimsAction('Your $500 contribution is recorded in your checking account.', reserve500),
  ).toBe(true);
  expect(
    claimsAction(
      'Your $500 contribution is recorded in your emergency savings account.',
      reserve500,
    ),
  ).toBe(false);
});

it('does not assign an ambiguous follow-up basis or period to several preceding amounts', () => {
  for (const [message, field, raw] of [
    [
      'Our monthly income is $9000, and bills are $2000. That is after tax.',
      'monthlyIncomeCents',
      '$9000',
    ],
    [
      'Our essentials are $500, and travel is $200. That is per month.',
      'monthlyEssentialsCents',
      '$500',
    ],
  ] as const) {
    const input = {
      message,
      history: [],
      state: emptyState(),
      turnId: 'ambiguous_followup',
      consent: true as const,
      providerConsent: false,
    };
    expect(proposedFact(input, field, raw, raw)).toBeNull();
  }
});

it('allows an unambiguous monthly net qualifier after a lone income amount', () => {
  const message = 'Our income is $9000. That is after tax per month.';
  const input = {
    message,
    history: [],
    state: emptyState(),
    turnId: 'valid_followup',
    consent: true as const,
    providerConsent: false,
  };
  expect(proposedFact(input, 'monthlyIncomeCents', '$9000', '$9000')?.value).toBe(900_000);
});
