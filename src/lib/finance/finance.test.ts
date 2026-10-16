import { describe, expect, it } from 'vitest';
import {
  calculateDashboard,
  calculateEmergency,
  calculateFreedom,
  compareReserveScenarios,
  DEMO_PROFILES,
  financialProfileSchema,
  projectSpending,
} from './index';
const profile = { ...DEMO_PROFILES[0] };
const freedom = {
  annualSpendingCents: 10000000,
  eligibleInvestmentsCents: 250000000,
  withdrawalRate: 0.04,
};
describe('FINANCIAL_RULES A: recurring portfolio funding', () => {
  it('matches $100k / $2.5m golden case', () => {
    expect(calculateFreedom(freedom)).toMatchObject({
      fundedMonthsPerYear: 12,
      cappedFundedMonthsPerYear: 12,
      targetPortfolioCents: 250000000,
      fundingGapCents: 0,
      modeledAnnualFundingCents: 10000000,
    });
  });
  it('matches $416,666.67 approximately two recurring months, not depletion time', () => {
    expect(
      calculateFreedom({ ...freedom, eligibleInvestmentsCents: 41666667 }).fundedMonthsPerYear,
    ).toBeCloseTo(2, 7);
  });
  it('zero investments has zero funding and meaningful gap', () => {
    expect(calculateFreedom({ ...freedom, eligibleInvestmentsCents: 0 })).toMatchObject({
      fundedMonthsPerYear: 0,
      fundingGapCents: 250000000,
    });
  });
  it('retains uncapped figures above target', () => {
    expect(calculateFreedom({ ...freedom, eligibleInvestmentsCents: 500000000 })).toMatchObject({
      fundedMonthsPerYear: 24,
      cappedFundedMonthsPerYear: 12,
      fundingGapCents: 0,
    });
  });
  it('does not add designated emergency savings to portfolio', () => {
    expect(calculateDashboard({ ...profile, emergencySavingsCents: 900000000 }).desired).toEqual(
      calculateDashboard(profile).desired,
    );
  });
  it('keeps ratios unrounded even when cents display rounds', () => {
    const result = calculateFreedom({
      annualSpendingCents: 100,
      eligibleInvestmentsCents: 1,
      withdrawalRate: 0.04,
    });
    expect(result.modeledAnnualFundingCents).toBe(0);
    expect(result.fundedMonthsPerYear).toBeCloseTo(0.0048);
  });
});
describe('FINANCIAL_RULES B: emergency cash runway', () => {
  it('matches essentials 4k, committed 500, dining 1k, cash 30k golden case', () => {
    expect(calculateEmergency({ ...profile, emergencySavingsCents: 3000000 })).toMatchObject({
      monthlyEmergencyBudgetCents: 500000,
      emergencyRunwayMonths: 6,
      reserveTargetCents: 3000000,
      shortfallCents: 0,
      refillMonths: 0,
    });
  });
  it('excludes discretionary travel only', () => {
    expect(calculateEmergency({ ...profile, monthlyDiscretionaryTravelCents: 99999999 })).toEqual(
      calculateEmergency(profile),
    );
    expect(
      calculateEmergency({ ...profile, monthlyCommittedCents: 150000 }).monthlyEmergencyBudgetCents,
    ).toBe(600000);
  });
  it('supports zero and full retained dining fraction', () => {
    expect(
      calculateEmergency({ ...profile, retainedDiningFraction: 0 }).monthlyEmergencyBudgetCents,
    ).toBe(450000);
    expect(
      calculateEmergency({ ...profile, retainedDiningFraction: 1 }).monthlyEmergencyBudgetCents,
    ).toBe(550000);
  });
  it('never promises refill with zero surplus', () => {
    expect(
      calculateEmergency({ ...profile, emergencySavingsCents: 0, monthlySavingsCents: 0 }),
    ).toMatchObject({ emergencyRunwayMonths: 0, refillMonths: null });
  });
  it('rounds refill duration up to complete months', () => {
    expect(
      calculateEmergency({ ...profile, emergencySavingsCents: 2999999, monthlySavingsCents: 100 }),
    ).toMatchObject({ refillMonths: 1 });
  });
  it('reports excess after target reduction without changing assets', () => {
    const p = { ...profile, emergencyTargetMonths: 6, emergencySavingsCents: 6000000 };
    expect(calculateEmergency(p)).toMatchObject({ excessCents: 3000000, refillMonths: 0 });
    expect(p.emergencySavingsCents).toBe(6000000);
  });
});
describe('contribution and lifestyle scenarios', () => {
  it('shows reserve-first, split and investing alternatives without moving funds', () => {
    const before = structuredClone(profile);
    const scenarios = compareReserveScenarios(profile);
    expect(scenarios.map((s) => s.refillMonths)).toEqual([12, 24, null]);
    for (const scenario of scenarios)
      expect(scenario.reserveContributionCents + scenario.investmentContributionCents).toBe(
        profile.monthlySavingsCents,
      );
    expect(profile).toEqual(before);
  });
  it('earmarks known upcoming costs before reserve replenishment', () => {
    const scenarios = compareReserveScenarios({ ...profile, upcomingCommitmentsCents: 200000 });
    expect(scenarios[0]).toMatchObject({
      earmarkMonths: 2,
      refillMonthsAfterEarmark: 12,
      refillMonths: 14,
    });
    const withUpcoming = { ...profile, upcomingCommitmentsCents: 200000 };
    expect(calculateEmergency(withUpcoming)).toEqual(calculateEmergency(profile));
  });
  it('zero surplus with upcoming costs has no promise of completion', () => {
    expect(
      compareReserveScenarios({
        ...profile,
        upcomingCommitmentsCents: 1,
        monthlySavingsCents: 0,
      })[0].refillMonths,
    ).toBeNull();
  });
  it('a full reserve requires no refill even when investing all surplus', () => {
    for (const scenario of compareReserveScenarios({
      ...profile,
      emergencySavingsCents: 3000000,
    })) {
      expect(scenario.refillMonths).toBe(0);
      expect(scenario.reserveContributionCents).toBe(0);
      expect(scenario.investmentContributionCents).toBe(profile.monthlySavingsCents);
    }
  });
  it('reports an already funded reserve immediately while upcoming costs remain separately earmarked', () => {
    for (const scenario of compareReserveScenarios({
      ...profile,
      emergencySavingsCents: 3000000,
      upcomingCommitmentsCents: 300000,
    })) {
      expect(scenario.refillMonths).toBe(0);
      expect(scenario.earmarkMonths).toBe(2);
      expect(scenario.reserveContributionCents).toBe(0);
    }
    const unfundable = compareReserveScenarios({
      ...profile,
      emergencySavingsCents: 3000000,
      upcomingCommitmentsCents: 300000,
      monthlySavingsCents: 0,
    })[0];
    expect(unfundable.refillMonths).toBe(0);
    expect(unfundable.earmarkMonths).toBeNull();
  });
  it('conserves an odd cent surplus across split allocations without fractional money', () => {
    const scenario = compareReserveScenarios({ ...profile, monthlySavingsCents: 1 })[1];
    expect(scenario.reserveContributionCents).toBe(1);
    expect(scenario.investmentContributionCents).toBe(0);
  });
  it('keeps fractional emergency budget ratios precise and rounds monetary display only', () => {
    const result = calculateEmergency({
      ...profile,
      monthlyEssentialsCents: 1,
      monthlyCommittedCents: 0,
      monthlyDiningEntertainmentCents: 1,
      retainedDiningFraction: 0.5,
      emergencySavingsCents: 9,
      emergencyTargetMonths: 6,
    });
    expect(result.monthlyEmergencyBudgetCents).toBe(2);
    expect(result.reserveTargetCents).toBe(9);
    expect(result.emergencyRunwayMonths).toBe(6);
  });
  it('flags inconsistent surplus without silently treating it as verified cash flow', () => {
    const result = calculateDashboard({ ...profile, monthlyIncomeCents: 1 });
    expect(result.cashflowWarnings[0]).toContain('required debt payments');
    expect(result.scenarios[0].warnings).toHaveLength(1);
  });
  it('labels annualized steady-state contributions rather than a first-year forecast', () => {
    const scenario = compareReserveScenarios({ ...profile, upcomingCommitmentsCents: 300000 })[1];
    expect(scenario.annualizedSteadyStateInvestmentContributionsCents).toBe(900000);
    expect(scenario.assumptions).toContain('not a first-year projection');
  });
  it('uses annual inflation and lifestyle growth as separate compound assumptions', () => {
    expect(
      projectSpending({
        annualSpendingCents: 10000000,
        years: 2,
        inflationRate: 0.03,
        lifestyleGrowthRate: 0.02,
      }).projectedAnnualSpendingCents,
    ).toBe(11037604);
    expect(
      projectSpending({
        annualSpendingCents: 10000000,
        years: 0,
        inflationRate: 0.03,
        lifestyleGrowthRate: 0.02,
      }).projectedAnnualSpendingCents,
    ).toBe(10000000);
  });
  it('makes no distressed-mode diagnosis from variable income', () => {
    const result = calculateDashboard({
      ...profile,
      incomeType: 'variable',
      monthlyIncomeCents: 1,
    });
    expect(result.desired).toEqual(
      calculateDashboard({ ...profile, incomeType: 'variable', monthlyIncomeCents: 1000000 })
        .desired,
    );
    expect(result.cashflowWarnings).toHaveLength(1);
    expect(result).not.toHaveProperty('distressed');
  });
});
describe('validation and numeric safety', () => {
  it.each([0, -1, NaN, Infinity, 1.5])('rejects invalid annual spending %s', (value) => {
    expect(() => calculateFreedom({ ...freedom, annualSpendingCents: value })).toThrow();
  });
  it.each([0, -0.1, NaN, Infinity, 1.01])('rejects invalid withdrawal rate %s', (value) => {
    expect(() => calculateFreedom({ ...freedom, withdrawalRate: value })).toThrow();
  });
  it('rejects negative or fractional money, absent inputs and unsafe cents', () => {
    expect(
      financialProfileSchema.safeParse({ ...profile, eligibleInvestmentsCents: -1 }).success,
    ).toBe(false);
    expect(financialProfileSchema.safeParse({ ...profile, monthlySavingsCents: 1.5 }).success).toBe(
      false,
    );
    expect(
      financialProfileSchema.safeParse({
        ...profile,
        monthlySavingsCents: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
    expect(financialProfileSchema.safeParse({}).success).toBe(false);
  });
  it('rejects zero essentials and out-of-range reserve settings', () => {
    for (const overrides of [
      { monthlyEssentialsCents: 0 },
      { retainedDiningFraction: 1.1 },
      { emergencyTargetMonths: 0 },
    ])
      expect(() => calculateEmergency({ ...profile, ...overrides })).toThrow();
  });
  it('rejects overflow instead of returning Infinity or unsafe cents', () => {
    expect(() => calculateFreedom({ ...freedom, withdrawalRate: 1e-100 })).toThrow(RangeError);
    expect(() =>
      calculateEmergency({ ...profile, monthlyEssentialsCents: Number.MAX_SAFE_INTEGER }),
    ).toThrow(RangeError);
    expect(() =>
      projectSpending({
        annualSpendingCents: Number.MAX_SAFE_INTEGER,
        years: 100,
        inflationRate: 1,
        lifestyleGrowthRate: 1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      compareReserveScenarios({ ...profile, monthlySavingsCents: Number.MAX_SAFE_INTEGER }),
    ).toThrow(RangeError);
  });
  it('validates all seeded personas and produces finite meaningful dashboard output', () => {
    expect(DEMO_PROFILES).toHaveLength(3);
    for (const p of DEMO_PROFILES) {
      expect(financialProfileSchema.safeParse(p).success).toBe(true);
      const d = calculateDashboard(p);
      expect(d.desired.fundedMonthsPerYear).toBeGreaterThanOrEqual(0);
      expect(d.emergency.emergencyRunwayMonths).toBeGreaterThanOrEqual(0);
      expect(d.desired.assumptions.join(' ')).toContain('sequence-of-returns');
    }
  });
});
