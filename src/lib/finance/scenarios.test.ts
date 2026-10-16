import { describe, expect, it } from 'vitest';
import { financialProfileSchema } from './contracts';
import { calculateFreedom, projectSpending } from './freedom';
import { calculateEmergency } from './emergency';
import { compareReserveScenarios } from './scenarios';
import { calculateDashboard } from './dashboard';
import { DEMO_PROFILES } from './profiles';
const profile = { ...DEMO_PROFILES[0] };
const freedom = {
  annualSpendingCents: 10000000,
  eligibleInvestmentsCents: 250000000,
  withdrawalRate: 0.04,
};
describe('scenarios financial rules', () => {
  it('does not add designated emergency savings to portfolio', () => {
    expect(calculateDashboard({ ...profile, emergencySavingsCents: 900000000 }).desired).toEqual(
      calculateDashboard(profile).desired,
    );
  });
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
