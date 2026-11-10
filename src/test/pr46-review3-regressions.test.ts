import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { draftActions, intentEffects, type Draft } from '@/lib/advisor/intent-effects';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema, type IntakeState } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { converseIntake } from '@/lib/intake/gemini';
import type { AppState } from '@/lib/state/contracts';
import { activeComparison } from '@/lib/state/compare';
import { derive } from '@/lib/state/derive';
import type { AppAction } from '@/lib/state/reducer';
import { play } from './eval/harness';
import { emergencyAccepted } from './eval/starts';

/**
 * The third independent Codex review of PR #46 (at 9a8e2b9), with its exact reproductions. Only
 * interfaces that exist at 9a8e2b9 are used, so this file also runs there, where each blocker
 * fails. See docs/CONVERSATION_EVAL.md.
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

describe('P1: qualifiers separated by punctuation still belong to their amount', () => {
  const confirmedTakeHome = (): IntakeState => {
    const f = proposedFact(
      intake('We take home $8,500 a month'),
      'monthlyIncomeCents',
      '$8,500',
      'take home $8,500 a month',
    )!;
    return { facts: [{ ...f, status: 'confirmed' }], goals: [] };
  };

  it('“Actually my monthly income is $9000, before taxes.” is never take-home pay', () => {
    const message = 'Actually my monthly income is $9000, before taxes.';
    const r = localDiscovery(intake(message, confirmedTakeHome()));
    expect(r.facts.filter((f) => f.field === 'monthlyIncomeCents')).toEqual([]);
    expect(
      proposedFact(intake(message, confirmedTakeHome()), 'monthlyIncomeCents', '$9000', '$9000'),
    ).toBeNull();
  });

  it('“Our essentials are $500, per week; we set aside $500 monthly.”: weekly essentials are refused', () => {
    const message = 'Our essentials are $500, per week; we set aside $500 monthly.';
    for (const evidence of ['$500', 'essentials are $500'])
      expect(proposedFact(intake(message), 'monthlyEssentialsCents', '$500', evidence)).toBeNull();
  });

  it('a qualifier that leads into its own words belongs to the next amount', () => {
    const message = 'We take home $8,500 a month, before tax it’s $10,000.';
    expect(
      proposedFact(intake(message), 'monthlyIncomeCents', '$8,500', 'take home $8,500 a month')
        ?.value,
    ).toBe(850_000);
    expect(proposedFact(intake(message), 'monthlyIncomeCents', '$10,000', '$10,000')).toBeNull();
  });

  it('the monthly amount in the same message is still read', () => {
    const message = 'Our essentials are $500, per week; we set aside $500 monthly.';
    expect(
      proposedFact(intake(message), 'monthlySavingsCents', '$500', 'set aside $500 monthly')?.value,
    ).toBe(50_000);
  });
});

describe('P1: queued confirmations never count a contribution twice', () => {
  const message = 'I moved $500 into emergency savings. Our emergency savings are now $12,500.';

  /** The turn as the chat applies it: the balance proposed, and the report card shown. */
  function afterTurn(): { app: AppState; draft: Exclude<Draft, { kind: 'replace' }> } {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app0 = emergencyAccepted();
    const request = requestSchema.parse(
      JSON.parse(advisorRequestBody({ ...intake(message), providerConsent: false }, app0)),
    );
    const turn = advisorTurn(localDiscovery(request), request);
    const app = play(app0, {
      type: 'proposeFacts',
      facts: turn.facts.map((f) => ({
        field: f.field,
        value: f.value,
        estimated: f.estimated,
        id: `fact_${f.field}`,
        evidence: f.evidence,
        source: { kind: 'conversation' as const, ref: 'turn_t' },
        proposedBy: 'ai' as const,
      })),
    } as AppAction);
    const d = derive(app);
    let draft: Draft | null = null;
    for (const e of intentEffects(turn.intents, {
      app,
      comparison: activeComparison(app, d),
      findings: d.findings,
      newOperationId: () => 'report_card',
    }))
      if (e.kind === 'draft') draft = e.draft;
    expect(draft?.kind).toBe('report');
    return { app, draft: draft as Exclude<Draft, { kind: 'replace' }> };
  }
  const emergency = (app: AppState) => {
    const s = contextFromApp(app).safety;
    return s.status === 'ready' ? s.emergencySavingsCents : null;
  };
  const confirm = (app: AppState): AppAction => ({
    type: 'confirmFacts',
    ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
  });

  it('starts at $12,000 with $12,500 proposed', () => {
    const { app } = afterTurn();
    expect(emergency(app)).toBe(1_200_000);
  });

  it('both clicks queued before a render, balance first: $12,500, never $13,000', () => {
    const { app, draft } = afterTurn();
    // Both handlers read the same rendered state; the reducer applies them in order.
    const report = draftActions(draft, app);
    expect(typeof report).not.toBe('string');
    expect(emergency(play(app, confirm(app), ...(report as AppAction[])))).toBe(1_250_000);
  });

  it('both clicks queued before a render, report first: $12,500', () => {
    const { app, draft } = afterTurn();
    const report = draftActions(draft, app) as AppAction[];
    expect(emergency(play(app, ...report, confirm(app)))).toBe(1_250_000);
  });

  it('rapid repeated report clicks, queued around the balance: $12,500', () => {
    const { app, draft } = afterTurn();
    const report = draftActions(draft, app) as AppAction[];
    expect(emergency(play(app, ...report, confirm(app), ...report, ...report))).toBe(1_250_000);
    expect(emergency(play(app, confirm(app), ...report, ...report))).toBe(1_250_000);
  });
});

