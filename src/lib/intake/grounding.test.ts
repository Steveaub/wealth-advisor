/**
 * Regression tests for typed financial output validation (Codex review of PR #33) and safe
 * provider error classification. All provider traffic is mocked; nothing calls Gemini.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState, type Field, type IntakeRequest, type IntakeState } from './contracts';
import { proposedFact } from './discovery';
import { intakeSummary } from './finance';
import { converseIntake, providerErrorSummary } from './gemini';
import {
  assertsGuarantee,
  boundProse,
  fitReply,
  groundingSources,
  quantities,
  type ProseAdjustment,
} from './grounding';

const request = (
  message: string,
  state: IntakeState = emptyState(),
  history: IntakeRequest['history'] = [],
): IntakeRequest => ({
  message,
  turnId: 't',
  history,
  state,
  consent: true,
  providerConsent: true,
});
/** A reviewed fact built through the real extraction path, then confirmed. */
function fact(
  text: string,
  field: Field,
  raw: string,
  status: 'confirmed' | 'proposed' = 'confirmed',
) {
  const f = proposedFact(request(text), field, raw, text);
  if (!f) throw new Error(`fixture did not extract: ${field}`);
  return { ...f, status, estimated: false };
}
// Fictional household whose deterministic cash runway is exactly 1.5 months:
// 7,500 / (4,000 + 500 + 1,000 / 2).
const runwayState = (): IntakeState => ({
  facts: [
    fact('Emergency savings $7500', 'emergencySavingsCents', '7500'),
    fact('Essentials $4000 a month', 'monthlyEssentialsCents', '4000'),
    fact('Other bills $500 a month', 'monthlyCommittedCents', '500'),
    fact('Meals out $1000 a month', 'monthlyDiningEntertainmentCents', '1000'),
  ],
  goals: [],
});
const bound = (text: string, input: IntakeRequest) => {
  const adjustments = new Set<ProseAdjustment>();
  return { text: boundProse(text, groundingSources(input), adjustments), adjustments };
};
/** Every figure in the output must appear, character for character, in the input. */
function expectNoAlteredFigures(input: string, output: string) {
  const pool = quantities(input).map((q) => q.text.trim());
  for (const q of quantities(output)) {
    const i = pool.indexOf(q.text.trim());
    expect(i, `figure "${q.text}" not in original`).toBeGreaterThanOrEqual(0);
    pool.splice(i, 1);
  }
}

describe('defect 1: decimal figures are never split or altered', () => {
  it('keeps a grounded 1.5-month engine figure intact', () => {
    const input = request('How long would our cash last?', runwayState());
    expect(intakeSummary(input.state).runway).toBe(1.5);
    const text =
      'Your confirmed cash covers about 1.5 months of a reduced budget. Many households aim for 6 months.';
    const r = bound(text, input);
    expect(r.text).toBe('Your confirmed cash covers about 1.5 months of a reduced budget.');
    expect(r.adjustments).toEqual(new Set(['ungrounded_number']));
    expectNoAlteredFigures(text, r.text);
  });

  it('drops an ungrounded 1.5 whole even when 1 and 5 months are both grounded', () => {
    // The original failure: a split at "1." left a standalone, grounded-looking "5 months".
    const input = request('We have 1 kid and want a 5 month cushion.', {
      facts: [
        fact('we have 1 kid', 'dependents', '1'),
        fact('a 5 month cushion', 'emergencyTargetMonths', '5'),
      ],
      goals: [],
    });
    const text = 'Your cash covers about 1.5 months. Your 5 month cushion goal is clear.';
    const r = bound(text, input);
    expect(r.text).toBe('Your 5 month cushion goal is clear.');
    expect(r.text).not.toMatch(/covers about/);
    expectNoAlteredFigures(text, r.text);
  });

  it.each([
    'Keep $1,234.56 aside, e.g. for repairs. U.S. rules vary by state.',
    'At 24.5% the card costs more. Your 1.5 months of cash is thin.',
    'Covers 1.5 months.Next, look at bills.',
  ])('segments without cutting numbers: %s', (text) => {
    const r = bound(text, request(text, runwayState()));
    expectNoAlteredFigures(text, r.text);
    for (const q of quantities(r.text)) expect(text).toContain(q.text);
  });

  it('preserves the deterministic engine value end to end in a review turn', async () => {
    vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
    vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
    vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const message = 'How are we doing right now?';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'current_finances',
                      intentEvidence: 'How are we doing right now',
                      acknowledgement: 'Happy to look at today.',
                      explanation:
                        'Your confirmed cash covers about 1.5 months of a reduced budget. Reaching 4.5 months would take about a year.',
                      question: 'What upcoming costs will you need cash for?',
                      questionField: null,
                      facts: [],
                      goals: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      ),
    );
    const state = runwayState();
    const before = intakeSummary(state);
    const r = await converseIntake(request(message, state));
    expect(r.mode).toBe('gemini');
    expect(r.reply).toContain('covers about 1.5 months of a reduced budget');
    expect(r.reply).toContain('emergency cash covers about 1.5 months'); // deterministic line
    expect(r.reply).not.toMatch(/4\.5|a year/);
    expect(r.reply).not.toMatch(/(?<![\d.])5 months/);
    expect(intakeSummary(state)).toEqual(before);
  });
});

