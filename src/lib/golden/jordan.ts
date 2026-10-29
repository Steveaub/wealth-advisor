import {
  seedFictionalFact,
  type FactField,
  type FinancialFact,
  type Period,
} from '@/lib/profile/facts';
import { goalSchema, type Goal } from '@/lib/profile/goals';

/**
 * Golden fictional scenario (spec §2): Jordan's home purchase. Inputs and expected engine values
 * are the acceptance fixtures for every track; change them only together with the spec.
 * All money in integer cents.
 */
export const JORDAN_SEEDED_AT = new Date('2026-11-01T12:00:00Z');
/** Plan month 1 = November 2026, so the 36-month home target is October 2029. */
export const JORDAN_PLAN_START = '2026-11';

type Input = { field: FactField; value: number | string; period?: Period };
export const JORDAN_INPUTS: readonly Input[] = [
  { field: 'takeHomeIncome', value: 850_000, period: 'monthly' },
  { field: 'essentialSpending', value: 400_000, period: 'monthly' },
  { field: 'committedSpending', value: 50_000, period: 'monthly' },
  { field: 'diningEntertainmentSpending', value: 100_000, period: 'monthly' },
  { field: 'discretionaryTravelSpending', value: 70_000, period: 'monthly' },
  { field: 'emergencySavings', value: 1_200_000 },
  { field: 'eligibleInvestments', value: 9_000_000 },
  { field: 'savingsContribution', value: 150_000, period: 'monthly' },
  { field: 'desiredLifestyleSpending', value: 10_000_000, period: 'annual' },
  { field: 'debtBalance', value: 1_800_000 },
  { field: 'debtPayment', value: 50_000, period: 'monthly' },
  { field: 'debtPaymentTreatment', value: 'included' },
  // debtInterestRate deliberately absent: unknown, never treated as low.
];

/** The eight Quick-numbers fields, in card order (spec §2.4 S1). */
export const QUICK_NUMBERS: readonly FactField[] = [
  'takeHomeIncome',
  'essentialSpending',
  'committedSpending',
  'diningEntertainmentSpending',
  'discretionaryTravelSpending',
  'emergencySavings',
  'eligibleInvestments',
  'savingsContribution',
];

export function jordanLedger(now: Date = JORDAN_SEEDED_AT): FinancialFact[] {
  return JORDAN_INPUTS.reduce<FinancialFact[]>(
    (ledger, input) =>
      seedFictionalFact(
        ledger,
        { id: `golden:jordan:${input.field}`, estimated: false, ref: 'golden:jordan', ...input },
        now,
      ),
    [],
  );
}

export function jordanHomeGoal(now: Date = JORDAN_SEEDED_AT): Goal {
  return goalSchema.parse({
    id: 'golden:jordan:home',
    kind: 'home',
    name: 'Home',
    targetCents: 6_000_000,
    savedCents: 1_500_000,
    targetMonth: '2029-10',
    priority: 1,
    home: { currentHousingCents: 220_000, ownerHousingCents: 310_000 },
    status: 'confirmed',
    proposedBy: 'fixture',
    recordedAt: now.toISOString(),
    confirmedAt: now.toISOString(),
  });
}

/** Spec §2.2. Runway and funded months are displayed to one decimal. */
export const JORDAN_EXPECTED = {
  today: {
    spendingCents: 620_000,
    roomCents: 230_000,
    setAsideCents: 150_000,
    unassignedRoomCents: 80_000,
  },
  todayWithoutTravel: { roomBeforeMissingCents: 300_000 },
  safety: {
    monthlyEmergencyBudgetCents: 500_000,
    runwayMonths: 2.4,
    reserveTargetCents: 3_000_000,
    shortfallCents: 1_800_000,
  },
  freedom: { modeledAnnualFundingCents: 360_000, fundedMonthsDisplayed: '0.4' },
  afterPurchase: {
    necessitiesCents: 490_000,
    monthlyEmergencyBudgetCents: 590_000,
    reserveTargetCents: 3_540_000,
    roomCents: 140_000,
    roomWithTravelCutCents: 190_000,
  },
  afterOneReportedContribution: { emergencySavingsCents: 1_400_000, runwayMonths: 2.8 },
  postPurchaseDining: [
    {
      fraction: 0,
      budgetCents: 540_000,
      targetCents: 3_240_000,
      topUpCents: 240_000,
      runway: '5.6',
    },
    {
      fraction: 0.5,
      budgetCents: 590_000,
      targetCents: 3_540_000,
      topUpCents: 540_000,
      runway: '5.1',
    },
    {
      fraction: 1,
      budgetCents: 640_000,
      targetCents: 3_840_000,
      topUpCents: 840_000,
      runway: '4.7',
    },
  ],
  separateDebtPaymentBudgetCents: 635_000,
} as const;

/** Spec §2.3. Month 1 is the first plan month; purchase at the end of the home month. */
export const JORDAN_SCENARIOS = {
  A: {
    monthlyCents: 150_000,
    reserveMonth: 12,
    homeMonth: 42,
    finalHomeCents: 150_000,
    unallocatedCents: 0,
    contributedCents: 6_300_000,
    toReserveCents: 1_800_000,
    toHomeCents: 4_500_000,
    reserveAtPurchaseCents: 3_000_000,
    runwayAfter: '5.1',
    topUpCents: 540_000,
    roomAfterCents: 140_000,
    topUpMonths: { from: 43, through: 46 },
  },
  B: {
    monthlyCents: 150_000,
    reserveMonth: null,
    homeMonth: 30,
    finalHomeCents: 150_000,
    unallocatedCents: 0,
    contributedCents: 4_500_000,
    toReserveCents: 0,
    toHomeCents: 4_500_000,
    reserveAtPurchaseCents: 1_200_000,
    runwayAfter: '2.0',
    topUpCents: 2_340_000,
    roomAfterCents: 140_000,
    topUpMonths: { from: 31, through: 47 },
  },
  C: {
    monthlyCents: 200_000,
    reserveMonth: 9,
    homeMonth: 32,
    finalHomeCents: 100_000,
    unallocatedCents: 100_000,
    contributedCents: 6_400_000,
    toReserveCents: 1_800_000,
    toHomeCents: 4_500_000,
    reserveAtPurchaseCents: 3_000_000,
    runwayAfter: '5.1',
    topUpCents: 540_000,
    roomAfterCents: 190_000,
    topUpMonths: { from: 33, through: 35 },
    travelCut: { deltaCents: -50_000, fromMonth: 1, throughMonth: 35 },
  },
  D: {
    monthlyCents: 150_000,
    homeTargetCents: 5_000_000,
    reserveMonth: 12,
    homeMonth: 36,
    finalHomeCents: 50_000,
    unallocatedCents: 100_000,
    contributedCents: 5_400_000,
    toReserveCents: 1_800_000,
    toHomeCents: 3_500_000,
    reserveAtPurchaseCents: 3_000_000,
    runwayAfter: '5.1',
    topUpCents: 540_000,
    roomAfterCents: 140_000,
    topUpMonths: { from: 37, through: 40 },
  },
} as const;

/** Spec §2.3 travel-cut sensitivity for scenario C. */
export const JORDAN_C_SENSITIVITY = [
  { restoredFromMonth: 36, homeMonth: 32, topUpDoneMonth: 35 },
  { restoredFromMonth: 33, homeMonth: 32, topUpDoneMonth: 36 },
  { restoredFromMonth: 10, homeMonth: 39, topUpDoneMonth: 43 },
  { restoredFromMonth: 1, homeMonth: 42, topUpDoneMonth: 46 },
] as const;