describe('the report mutation itself refuses a stale balance', () => {
  it('a report expecting $12,000 adds nothing once the balance is $12,500', () => {
    const app = play(emergencyAccepted(), {
      type: 'recordManual',
      entries: [{ field: 'emergencySavings', value: 1_250_000 }],
    });
    const after = play(app, {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_stale',
      expectedBalanceCents: 1_200_000,
    } as AppAction);
    expect(after.progress).toEqual([]);
    const s = contextFromApp(after).safety;
    expect(s.status === 'ready' && s.emergencySavingsCents).toBe(1_250_000);
  });

  it('a report naming the balance it was prepared for is recorded (now required, review 5)', () => {
    const after = play(emergencyAccepted(), {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_form',
      expectedBalanceCents: 1_200_000,
    });
    expect(after.progress.map((p) => p.amountCents)).toEqual([50_000]);
  });
});

describe('P2: a recorded-contribution claim must match the recorded amount and account', () => {
  async function gemini(message: string, app: AppState, explanation: string) {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
    vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
    vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
    const text = JSON.stringify({
      intent: 'answer_question',
      intentEvidence: '',
      explanation,
      questionField: null,
      acknowledgement: '',
      question: 'What else should I know?',
      facts: [],
      goals: [],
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
    const request = requestSchema.parse(JSON.parse(advisorRequestBody(intake(message), app)));
    return advisorTurn(await converseIntake(request), request);
  }
  const recorded500 = () =>
    play(emergencyAccepted(), {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_seed',
      expectedBalanceCents: 1_200_000,
    });

  it('“…is recorded for $900” after a $500 contribution is withheld', async () => {
    const turn = await gemini(
      'Did my $900 go in?',
      recorded500(),
      'Your emergency savings contribution is recorded for $900.',
    );
    expect(turn.reply).not.toContain('recorded for $900');
  });

  it('the person naming $900 is not proof that $900 was recorded', async () => {
    const turn = await gemini(
      'I moved $900 to emergency savings, right?',
      recorded500(),
      'Yes, your $900 emergency savings contribution is recorded.',
    );
    expect(turn.reply).not.toContain('contribution is recorded');
  });

  it('the true claim, with the recorded amount and account, is kept', async () => {
    const turn = await gemini(
      'Did my $500 go in?',
      recorded500(),
      'Your emergency savings contribution is recorded for $500.',
    );
    expect(turn.reply).toContain('recorded for $500');
  });
});
