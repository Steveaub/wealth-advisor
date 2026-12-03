import type { Field, IntakeRequest, IntakeState } from './contracts';

/** The advisor's one question for each figure (client-safe: the scripted advisor uses them). */
export const questions: Record<Field | 'goals', string> = {
  householdNote: 'Who shares your finances or relies on your income?',
  dependents: 'How many people rely on your income?',
  incomeType: 'Does your income stay fairly steady, or does it change month to month?',
  monthlyIncomeCents: 'About how much does your household take home each month, after tax?',
  monthlyEssentialsCents:
    'About how much goes to necessities each month, such as housing, groceries and necessary travel?',
  monthlyCommittedCents:
    'What other must-pay bills, including minimum debt payments, are not in that amount?',
  monthlyDiningEntertainmentCents: 'About how much goes to meals out and fun each month?',
  monthlyDiscretionaryTravelCents: 'How much do you set aside for optional travel each month?',
  monthlySavingsCents: 'How much do you usually set aside each month?',
  emergencySavingsCents: 'How much cash is set aside just for emergencies?',
  eligibleInvestmentsCents:
    'How much is invested and usable for your future, separate from emergency cash?',
  debtCents:
    'What debts would you like us to account for, including a zero balance if there are none?',
  debtRatePercent: 'What interest rate applies to that debt?',
  monthlyDebtPaymentCents: 'How much are you paying toward that debt each month?',
  debtPaymentTreatment: 'Is that debt payment already included in your other bills?',
  monthlyRetirementSpendingCents:
    'What monthly lifestyle spending would you like retirement to cover, in today’s dollars?',
  retirementAge: 'At what age would you like work to become optional?',
  emergencyTargetMonths: 'How many months of backup cash would feel right for your household?',
  goals: 'What would you like your money to help you do?',
};

/**
 * The bills question once a debt payment is on record outside the bills (Codex review of
 * 88b269f). The usual question asks for bills "including minimum debt payments", which invites
 * the same payment a second time; this one leaves it out, so a short answer is another bill.
 */
export const BILLS_BESIDE_DEBT_PAYMENT =
  'What other must-pay bills do you have each month, not counting the debt payment you already gave me?';

/** The question the advisor asks for a field, given what is already on record. */
export function questionTemplate(field: Field | 'goals', state: IntakeState): string {
  const live = state.facts.filter((f) => !['discarded', 'superseded'].includes(f.status));
  const payment = live.some((f) => f.field === 'monthlyDebtPaymentCents');
  const treatment = live.filter((f) => f.field === 'debtPaymentTreatment').at(-1)?.value;
  return field === 'monthlyCommittedCents' && payment && treatment === 'separate'
    ? BILLS_BESIDE_DEBT_PAYMENT
    : questions[field];
}

/** The home's cost, asked once the money figures are known (scripted home walkthrough). */
export const HOME_TARGET_QUESTION = 'How much will the down payment and closing costs come to?';

/**
 * The review of today's finances asks these instead of the intake questions. Each one asks for
 * one field, so a short answer to it is read against that field like any template.
 */
export const reviewQuestions = {
  debtRatePercent: 'What interest rates apply to your credit cards?',
  monthlyCommittedCents:
    'What minimum debt payments and other must-pay bills are not already counted?',
  monthlySavingsCents: 'How much are you already committed to saving each month?',
} satisfies Partial<Record<Field, string>>;
/** The review's last question selects no field: it asks about costs, not one figure. */
export const UPCOMING_COSTS_QUESTION = 'What upcoming costs will you need cash for?';

/**
 * The field the advisor's last question selected, by that field's exact template, or null
 * (PR #65). The app only ever asks its own templates, so the template in the history carries
 * the selected field into the next turn without new state: a short answer ("$500.") is read
 * against it and nothing else. A question that is not a template (a clarification, an older
 * free-text question) selects no field. The last template in the turn wins.
 */
export function askedField(input: Pick<IntakeRequest, 'history'>): Field | null {
  const asked = input.history.filter((t) => t.role === 'model').at(-1)?.text ?? '';
  let best: { field: Field; at: number } | null = null;
  const asking = [
    ...Object.entries(questions),
    ...Object.entries(reviewQuestions),
    ['monthlyCommittedCents', BILLS_BESIDE_DEBT_PAYMENT],
  ];
  for (const [field, text] of asking as [Field | 'goals', string][]) {
    const at = asked.lastIndexOf(text);
    if (field !== 'goals' && at >= 0 && (!best || at > best.at)) best = { field, at };
  }
  return best?.field ?? null;
}
