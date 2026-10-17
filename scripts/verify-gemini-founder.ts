/** Explicit opt-in fictional acceptance. Never runs in CI/startup or prints provider bodies. */
import { founderIntake as fixture } from '../tests/fixtures/founder-intake';
import {
  confirmed,
  emptyState,
  review,
  responseSchema,
  type IntakeRequest,
  type IntakeState,
} from '../src/lib/intake/contracts';
import { converseIntake } from '../src/lib/intake/gemini';
import { intakeSummary } from '../src/lib/intake/finance';
let failedCheck: string | undefined;
function check(ok: unknown, label: string): asserts ok {
  if (!ok) {
    failedCheck = label;
    throw new Error('Acceptance check failed');
  }
}
if (
  !process.env.GEMINI_API_KEY ||
  process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
  process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
) {
  console.error('Not run: secure credential and explicit free-tier live-test flags required.');
  process.exitCode = 2;
} else {
  let stage = 'initial';
  try {
    let state: IntakeState = emptyState();
    const history: IntakeRequest['history'] = [];
    async function turn(message: string) {
      const result = responseSchema.parse(
        await converseIntake({
          message,
          turnId: crypto.randomUUID(),
          history: history.slice(-12),
          state,
          consent: true,
          providerConsent: true,
        }),
      );
      check(
        result.mode === 'gemini',
        `Expected real Gemini, received fallback (${result.fallbackReason ?? 'unknown'})`,
      );
      history.push({ role: 'user', text: message }, { role: 'model', text: result.reply });
      return result;
    }
    const initial = await turn(fixture.initial);
    state = { facts: initial.facts, goals: initial.goals };
    // Explicitly simulate founder review only for this known fictional fixture.
    for (const note of [...state.facts, ...state.goals]) state = review(state, note.id, true);
    check(confirmed(state).monthlyCommittedCents === 50000, 'Initial bills extraction');
    check(intakeSummary(state).runway === 6, 'Initial confirmed emergency inputs');
    history.push({ role: 'model', text: fixture.legacyRetirementReply });
    stage = 'current-finances interruption';
    const assessment = await turn(fixture.interruption);
    check(assessment.intent === 'current_finances', 'Current-turn review intent');
    check(assessment.reply.includes('6.0 months'), 'Confirmed preliminary observation');
    check(!assessment.reply.includes('What monthly lifestyle spending'), 'No forced retirement');
    stage = 'debt versus house follow-up';
    const before = JSON.stringify(intakeSummary(state));
    const followup = await turn(fixture.followup);
    check(followup.intent === 'answer_question', 'Specific question intent, not stale review');
    for (const [field, value] of [
      ['debtRatePercent', 24],
      ['monthlyDebtPaymentCents', 35000],
      ['debtPaymentTreatment', 'included'],
    ] as const)
      check(
        followup.facts.some(
          (f) => f.field === field && f.value === value && f.status === 'proposed',
        ),
        `Pending ${field}`,
      );
    check(
      !followup.facts.some((f) => f.field === 'monthlyCommittedCents'),
      'No bill-total replacement',
    );
    check(!followup.reply.includes('Let’s look at today first'), 'No repeated overview');
    check(!/(?:what|which)[^?]*interest rate/i.test(followup.reply), 'No repeated rate question');
    check(
      /house|home|down payment/i.test(followup.reply) &&
        /debt|card/i.test(followup.reply) &&
        /interest/i.test(followup.reply),
      'Meaningful competing priorities',
    );
    check(/emergency|cash cushion|safety net/i.test(followup.reply), 'Protect liquidity');
    check(/awaiting your confirmation/.test(followup.reply), 'Pending-note disclosure');
    state = {
      facts: [...state.facts, ...followup.facts],
      goals: [...state.goals, ...followup.goals],
    };
    check(confirmed(state).debtRatePercent === undefined, 'No silent confirmation');
    check(
      JSON.stringify(intakeSummary(state)) === before,
      'Pending facts leave calculations unchanged',
    );
    for (const fact of followup.facts) state = review(state, fact.id, true);
    check(
      JSON.stringify(intakeSummary(state)) === before,
      'Included payment is not counted twice after confirmation',
    );
    stage = 'resume retirement';
    const resumed = await turn(fixture.resume);
    check(resumed.intent === 'resume_intake', 'Explicit resume intent');
    check(
      /monthly|each month|per month/i.test(resumed.reply) && /retir|lifestyle/i.test(resumed.reply),
      'Deferred monthly lifestyle question',
    );
    console.log(
      'PASS: four real Gemini turns; review → debt/house trade-off → explicit resumption; pending rate/payment/inclusion, confirmation and unchanged calculations verified. Only fictional fixture notes were reviewed. No provider response bodies printed.',
    );
  } catch {
    console.error(
      `FAIL at ${stage}: ${failedCheck ?? 'contract or transport failure (details withheld)'}. No retry or alternate model used.`,
    );
    process.exitCode = 1;
  }
}
