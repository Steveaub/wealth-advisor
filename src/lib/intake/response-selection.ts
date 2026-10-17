import { formatFact, labels, type Fact, type Field, type IntakeRequest } from './contracts';
import { intakeSummary } from './finance';

// Topic preferences affect conversation only, never the confirmed financial profile.
export function currentFinancesRequested(input: IntakeRequest): boolean {
  // Local fallback recognizes only this turn. Gemini supplies a structured per-turn intent.
  return /current financial (?:situation|picture)|managing (?:our|my) money|how (?:are we|am I) doing financially|before (?:we |you )?(?:talk about|discuss).*retirement/i.test(
    input.message,
  );
}

export function currentFinancesReply(input: IntakeRequest): string {
  const summary = intakeSummary(input.state);
  const parts = [
    'Let’s look at today first; retirement can wait. This is a preliminary look, not a full recommendation. Only notes you confirm are used in calculations; confirmed estimates are still estimates.',
  ];
  if (summary.runway !== null)
    parts.push(
      `Your confirmed emergency cash covers about ${summary.runway.toFixed(1)} months of necessities, other must-pay bills and half of meals out and fun. Optional travel is excluded. Investments are separate, not backup cash.`,
    );
  else
    parts.push(
      'I cannot yet judge your cash cushion without confirmed emergency cash and a breakdown of necessities, other must-pay bills, and meals out and fun. Investments do not replace readily available cash.',
    );
  if (summary.income !== null && summary.spending !== null)
    parts.push(
      summary.income >= summary.spending
        ? 'Reported spending does not exceed take-home income, but that alone does not show money is free to spend: savings commitments and upcoming costs still matter.'
        : 'Reported spending exceeds take-home income. That is a concern to check before deciding how much to save or invest.',
    );
  else
    parts.push(
      'I cannot yet judge whether spending fits your income: I need confirmed take-home income and a complete spending breakdown, without counting bills twice.',
    );
  const missing = [
    ...(!hasAnswer(input, 'debtRatePercent') ? ['credit card interest rates'] : []),
    'minimum payments and repayment obligations',
    'cash needed soon',
    ...(!hasAnswer(input, 'monthlySavingsCents') ? ['existing savings commitments'] : []),
  ];
  parts.push(
    `Credit card debt may be costly; the balance alone does not tell us how urgent it is. Before suggesting changes, I need to clarify ${missing.join(', ')}.`,
  );
  const question = reviewQuestion(input);
  return [...parts, question].join(' ');
}

/** Review-relevant next question: debt cost, required payments, savings, upcoming cash. */
export function reviewQuestion(input: IntakeRequest): string {
  return !hasAnswer(input, 'debtRatePercent')
    ? 'What interest rates apply to your credit cards?'
    : !hasAnswer(input, 'monthlyCommittedCents')
      ? 'What minimum debt payments and other must-pay bills are not already counted?'
      : !hasAnswer(input, 'monthlySavingsCents')
        ? 'How much are you already committed to saving each month?'
        : 'What upcoming costs will you need cash for?';
}

// Conversation may acknowledge proposals. Calculators still receive confirmed() only.
export function hasAnswer(input: IntakeRequest, field: Field): boolean {
  return input.state.facts.some(
    (f) => f.field === field && ['confirmed', 'proposed', 'estimated'].includes(f.status),
  );
}
export function pendingAcknowledgement(facts: Fact[]): string {
  const pending = facts.filter((f) => ['proposed', 'estimated'].includes(f.status));
  if (!pending.length) return '';
  const details = pending.filter((f) =>
    ['debtRatePercent', 'monthlyDebtPaymentCents', 'debtPaymentTreatment'].includes(f.field),
  );
  return `New notes awaiting your confirmation${details.length ? ': ' + details.map((f) => `${labels[f.field]}: ${formatFact(f)}`).join('; ') : ''}. They are not calculation inputs yet. `;
}
export function debtGoalTradeoff(): string {
  return 'If the reported card terms make this costly debt, reducing it is a strong priority to compare with saving for the house: it can reduce interest costs. Keep essential bills, required payments and emergency cash protected. Saving everything for the down payment could prolong expensive debt; paying debt faster could delay the purchase or mean a smaller down payment. This is a preliminary trade-off, not a payoff schedule or a final allocation. What down payment would you like to have by your house-purchase date?';
}

// ---------------------------------------------------------------------------
// Model prose bounding. Instead of discarding a whole Gemini turn, remove only the
// sentences that break a rule, so the rest of a natural answer survives.
// ---------------------------------------------------------------------------

const NUMBER = /\$?\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b|[kKmM]\b)?/g;
function numberValue(token: string): number | undefined {
  const t = token.trim().replace(/^\$/, '').replaceAll(',', '');
  const scale = /k$/i.test(t) ? 1000 : /m$/i.test(t) ? 1000000 : 1;
  const n = Number(t.replace(/\s*(?:%|percent|[kKmM])$/i, '')) * scale;
  return Number.isFinite(n) ? n : undefined;
}
const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * Numbers the model may restate: anything the user typed (current or earlier turns),
 * values in the active profile, and the deterministic engine's results. Anything else
 * (sums, interest costs, payoff times, projections) is treated as a hallucinated claim.
 */
export function groundedNumbers(input: IntakeRequest): number[] {
  const text = [
    input.message,
    ...input.history.filter((h) => h.role === 'user').map((h) => h.text),
  ];
  const values: number[] = [];
  for (const t of text)
    for (const token of t.match(NUMBER) ?? []) {
      const n = numberValue(token);
      if (n !== undefined) values.push(n);
    }
  for (const f of input.state.facts)
    if (!['discarded', 'superseded'].includes(f.status) && typeof f.value === 'number')
      values.push(f.field.endsWith('Cents') ? f.value / 100 : f.value);
  for (const g of input.state.goals) if (g.targetCents !== null) values.push(g.targetCents / 100);
  const summary = intakeSummary(input.state);
  for (const n of [summary.runway, summary.funded])
    if (n !== null) values.push(n, Number(n.toFixed(1)));
  return values;
}

const ADVICE_SENTENCE = /\bguarantee/i;
const NEGATION = /\b(?:no|not|never|cannot|can't|isn't|aren't|without)\b/i;
export type ProseAdjustment =
  | 'ungrounded_number'
  | 'embedded_question'
  | 'guarantee_claim'
  | 'repeated_question'
  | 'question_replaced';

/** Keeps sentences that are free of ungrounded numbers, extra questions and guarantees. */
export function boundProse(
  text: string,
  grounded: number[],
  adjustments: Set<ProseAdjustment>,
): string {
  const sentences = text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [];
  return sentences
    .filter((s) => {
      const problem: ProseAdjustment | null = /\?/.test(s)
        ? 'embedded_question'
        : ADVICE_SENTENCE.test(s) && !NEGATION.test(s)
          ? 'guarantee_claim'
          : (s.match(NUMBER) ?? []).some((token) => {
                const n = numberValue(token);
                return n === undefined || !grounded.some((g) => same(g, n));
              })
            ? 'ungrounded_number'
            : null;
      if (problem) adjustments.add(problem);
      return problem === null;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The one deterministic figure worth repeating in a current-finances answer. */
export function runwayLine(input: IntakeRequest): string {
  const { runway } = intakeSummary(input.state);
  return runway === null
    ? ''
    : `From the notes you confirmed, emergency cash covers about ${runway.toFixed(1)} months of necessities, other must-pay bills and half of meals out and fun.`;
}
