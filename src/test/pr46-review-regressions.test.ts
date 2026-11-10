import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { localRequests, validateRequests } from '@/lib/advisor/requests';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { converseIntake } from '@/lib/intake/gemini';
import type { AppState } from '@/lib/state/contracts';
import {
  emergencyAccepted,
  emergencyConfirmed,
  emergencyProposed,
  retirementConfirmed,
} from './eval/starts';

/**
 * The four merge blockers from the independent Codex review of PR #46 at 9952fbc, with its exact
 * examples. Only interfaces that exist at 9952fbc are used, so this file also runs against that
 * commit, where each blocker fails. See docs/CONVERSATION_EVAL.md.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const body = (
  message: string,
  app?: AppState,
  history: { role: 'user' | 'model'; text: string }[] = [],
) => {
  const base = {
    message,
    turnId: 'turn_r',
    history,
    state: emptyState(),
    consent: true as const,
    providerConsent: Boolean(app),
  };
  return requestSchema.parse(app ? JSON.parse(advisorRequestBody(base, app)) : base);
};

type Model = {
  facts?: { field: string; raw: string; evidence: string; estimated: boolean }[];
  requests?: { type: string; stepId?: string; evidence?: string }[];
  explanation?: string;
  question?: string;
};

/** The whole Gemini path with one recorded reply; no network. */
async function gemini(message: string, app: AppState, model: Model) {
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
  const request = body(message, app);
  const intake = await converseIntake(request);
  expect(intake.mode).toBe('gemini');
  return advisorTurn(intake, request);
}

const local = (message: string, app: AppState) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const request = body(message, app);
  return advisorTurn(localDiscovery(request), request);
};
const fieldsOf = (t: { facts: { field: string; value: unknown }[] }) =>
  t.facts.map((f) => [f.field, f.value]);

describe('P1: contribution versus balance', () => {
  const invested = 'I invested 500 this month';
  const both = 'I invested $500 this month. Our emergency savings are $500';

  it('local: “I invested 500 this month” never proposes a $500 investments balance', () => {
    expect(fieldsOf(local(invested, retirementConfirmed()))).toEqual([]);
  });

  it('Gemini: the same message filed by the model as a balance is dropped', async () => {
    const turn = await gemini(invested, retirementConfirmed(), {
      facts: [
        {
          field: 'eligibleInvestmentsCents',
          raw: '500',
          evidence: 'invested 500',
          estimated: false,
        },
      ],
    });
    expect(fieldsOf(turn)).toEqual([]);
    expect(turn.reply).not.toContain('awaiting your confirmation');
  });

  it('local: the emergency balance beside a same-sized contribution is kept', () => {
    expect(fieldsOf(local(both, emergencyConfirmed()))).toEqual([['emergencySavings', 50_000]]);
  });

  it('Gemini: each $500 is judged by its own clause, even from a shortened quote', async () => {
    const turn = await gemini(both, emergencyConfirmed(), {
      facts: [
        { field: 'eligibleInvestmentsCents', raw: '$500', evidence: '$500', estimated: false },
        { field: 'emergencySavingsCents', raw: '$500', evidence: '$500', estimated: false },
      ],
    });
    expect(fieldsOf(turn)).toEqual([['emergencySavings', 50_000]]);
  });

  it('the balance stays when the contribution in the same message becomes a report card', async () => {
    const app = emergencyAccepted();
    const turn = await gemini(
      'I moved $500 to emergency savings. Our emergency savings are $500',
      app,
      {
        facts: [
          {
            field: 'emergencySavingsCents',
            raw: '$500',
            evidence: 'emergency savings are $500',
            estimated: false,
          },
        ],
        requests: [{ type: 'draft_report', stepId: 'planned:reserve', evidence: 'moved $500' }],
      },
    );
    expect(turn.intents).toEqual([
      { type: 'draft_report', stepId: 'planned:reserve', amountCents: 50_000 },
    ]);
    expect(fieldsOf(turn)).toEqual([['emergencySavings', 50_000]]);
  });
});

describe('P1: financial units and income qualification', () => {
  const blocked: [string, 'monthlyIncomeCents' | 'monthlyEssentialsCents', string][] = [
    ['We take home $48,000 a year', 'monthlyIncomeCents', '$48,000'],
    ['Essentials are $500 a week', 'monthlyEssentialsCents', '$500'],
    ['I have $120,000 gross annual income before taxes', 'monthlyIncomeCents', '$120,000'],
  ];

  it.each(blocked)('a shortened quote cannot launder “%s”', (message, field, raw) => {
    expect(proposedFact(body(message), field, raw, raw)).toBeNull();
  });

  it.each(blocked)(
    'Gemini asks about “%s” instead of proposing it',
    async (message, field, raw) => {
      const turn = await gemini(message, emergencyConfirmed(), {
        facts: [{ field, raw, evidence: raw, estimated: false }],
      });
      expect(fieldsOf(turn)).toEqual([]);
      expect(turn.reply).toMatch(/won’t convert|take home each month/);
      expect(turn.reply).not.toContain('What else should I know?');
    },
  );

  it('nothing is converted: no monthly figure appears in the clarifying question', async () => {
    const turn = await gemini('We take home $48,000 a year', emergencyConfirmed(), {
      facts: [
        { field: 'monthlyIncomeCents', raw: '$48,000', evidence: '$48,000', estimated: false },
      ],
    });
    expect(turn.reply).not.toContain('$4,000');
  });
});

describe('P2: false action-completion statements', () => {
  it('the follow-up question is checked too', async () => {
    const turn = await gemini('Okay, thanks.', emergencyProposed(), {
      question: "I've accepted your plan, so what would you like next?",
    });
    expect(turn.reply).not.toContain('accepted your plan');
  });

  it('“can” elsewhere in the sentence does not excuse a claim', async () => {
    const turn = await gemini('Can you log that?', emergencyAccepted(), {
      explanation: 'I recorded your contribution, and you can review it in your plan.',
    });
    expect(turn.reply).not.toContain('recorded your contribution');
  });

  it('an unrelated “if” does not excuse a claim', async () => {
    const turn = await gemini('Thanks.', emergencyProposed(), {
      explanation: 'If you like, your plan is accepted and running.',
    });
    expect(turn.reply).not.toContain('plan is accepted');
  });
});

describe('P2: exploratory acceptance questions', () => {
  const exploring = ['Should I accept this step?', 'What would happen if I accept it?'];

  it.each(exploring)('local: “%s” brings up no card', (message) => {
    expect(localRequests(message, contextFromApp(emergencyProposed()))).toEqual([]);
  });

  it.each(exploring)('Gemini: “%s” brings up no card', (message) => {
    const { intents } = validateRequests(
      [{ type: 'draft_accept', stepId: 'planned:reserve' }],
      contextFromApp(emergencyProposed()),
      message,
    );
    expect(intents).toEqual([]);
  });

  it('a plain request to accept still brings up the card, which still needs a click', () => {
    const c = contextFromApp(emergencyProposed());
    expect(localRequests('Yes, accept it', c)).toEqual([
      { type: 'draft_accept', stepId: 'planned:reserve' },
    ]);
  });
});
