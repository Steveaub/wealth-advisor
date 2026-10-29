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
  // Only the deterministic cashflow status may support a spending-versus-income statement.
  const { cashflow } = summary;
  if (cashflow.status === 'within')
    parts.push(
      'Reported spending does not exceed take-home income, but that alone does not show money is free to spend: savings commitments and upcoming costs still matter.',
    );
  else if (cashflow.status === 'exceeds')
    parts.push(
      'Reported spending exceeds take-home income. That is a concern to check before deciding how much to save or invest.',
    );
  else if (cashflow.missing.includes('debtPaymentTreatment'))
    parts.push(
      'I cannot yet judge whether spending fits your income: I need to know whether your debt payment is already included in your other bills, because counting it separately could change the answer.',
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

/** The one deterministic figure worth repeating in a current-finances answer. */
export function runwayLine(input: IntakeRequest): string {
  const { runway } = intakeSummary(input.state);
  return runway === null
    ? ''
    : `From the notes you confirmed, emergency cash covers about ${runway.toFixed(1)} months of necessities, other must-pay bills and half of meals out and fun.`;
}
