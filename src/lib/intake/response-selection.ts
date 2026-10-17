import { confirmed, type IntakeRequest } from './contracts';
import { intakeSummary } from './finance';

// Topic preferences affect conversation only, never the confirmed financial profile.
export function currentFinancesRequested(input: IntakeRequest): boolean {
  const messages = [
    ...input.history.filter((t) => t.role === 'user').map((t) => t.text),
    input.message,
  ];
  let current = false;
  for (const text of messages) {
    if (
      /\b(?:resume|return to|back to|focus on|talk about|discuss)\s+(?:my |our |the )?(?:retirement|home|house|education|travel|vehicle|emergency)|(?:what|how).*emergency.*\?|retirement (?:spending|lifestyle).*month/i.test(
        text,
      )
    )
      current = false;
    if (
      /current financial (?:situation|picture)|managing (?:our|my) money|how (?:are we|am I) doing financially/i.test(
        text,
      ) ||
      /before (?:we |you )?(?:talk about|discuss).*retirement/i.test(text)
    )
      current = true;
  }
  return current;
}

export function currentFinancesReply(input: IntakeRequest): string {
  const c = confirmed(input.state);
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
  parts.push(
    'Credit card debt may be costly; the balance alone does not tell us how urgent it is. Before suggesting changes, I need credit card interest rates, minimum payments and repayment obligations, cash needed soon, and existing savings commitments.',
  );
  const question =
    c.debtRatePercent === undefined
      ? 'What interest rates apply to your credit cards?'
      : c.monthlyCommittedCents === undefined
        ? 'What minimum debt payments and other must-pay bills are not already counted?'
        : c.monthlySavingsCents === undefined
          ? 'How much are you already committed to saving each month?'
          : 'What upcoming costs will you need cash for?';
  return [...parts, question].join(' ');
}
