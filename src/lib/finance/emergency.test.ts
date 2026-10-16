import { describe, expect, it } from 'vitest';
import { calculateEmergency } from './emergency';
import { DEMO_PROFILES } from './profiles';
const profile = { ...DEMO_PROFILES[0] };
describe('emergency financial rules', () => {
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
  it('rejects zero essentials and out-of-range reserve settings', () => {
    for (const overrides of [
      { monthlyEssentialsCents: 0 },
      { retainedDiningFraction: 1.1 },
      { emergencyTargetMonths: 0 },
    ])
      expect(() => calculateEmergency({ ...profile, ...overrides })).toThrow();
  });
});