describe('defect 2: grounding respects units, periods and concepts', () => {
  const retire = () =>
    request('We’d like to retire at 60 and spend about $7,000 a month.', {
      facts: [
        fact('retire at 60', 'retirementAge', '60', 'proposed'),
        fact(
          'spend $7,000 a month in retirement',
          'monthlyRetirementSpendingCents',
          '7000',
          'proposed',
        ),
        fact('$27,000 in emergency savings', 'emergencySavingsCents', '27000'),
        fact('The card is at 24%', 'debtRatePercent', '24'),
      ],
      goals: [],
    });

  it('does not let an age of 60 ground an invented 60% withdrawal rate', () => {
    const text =
      'Retiring at 60 is a clear target. A 60% withdrawal rate would let you retire sooner.';
    const r = bound(text, retire());
    expect(r.text).toBe('Retiring at 60 is a clear target.');
    expect(r.adjustments.has('ungrounded_number')).toBe(true);
  });

  it.each([
    ['an emergency balance as a monthly amount', 'That frees up $27,000 a month.'],
    ['a debt rate as a duration', 'Plan on 24 months of payments.'],
    ['a monthly amount as a yearly one', 'You plan to spend $7,000 a year.'],
    ['an age as a dollar amount', 'You will need $60 more.'],
    ['an age as a count of years', 'That gives you 60 years to save.'],
  ])('rejects %s', (_, text) => {
    expect(bound(text, retire()).text).toBe('');
  });

  it.each([
    'Retiring at 60 on about $7,000 a month gives us a clear target.',
    'You mentioned $27,000 set aside for emergencies.',
    'At 24%, the card is likely your most expensive money.',
    'The model uses an illustrative 4% withdrawal assumption, not a forecast.',
    'Your 401(k) and other accounts stay separate.',
  ])('keeps a correctly typed restatement: %s', (text) => {
    expect(bound(text, retire()).text).toBe(text);
  });

  it('checks spelled-out figures with the same typed rule', () => {
    const input = request('We want to buy a house in three years.');
    expect(bound('Buying in three years is realistic.', input).text).not.toBe('');
    expect(bound('That could cost two thousand dollars a year.', input).text).toBe('');
    expect(bound('Here is one option to consider.', input).text).not.toBe('');
  });

  it('never grounds figures from discarded or superseded facts', () => {
    const old = {
      ...fact('$85,000 invested', 'eligibleInvestmentsCents', '85000'),
      status: 'superseded' as const,
    };
    const input = request('Hello', { facts: [old], goals: [] });
    expect(bound('Your $85,000 in investments is separate.', input).text).toBe('');
  });

  it('treats unit context per sentence, so dropping a neighbour cannot retype a figure', () => {
    const input = request('We want to retire at 60.', {
      facts: [fact('retire at 60', 'retirementAge', '60')],
      goals: [],
    });
    // "60" in the second sentence has no retirement context of its own: it is not an age.
    const r = bound('You mentioned retiring. Aim for 60 next.', input);
    expect(r.text).toBe('You mentioned retiring.');
  });
});

