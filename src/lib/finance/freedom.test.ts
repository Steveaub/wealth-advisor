import { describe, expect, it } from 'vitest';
import { financialProfileSchema } from './contracts';
import { calculateFreedom, projectSpending } from './freedom';
import { DEMO_PROFILES } from './profiles';
const profile = { ...DEMO_PROFILES[0] };
const freedom = {
  annualSpendingCents: 10000000,
  eligibleInvestmentsCents: 250000000,
  withdrawalRate: 0.04,
};
describe('freedom financial rules', () => {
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
  it('keeps ratios unrounded even when cents display rounds', () => {
    const result = calculateFreedom({
      annualSpendingCents: 100,
      eligibleInvestmentsCents: 1,
      withdrawalRate: 0.04,
    });
    expect(result.modeledAnnualFundingCents).toBe(0);
    expect(result.fundedMonthsPerYear).toBeCloseTo(0.0048);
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
});
