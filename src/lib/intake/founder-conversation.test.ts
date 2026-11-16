import { afterEach, describe, expect, it, vi } from 'vitest';
import { founderIntake as fixture } from '../../../tests/fixtures/founder-intake';
import {
  confirmed,
  emptyState,
  review,
  responseSchema,
  type IntakeRequest,
  type IntakeState,
} from './contracts';
import { localDiscovery, questions } from './discovery';
import { converseIntake } from './gemini';
import { intakeSummary } from './finance';
const request = (
  message: string,
  state: IntakeState = emptyState(),
  history: IntakeRequest['history'] = [],
): IntakeRequest => ({
  message,
  state,
  history,
  turnId: crypto.randomUUID(),
  consent: true,
  providerConsent: true,
});
const output = (message: string, extra = {}) => ({
  intent: 'intake',
  intentEvidence: message,
  acknowledgement: 'Thanks for explaining.',
  explanation: '',
  question: questions.monthlyRetirementSpendingCents,
  questionField: 'monthlyRetirementSpendingCents',
  facts: [],
  goals: [],
  ...extra,
});
const terms = [
  {
    field: 'debtRatePercent',
    raw: '24',
    evidence: 'credit card interest rate is 24%',
    estimated: false,
  },
  {
    field: 'monthlyDebtPaymentCents',
    raw: '350',
    evidence: "we're paying $350 a month toward it",
    estimated: false,
  },
  {
    field: 'debtPaymentTreatment',
    raw: 'included',
    evidence: 'That $350 is already included in the $500 of other bills I mentioned.',
    estimated: false,
  },
];
function mock(data: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(data) }] } },
          ],
        }),
      ),
    ),
  );
}
function enable() {
  vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
  vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function initialState() {
  const initial = localDiscovery(request(fixture.initial));
  let state = { facts: initial.facts, goals: initial.goals };
  for (const note of [...state.facts, ...state.goals]) state = review(state, note.id, true);
  return state;
}
describe('complete founder conversation with per-turn intent', () => {
  it('moves from intake to review to a specific priority question without promoting pending facts or repeating the review', async () => {
    enable();
    const state = initialState();
    const before = intakeSummary(state);
    const history: IntakeRequest['history'] = [
      { role: 'user', text: fixture.initial },
      { role: 'model', text: fixture.legacyRetirementReply },
    ];
    mock(output(fixture.interruption, { intent: 'current_finances' }));
    const assessment = await converseIntake(request(fixture.interruption, state, history));
    expect(assessment.intent).toBe('current_finances');
    expect(assessment.reply).toContain('6.0 months');
    expect(assessment.reply).toContain('What interest rates');
    history.push(
      { role: 'user', text: fixture.interruption },
      { role: 'model', text: assessment.reply },
    );
    mock(
      output(fixture.followup, {
        intent: 'answer_question',
        acknowledgement: 'That helps clarify the choice.',
        explanation:
          'If those notes are accurate, costly card debt deserves attention while protecting essential bills and emergency cash. Paying debt faster can reduce interest but delay your house purchase; saving only for the down payment can prolong interest costs. Your stated payment is already part of the other bills, not extra spending. We need the minimum required payment, cash needed soon and existing savings commitments before choosing amounts.',
        // Deliberately wrong provider question: the supplied field must not be asked again.
        question: questions.debtRatePercent,
        questionField: 'debtRatePercent',
        facts: [
          ...terms,
          {
            field: 'monthlyCommittedCents',
            raw: '350',
            evidence: terms[2].evidence,
            estimated: false,
          },
        ],
      }),
    );
    const next = await converseIntake(request(fixture.followup, state, history));
    expect(next.mode).toBe('gemini');
    expect(next.intent).toBe('answer_question');
    expect(next.reply).not.toContain('Let’s look at today first');
    expect(next.reply).not.toContain(questions.debtRatePercent);
    expect(next.reply).not.toContain('monthly lifestyle spending');
    for (const text of [
      '24%',
      '$350.00',
      'awaiting your confirmation',
      'used only in figures marked preliminary',
      'included',
      'interest',
      'house',
      'emergency',
      'savings commitments',
    ])
      expect(next.reply).toContain(text);
    expect(next.reply.match(/\?/g)).toHaveLength(1);
    expect(next.facts.map((f) => f.field)).toEqual([
      'debtRatePercent',
      'monthlyDebtPaymentCents',
      'debtPaymentTreatment',
    ]);
    responseSchema.parse(next);
    const pending = { facts: [...state.facts, ...next.facts], goals: state.goals };
    expect(confirmed(pending).debtRatePercent).toBeUndefined();
    expect(confirmed(pending).monthlyCommittedCents).toBe(50000);
    expect(intakeSummary(pending)).toEqual(before);
    let accepted = pending;
    for (const fact of next.facts) accepted = review(accepted, fact.id, true);
    expect(confirmed(accepted).debtRatePercent).toBe(24);
    expect(confirmed(accepted).monthlyDebtPaymentCents).toBe(35000);
    expect(intakeSummary(accepted)).toEqual(before); // never add the component to the bill total
    history.push({ role: 'user', text: fixture.followup }, { role: 'model', text: next.reply });
    mock(output(fixture.resume, { intent: 'resume_intake' }));
    const resumed = await converseIntake(request(fixture.resume, accepted, history));
    expect(resumed.intent).toBe('resume_intake');
    expect(resumed.reply).toContain('monthly lifestyle spending');
  });
  it('acknowledges the exact follow-up during provider failure without repeating old assessment or unanswered-confirmation questions', async () => {
    enable();
    const state = initialState();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
    const r = await converseIntake(
      request(fixture.followup, state, [
        { role: 'user', text: fixture.interruption },
        { role: 'model', text: fixture.legacyRetirementReply },
      ]),
    );
    expect(r.mode).toBe('local');
    expect(r.reply).toContain('24%');
    expect(r.reply).toContain('$350.00');
    expect(r.reply).toContain('not added to your bills again');
    expect(r.reply).toContain('house');
    expect(r.reply).not.toContain('What interest rates');
    expect(r.reply).not.toContain('Let’s look at today first');
    expect(r.facts.every((f) => f.status === 'proposed')).toBe(true);
  });
  it('does not use an old review to override a different current question or accept stale intent evidence', async () => {
    enable();
    const state = initialState();
    mock(output('old message not present', { intent: 'current_finances' }));
    const r = await converseIntake(
      request(fixture.followup, state, [{ role: 'user', text: fixture.interruption }]),
    );
    // Stale evidence downgrades the intent rather than discarding Gemini's answer.
    expect(r.mode).toBe('gemini');
    expect(r.intent).toBe('answer_question');
    expect(r.reply).not.toContain('Let’s look at today first');
    expect(r.reply).not.toContain('emergency cash covers about');
  });
  it.each(['proposed', 'estimated', 'confirmed'] as const)(
    'does not repeat a previously supplied rate with %s status when the user asks a new question',
    async (status) => {
      enable();
      const state = initialState();
      const pending = localDiscovery(request(fixture.followup, state));
      state.facts.push(...pending.facts.map((f) => ({ ...f, status })));
      const message = 'Could we keep some savings going while paying down the debt?';
      mock(
        output(message, {
          intent: 'answer_question',
          explanation:
            'A split can preserve progress toward the house but prolong card interest. Required bills and emergency cash still come first; exact amounts need more context.',
          question: 'What interest rate applies to that debt?',
          questionField: 'debtRatePercent',
        }),
      );
      const r = await converseIntake(
        request(message, state, [
          { role: 'user', text: fixture.interruption },
          { role: 'user', text: fixture.followup },
        ]),
      );
      expect(r.mode).toBe('gemini');
      expect(r.intent).toBe('answer_question');
      expect(r.reply).toContain('split');
      expect(r.reply).not.toContain('What interest rate');
      expect(r.reply).not.toContain('Let’s look at today first');
    },
  );
});