describe('defect 3: guarantee negation must govern the guarantee', () => {
  it.each([
    "Don't worry, this plan is guaranteed to work.",
    'There is no risk and returns are guaranteed.',
    'No matter what returns are guaranteed.',
    'It is not true that nothing is guaranteed.',
    'Without question, this outcome is guaranteed.',
  ])('treats as a claim: %s', (s) => {
    expect(assertsGuarantee(s)).toBe(true);
    expect(bound(s, request('Hello')).text).toBe('');
  });
  it.each([
    'This is not a guarantee of any outcome.',
    'We can’t guarantee results.',
    'Nothing here is guaranteed.',
    'It isn’t guaranteed and never will be.',
    'Paying the card first is usually wise.',
  ])('keeps a properly negated or unrelated sentence: %s', (s) => {
    expect(assertsGuarantee(s)).toBe(false);
    expect(bound(s, request('Hello')).text).toBe(s);
  });
});

describe('reply fitting never cuts deterministic parts', () => {
  it('drops trailing model sentences, keeping the pending notes, engine line and question intact', () => {
    const engine = 'From the notes you confirmed, emergency cash covers about 1.5 months.';
    const reply = fitReply(
      [
        { text: 'New notes awaiting your confirmation.', trimmable: false },
        { text: 'Model sentence about 1.5 months. '.repeat(60), trimmable: true },
        { text: engine, trimmable: false },
      ],
      'What comes next?',
      400,
    );
    expect(reply.length).toBeLessThanOrEqual(400);
    expect(reply.startsWith('New notes awaiting your confirmation.')).toBe(true);
    expect(reply).toContain(engine);
    expect(reply.endsWith('What comes next?')).toBe(true);
    expect(reply).not.toMatch(/(?<![\d.])5 months/);
  });
});

describe('safe provider error classification', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const secret = 'test-only-gemini-key';
  const prompt = 'We take home $9,200 a month';
  it.each([
    [
      'Google status format',
      {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `API key not valid ${secret} ${prompt}`,
          details: [
            { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' },
          ],
        },
      },
      'http=400 body=google status=INVALID_ARGUMENT reason=API_KEY_INVALID',
    ],
    [
      'documented snake_case format',
      { error: { code: 'failed_precondition', message: `billing ${prompt}` } },
      'http=400 body=google code=failed_precondition',
    ],
    ['non-Google gateway body', { message: `blocked ${secret}` }, 'http=400 body=other'],
    [
      'token-shaped content that is not an identifier',
      { error: { status: `INVALID ${prompt}`, details: [{ reason: secret }] } },
      'http=400 body=google',
    ],
  ])('%s', async (_, body, expected) => {
    const summary = await providerErrorSummary(Response.json(body, { status: 400 }));
    expect(summary).toBe(expected);
    expect(summary).not.toMatch(/test-only|9,200|billing|blocked/);
  });
  it('bounds unreadable or oversized error bodies', async () => {
    expect(await providerErrorSummary(new Response('not json', { status: 400 }))).toBe(
      'http=400 body=unreadable',
    );
    expect(await providerErrorSummary(new Response('x'.repeat(20000), { status: 400 }))).toBe(
      'http=400 body=unreadable',
    );
  });
  it('maps HTTP 400 to bad_request with a content-free log and no retry', async () => {
    vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
    vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
    vi.stubEnv('GEMINI_API_KEY', secret);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error: { code: 400, status: 'INVALID_ARGUMENT', message: `${prompt} ${secret}` } },
          { status: 400 },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    const r = await converseIntake(request(prompt));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(r.mode).toBe('local');
    expect(r.fallbackReason).toBe('bad_request');
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toBe(
      '[intake] local fallback: bad_request http=400 body=google status=INVALID_ARGUMENT',
    );
    expect(JSON.stringify(r)).not.toContain(secret);
  });
});

describe('shared assumptions', () => {
  it('quotes the same withdrawal rate the engine uses', async () => {
    const { DEFAULT_ASSUMPTIONS } = await import('@/lib/finance');
    const { WITHDRAWAL_ASSUMPTION_PERCENT } = await import('./grounding');
    expect(WITHDRAWAL_ASSUMPTION_PERCENT).toBe(DEFAULT_ASSUMPTIONS.withdrawalRate * 100);
  });
});
