import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema, type IntakeState } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { converseIntake } from '@/lib/intake/gemini';
import { claimsAction, type ActionState } from '@/lib/intake/grounding';
import type { AppState } from '@/lib/state/contracts';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { testDeps } from '@/lib/state/test-helpers';
import { play, type ModelReply } from './eval/harness';
import { emergencyAccepted, emergencyConfirmed } from './eval/starts';

/**
 * The fifth independent Codex review of PR #46 (at cf92a65), with its reproductions and the
 * invariants behind them. Only interfaces that exist at cf92a65 are used, so this file also runs
 * there, where each finding fails.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const intake = (message: string, state: IntakeState = emptyState()) => ({
  message,
  turnId: 'turn_t',
  history: [],
  state,
  consent: true as const,
  providerConsent: true,
});

async function gemini(
  message: string,
  app: AppState,
  reply: Partial<ModelReply>,
  state: IntakeState = emptyState(),
) {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
  vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
  const text = JSON.stringify({
    intent: 'intake',
    intentEvidence: '',
    explanation: '',
    questionField: null,
    acknowledgement: '',
    question: 'What else should I know?',
    facts: [],
    goals: [],
    ...reply,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
        }),
      ),
    ),
  );
  const request = requestSchema.parse(JSON.parse(advisorRequestBody(intake(message, state), app)));
  return advisorTurn(await converseIntake(request), request);
}
function local(message: string, app: AppState, state: IntakeState = emptyState()) {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const request = requestSchema.parse(
    JSON.parse(advisorRequestBody({ ...intake(message, state), providerConsent: false }, app)),
  );
  return advisorTurn(localDiscovery(request), request);
}
const F = (field: string, raw: string, evidence: string) => ({
  field,
  raw,
  evidence,
  estimated: false,
});
const fieldsOf = (turn: { facts: { field: string; value: number | string }[] }) =>
  Object.fromEntries(turn.facts.map((f) => [f.field, f.value]));

/** A confirmed $8,500 take-home on record, so "Actually my monthly income…" is a correction. */
const takeHome = (): IntakeState => {
  const f = proposedFact(
    intake('We take home $8,500 a month'),
    'monthlyIncomeCents',
    '$8,500',
    'take home $8,500 a month',
  )!;
  return { facts: [{ ...f, status: 'confirmed' }], goals: [] };
};
const income = (message: string, evidence: string, raw = '$9000') =>
  proposedFact(intake(message, takeHome()), 'monthlyIncomeCents', raw, evidence);

describe('P1: a tax or period qualifier is never discarded because it names another amount', () => {
  const reproduction = 'Actually my monthly income is $9000, before taxes of $2000.';

  it('the reproduction is never take-home pay (local)', () => {
    const turn = local(reproduction, emergencyConfirmed(), takeHome());
    expect(fieldsOf(turn).takeHomeIncome).toBeUndefined();
    expect(turn.reply).toMatch(/before or after tax|take home each month/);
  });

  for (const evidence of [
    '$9000',
    'monthly income is $9000',
    'my monthly income is $9000, before taxes of $2000',
  ])
    it(`…nor with Gemini quoting “${evidence}”`, async () => {
      expect(income(reproduction, evidence)).toBeNull();
      const turn = await gemini(
        reproduction,
        emergencyConfirmed(),
        { facts: [F('monthlyIncomeCents', '$9000', evidence)] },
        takeHome(),
      );
      expect(fieldsOf(turn).takeHomeIncome).toBeUndefined();
      expect(turn.reply).toMatch(/before or after tax|take home each month/);
    });

  // Two amounts, punctuation, gross/net contrasts and mixed periods: none is take-home pay.
  for (const message of [
    'Actually my monthly income is $9000 — before taxes of $2000.',
    'Actually my monthly income is $9000; before taxes of $2,000.',
    'Actually my monthly income is $9000, pre-tax, and $2000 goes to taxes.',
    'Actually my monthly income is $9000, which is $7000 after tax.',
    'Actually my monthly income is $9000, about $500 a week goes to taxes.',
    'Actually my monthly income is $9000. That is before taxes of $2000.',
    'Actually my monthly income is $9000, gross of $2000 in deductions.',
  ])
    it(`not take-home: “${message}”`, () => {
      expect(income(message, '$9000')).toBeNull();
      expect(income(message, 'monthly income is $9000')).toBeNull();
    });

  it('period words between two amounts may describe either, so neither is assumed monthly', () => {
    const message = 'Our essentials are $500, per week we also spend $100 on gas.';
    for (const evidence of ['$500', 'essentials are $500'])
      expect(proposedFact(intake(message), 'monthlyEssentialsCents', '$500', evidence)).toBeNull();
  });

  it('positive control: a plain correction still replaces take-home pay', () => {
    expect(income('Actually my monthly income is $9000.', '$9000')?.value).toBe(900_000);
  });

  it('positive control: an amount with its own basis keeps it', () => {
    expect(
      income(
        'Actually my take-home is $9,000 a month, before tax it’s $11,000.',
        'take-home is $9,000 a month',
        '$9,000',
      )?.value,
    ).toBe(900_000);
    const message = 'We take home $8,500 a month, before tax it’s $10,000.';
    expect(
      proposedFact(intake(message), 'monthlyIncomeCents', '$8,500', 'take home $8,500 a month')
        ?.value,
    ).toBe(850_000);
  });

  it('positive control: an amount with its own period keeps it beside a weekly one', () => {
    const message = 'Our essentials are $4,000 a month, and we spend $100 a week on gas.';
    expect(
      proposedFact(intake(message), 'monthlyEssentialsCents', '$4,000', 'essentials are $4,000')
        ?.value,
    ).toBe(400_000);
  });
});

