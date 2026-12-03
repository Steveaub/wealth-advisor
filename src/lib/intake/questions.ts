import type { Field } from './contracts';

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

/** The home's cost, asked once the money figures are known (scripted home walkthrough). */
export const HOME_TARGET_QUESTION = 'How much will the down payment and closing costs come to?';
