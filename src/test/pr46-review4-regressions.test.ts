import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftActions } from '@/lib/advisor/intent-effects';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema, type IntakeState } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { converseIntake } from '@/lib/intake/gemini';
import { claimsAction } from '@/lib/intake/grounding';
import type { AppState } from '@/lib/state/contracts';
import type { AppAction } from '@/lib/state/reducer';
import { play, type ModelReply } from './eval/harness';
import { emergencyAccepted, emergencyConfirmed } from './eval/starts';

/**
 * The fourth independent Codex review of PR #46 (at a73e3d5), with its exact reproductions. Only
 * interfaces that exist at a73e3d5 are used, so this file also runs there, where each blocker
 * fails. The Plan-form paths are reproduced in the browser in tests/report-paths.spec.ts.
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

/** One turn through the real route pipeline, with a recorded Gemini reply. */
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

describe('P1: a qualifier followed by descriptive words still belongs to its amount', () => {
  const income = 'Actually my monthly income is $9000, before taxes and deductions.';
  const essentials =
    'Our essentials are $500, per week including groceries; we set aside $500 monthly.';
  /** A take-home figure on record, so the correction rule applies ("Actually my monthly income…"). */
  const takeHome = (): IntakeState => {
    const f = proposedFact(
      intake('We take home $8,500 a month'),
      'monthlyIncomeCents',
      '$8,500',
      'take home $8,500 a month',
    )!;
    return { facts: [{ ...f, status: 'confirmed' }], goals: [] };
  };

  it('“…$9000, before taxes and deductions.” is never take-home pay (local)', () => {
    const turn = local(income, emergencyConfirmed(), takeHome());
    expect(fieldsOf(turn).takeHomeIncome).toBeUndefined();
    expect(turn.reply).toMatch(/take home each month/);
  });

  for (const evidence of [
    '$9000',
    'monthly income is $9000',
    'my monthly income is $9000, before taxes and deductions',
  ])
    it(`…and with Gemini quoting “${evidence}”`, async () => {
      expect(
        proposedFact(intake(income, takeHome()), 'monthlyIncomeCents', '$9000', evidence),
      ).toBeNull();
      const turn = await gemini(
        income,
        emergencyConfirmed(),
        { facts: [F('monthlyIncomeCents', '$9000', evidence)] },
        takeHome(),
      );
      expect(fieldsOf(turn).takeHomeIncome).toBeUndefined();
      expect(turn.reply).toMatch(/take home each month/);
    });

  for (const evidence of [
    '$500',
    'essentials are $500',
    'Our essentials are $500, per week including groceries',
  ])
    it(`“$500, per week including groceries” is never $500 a month, quoted “${evidence}”`, async () => {
      expect(
        proposedFact(intake(essentials), 'monthlyEssentialsCents', '$500', evidence),
      ).toBeNull();
      const turn = await gemini(essentials, emergencyConfirmed(), {
        facts: [
          F('monthlyEssentialsCents', '$500', evidence),
          F('monthlySavingsCents', '$500', 'set aside $500 monthly'),
        ],
      });
      expect(fieldsOf(turn).essentialSpending).toBeUndefined();
      expect(fieldsOf(turn).savingsContribution).toBe(50_000);
      // A bare "$500" quote cannot tell the two $500s apart, so that is asked about instead.
      expect(turn.reply).toMatch(/won’t convert \$500|\$500 more than once/);
    });

  it('positive control: words after a monthly qualifier keep it monthly', () => {
    const message = 'Our essentials are $4,200, per month including groceries.';
    expect(
      proposedFact(intake(message), 'monthlyEssentialsCents', '$4,200', 'essentials are $4,200')
        ?.value,
    ).toBe(420_000);
  });

  it('positive control: a qualifier leading into the next amount still belongs to it', () => {
    const message = 'We take home $8,500 a month, before tax it’s $10,000.';
    expect(
      proposedFact(intake(message), 'monthlyIncomeCents', '$8,500', 'take home $8,500 a month')
        ?.value,
    ).toBe(850_000);
    expect(proposedFact(intake(message), 'monthlyIncomeCents', '$10,000', '$10,000')).toBeNull();
  });
});

