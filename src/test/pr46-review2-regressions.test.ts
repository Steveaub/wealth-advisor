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
import { emergencyAccepted, emergencyProposed, retirementAccepted } from './eval/starts';

/**
 * The second independent Codex review of PR #46 (at db1b73f), reproduced exactly against the
 * code at 87a972c. Only interfaces that exist at 87a972c are used, so this file also runs
 * there, where each finding fails. See docs/CONVERSATION_EVAL.md.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const intake = (message: string, state: IntakeState = emptyState()) => ({
  message,
  turnId: 'turn_s',
  history: [],
  state,
  consent: true as const,
  providerConsent: true,
});

/** The whole Gemini path with one recorded reply; no network. */
async function gemini(message: string, app: AppState, model: Record<string, unknown>) {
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
    ...model,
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
  const result = await converseIntake(request);
  expect(result.mode).toBe('gemini');
  return advisorTurn(result, request);
}

describe('P1: a repeated amount whose clauses disagree is ambiguous', () => {
  it.each([
    ['Bills are $500 a month and groceries are $500 a week.', 'monthlyEssentialsCents'],
    ['Groceries are $500 a week and bills are $500 a month.', 'monthlyCommittedCents'],
    ['We take home $4,000 a month and our emergency savings are $4,000.', 'monthlyIncomeCents'],
    ['My gross pay is $6,000 a month and we take home $6,000 a month.', 'monthlyIncomeCents'],
  ] as const)('“%s” quoted only as the bare amount is not proposed as %s', (message, field) => {
    const raw = /\$[\d,]+/.exec(message)![0];
    expect(proposedFact(intake(message), field, raw, raw)).toBeNull();
  });

  it('the clause that names the amount still works', () => {
    const message = 'Bills are $500 a month and groceries are $500 a week.';
    expect(
      proposedFact(intake(message), 'monthlyCommittedCents', '$500', 'Bills are $500 a month')
        ?.value,
    ).toBe(50_000);
  });
});

describe('P2: a completion claim must be true of the specific steps and records', () => {
  it('“after you click” elsewhere in the sentence does not excuse a claim', async () => {
    const turn = await gemini('Thanks.', emergencyAccepted(), {
      explanation:
        'Your contribution is recorded, so after you click Report there is nothing more to do.',
    });
    expect(turn.reply).not.toContain('contribution is recorded');
  });

  it('“all steps are accepted” needs every step accepted', async () => {
    // A plan with two proposed steps; only the first is accepted.
    const base = emergencyProposed();
    const two = play(base, {
      type: 'proposePlan',
      actions: [
        ...base.actions,
        { ...base.actions[0], id: 'extra:step', title: 'Review the plan in a month' },
      ],
    } as AppAction);
    const more = play(two, { type: 'decide', id: two.actions[0].id, decision: 'accepted' });
    expect(more.actions.map((a) => a.decision)).toEqual(['accepted', 'proposed']);
    const turn = await gemini('Where are we?', more, {
      explanation: 'All of your steps are accepted.',
    });
    expect(turn.reply).not.toContain('steps are accepted');
  });

  it('an accepted investment step does not support a claim about the emergency step', async () => {
    const turn = await gemini('Where are we?', retirementAccepted(), {
      explanation: 'Your emergency savings step is accepted.',
    });
    expect(turn.reply).not.toContain('emergency savings step is accepted');
  });

  it('a recorded $500 does not support “your $900 contribution is recorded”', async () => {
    const app = play(emergencyAccepted(), {
      type: 'reportContribution',
      id: 'planned:reserve',
      amountCents: 50_000,
      operationId: 'report_seed',
      expectedBalanceCents: 1_200_000,
    });
    expect(app.progress.map((p) => [p.kind, p.amountCents])).toEqual([['contribution', 50_000]]);
    // The person names $900, so the figure itself is grounded; only the records can refute it.
    const turn = await gemini('Did my $900 go in?', app, {
      explanation: 'Your $900 contribution is recorded.',
    });
    expect(turn.reply).not.toContain('$900 contribution is recorded');
  });
});

describe('data integrity: a report and the resulting balance never count the money twice', () => {
  const message = 'I moved $500 into emergency savings. Our emergency savings are now $12,500.';

  /** One local turn, exactly as the chat applies it: proposals, then the shell's effects. */
  function turnWithCard(): { app: AppState; draft: Draft } {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app0 = emergencyAccepted();
    const request = requestSchema.parse(
      JSON.parse(advisorRequestBody({ ...intake(message), providerConsent: false }, app0)),
    );
    const turn = advisorTurn(localDiscovery(request), request);
    let app = play(app0, {
      type: 'proposeFacts',
      facts: turn.facts.map((f) => ({
        field: f.field,
        value: f.value,
        estimated: f.estimated,
        id: `fact_${f.field}`,
        evidence: f.evidence,
        source: { kind: 'conversation' as const, ref: 'turn_s' },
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
    app = play(app); // no-op; keeps the shape explicit
    return { app, draft: draft! };
  }
  const emergency = (app: AppState) => {
    const s = contextFromApp(app).safety;
    return s.status === 'ready' ? s.emergencySavingsCents : null;
  };
  const confirmBalance = (app: AppState) =>
    play(app, {
      type: 'confirmFacts',
      ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
    });
  const click = (app: AppState, draft: Draft) => {
    const actions = draftActions(draft as Exclude<Draft, { kind: 'replace' }>, app);
    return typeof actions === 'string' ? app : play(app, ...actions);
  };

  it('the stated balance is offered for confirmation', () => {
    const { app } = turnWithCard();
    expect(
      app.ledger.some(
        (f) =>
          f.status === 'provisional' && f.field === 'emergencySavings' && f.value === 1_250_000,
      ),
    ).toBe(true);
  });

  it('report first, then confirm the balance: $12,500', () => {
    const { app, draft } = turnWithCard();
    expect(emergency(confirmBalance(click(app, draft)))).toBe(1_250_000);
  });

  it('confirm the balance first, then report: still $12,500, never $13,000', () => {
    const { app, draft } = turnWithCard();
    expect(emergency(click(confirmBalance(app), draft))).toBe(1_250_000);
  });
});

describe('a natural income correction keeps working, without weakening the tax basis', () => {
  const confirmedTakeHome = (): IntakeState => {
    const f = proposedFact(
      intake('We take home $8,500 a month'),
      'monthlyIncomeCents',
      '$8,500',
      'take home $8,500 a month',
    )!;
    return { facts: [{ ...f, status: 'confirmed' }], goals: [] };
  };

  it('“Actually my monthly income is $9000.” proposes the corrected take-home figure', () => {
    const r = localDiscovery(intake('Actually my monthly income is $9000.', confirmedTakeHome()));
    expect(r.facts.map((f) => [f.field, f.value])).toEqual([['monthlyIncomeCents', 900_000]]);
  });

  it.each([
    'Actually my gross monthly income is $9000.',
    'Actually my monthly income is $9000 before tax.',
    'Actually my income is $108,000 a year.',
    'My monthly income is $9000.',
    'Actually we make $9000 a month now.',
  ])('“%s” is still asked about', (message) => {
    const r = localDiscovery(intake(message, confirmedTakeHome()));
    expect(r.facts.filter((f) => f.field === 'monthlyIncomeCents')).toEqual([]);
  });

  it('with no take-home figure on record, the same words are still asked about', () => {
    const r = localDiscovery(intake('Actually my monthly income is $9000.'));
    expect(r.facts.filter((f) => f.field === 'monthlyIncomeCents')).toEqual([]);
  });
});