describe('P2: a completion claim’s amount and destination must match one recorded contribution', () => {
  const recorded500 = () =>
    play(emergencyAccepted(), {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_seed',
      expectedBalanceCents: 1_200_000,
    } as AppAction);
  const reserve500: ActionState = {
    steps: [{ bucket: 'reserve', accepted: true, contributions: [50_000] }],
  };

  for (const claim of [
    'Your contribution is recorded for $500, in investments.',
    'Your contribution is recorded for $500; it went to your investments.',
    'Your contribution of $500 is recorded, to your investment account.',
    'Your $500 contribution is recorded — in investments.',
  ])
    it(`withheld: “${claim}”`, async () => {
      expect(claimsAction(claim, reserve500)).toBe(true);
      const turn = await gemini('Was my $500 recorded in investments?', recorded500(), {
        intent: 'answer_question',
        explanation: claim,
      });
      expect(turn.reply).not.toContain('is recorded');
    });

  it('withheld: a claim naming two steps when only one holds the amount', () => {
    const both: ActionState = {
      steps: [
        { bucket: 'reserve', accepted: true, contributions: [50_000] },
        { bucket: 'investments', accepted: true, contributions: [30_000] },
      ],
    };
    expect(
      claimsAction('Your emergency and investment contributions are recorded for $500.', both),
    ).toBe(true);
    expect(claimsAction('Your contribution is recorded for $500, in investments.', both)).toBe(
      true,
    );
    // Positive control: each claim matched to its own recorded contribution is kept.
    expect(
      claimsAction(
        'Your emergency contribution is recorded for $500, and your investments contribution is recorded for $300.',
        both,
      ),
    ).toBe(false);
  });

  for (const claim of [
    'Your contribution is recorded for $500, in emergency savings.',
    'Your contribution is recorded for $500.',
    'Your $500 contribution is recorded, so your emergency savings now include it.',
  ])
    it(`positive control, kept: “${claim}”`, async () => {
      expect(claimsAction(claim, reserve500)).toBe(false);
      const turn = await gemini('Was my $500 recorded?', recorded500(), {
        intent: 'answer_question',
        explanation: claim,
      });
      expect(turn.reply).toContain(claim);
    });
});

describe('P3: a contribution report must name the balance it was prepared for', () => {
  const reducer = createAppReducer(testDeps());
  const emergency = (app: AppState) => {
    const s = contextFromApp(app).safety;
    return s.status === 'ready' ? s.emergencySavingsCents : null;
  };
  const apply = (app: AppState, action: unknown) =>
    reducer({ app, notices: [], hydrated: true }, action as AppAction);
  const base = { type: 'reportContribution', id: 'planned:reserve', amountCents: 50_000 };

  for (const [label, extra] of [
    ['missing', {}],
    ['undefined', { expectedBalanceCents: undefined }],
    ['a string', { expectedBalanceCents: '1200000' }],
    ['not a whole number of cents', { expectedBalanceCents: 1_200_000.5 }],
    ['NaN', { expectedBalanceCents: Number.NaN }],
    ['null while a balance exists', { expectedBalanceCents: null }],
    ['stale', { expectedBalanceCents: 1_150_000 }],
  ] as const)
    it(`an expected balance that is ${label} changes nothing`, () => {
      const app = emergencyAccepted();
      const after = apply(app, { ...base, operationId: `op_${label}`, ...extra });
      expect(after.app).toEqual(app);
      expect(emergency(after.app)).toBe(1_200_000);
      expect(after.notices).toHaveLength(1);
    });

  it('the current balance is recorded exactly once', () => {
    const app = emergencyAccepted();
    const after = apply(app, { ...base, operationId: 'op_ok', expectedBalanceCents: 1_200_000 });
    expect(emergency(after.app)).toBe(1_250_000);
    expect(after.app.progress.map((p) => p.amountCents)).toEqual([50_000]);
  });
});