describe('P1: every contribution report is checked against the balance it was prepared for', () => {
  const emergency = (app: AppState) => {
    const s = contextFromApp(app).safety;
    return s.status === 'ready' ? s.emergencySavingsCents : null;
  };
  const balance = (cents: number): AppAction => ({
    type: 'recordManual',
    entries: [{ field: 'emergencySavings', value: cents }],
  });
  const report = (operationId: string, expected?: number): AppAction =>
    ({
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId,
      ...(expected === undefined ? {} : { expectedBalanceCents: expected }),
    }) as AppAction;

  it('the app builds every contribution report in one place, which names the prepared balance', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? files(join(dir, e.name))
          : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
            ? [join(dir, e.name)]
            : [],
      );
    const root = join(process.cwd(), 'src');
    const builders = files(root)
      .filter((f) => !f.startsWith(join(root, 'test')))
      .filter((f) => /type: 'reportContribution',/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(process.cwd(), f).split(sep).join('/'));
    // The chat's report card and the Plan view's form both go through draftActions.
    expect(builders).toEqual(['src/lib/advisor/intent-effects.ts']);
  });

  it('a Plan-form report prepared at $12,000 is refused once $12,500 is confirmed', () => {
    const prepared = emergencyAccepted();
    const draft = {
      kind: 'report' as const,
      stepId: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_form',
      balanceCents: 1_200_000,
    };
    const now = play(prepared, balance(1_250_000));
    expect(typeof draftActions(draft, now)).toBe('string');
    // Queued before a render: built from the old state, the reducer still refuses it.
    const queued = draftActions(draft, prepared) as AppAction[];
    expect(emergency(play(now, ...queued))).toBe(1_250_000);
  });

  it('Plan form prepared at $12,000, $12,500 confirmed in Chat, then submitted: $12,500', () => {
    const after = play(emergencyAccepted(), balance(1_250_000), report('report_form', 1_200_000));
    expect(emergency(after)).toBe(1_250_000);
  });

  it('the same $500 recorded in Chat, then the stale Plan form submitted: $12,500', () => {
    const app = play(
      emergencyAccepted(),
      report('report_card', 1_200_000),
      report('report_form', 1_200_000),
    );
    expect(emergency(app)).toBe(1_250_000);
    expect(app.progress.map((p) => p.amountCents)).toEqual([50_000]);
  });

  it('a new contribution prepared after the update is still recorded: $13,000', () => {
    const app = play(emergencyAccepted(), balance(1_250_000), report('report_new', 1_250_000));
    expect(emergency(app)).toBe(1_300_000);
  });
});

describe('P2: a completion claim must match the recorded amount and destination', () => {
  const recorded500 = () =>
    play(emergencyAccepted(), {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_seed',
      expectedBalanceCents: 1_200_000,
    } as AppAction);
  const steps = {
    steps: [{ bucket: 'reserve' as const, accepted: true, contributions: [50_000] }],
  };

  for (const claim of [
    'Your emergency savings contribution is recorded for 900 dollars.',
    'Your emergency savings contribution is recorded for nine hundred dollars.',
    'Your contribution is recorded for $500 in investments.',
    'Your contribution of $500 is recorded to your investments.',
  ]) {
    it(`withheld: “${claim}”`, async () => {
      expect(claimsAction(claim, steps)).toBe(true);
      const turn = await gemini(
        'Did my money go in? I sent 900 dollars to investments.',
        recorded500(),
        {
          intent: 'answer_question',
          explanation: claim,
        },
      );
      expect(turn.reply).not.toContain('is recorded');
    });
  }

  for (const claim of [
    'Your emergency savings contribution is recorded for $500.',
    'Your contribution is recorded for 500 dollars in emergency savings.',
  ])
    it(`positive control, kept: “${claim}”`, async () => {
      expect(claimsAction(claim, steps)).toBe(false);
      const turn = await gemini('Did my $500 go in?', recorded500(), {
        intent: 'answer_question',
        explanation: claim,
      });
      expect(turn.reply).toContain(claim);
    });
});
