import { describe, expect, it } from 'vitest';
import { initialProfile, picture, propose } from './model';
describe('prototype confirmation and allocations', () => {
  it('proposes without mutation and uses existing freedom math', () => {
    const next = propose(initialProfile, 'annualDesiredSpendingCents', '50000');
    expect(initialProfile.annualDesiredSpendingCents).toBe(10000000);
    expect(picture(next, 'split', false).dashboard.desired.fundedMonthsPerYear).toBeCloseTo(4);
  });
  it('conserves income including unallocated amounts', () => {
    for (const plan of ['reserve-first', 'split', 'invest-first']) {
      const p = picture(initialProfile, plan, false);
      expect(
        initialProfile.monthlyEssentialsCents +
          initialProfile.monthlyDiningEntertainmentCents +
          p.scenario.reserveContributionCents +
          p.scenario.investmentContributionCents +
          p.unallocated,
      ).toBe(initialProfile.monthlyIncomeCents);
    }
  });
  it('redirects future contributions without changing confirmed cash', () => {
    const p = picture(initialProfile, 'reserve-first', true);
    expect(p.scenario.reserveContributionCents).toBe(0);
    expect(p.scenario.investmentContributionCents).toBe(initialProfile.monthlySavingsCents);
    expect(initialProfile.emergencySavingsCents).toBe(3000000);
  });
  it('reduces draft contributions to capacity and exposes spending deficit', () => {
    const next = propose(initialProfile, 'monthlyIncomeCents', '1000');
    expect(next.monthlySavingsCents).toBe(0);
    expect(picture(next, 'split', false).deficit).toBe(450000);
  });
  it('rejects invalid numbers and denominators', () => {
    for (const raw of ['', '-1', 'Infinity', '1e6', '100000001'])
      expect(() => propose(initialProfile, 'monthlyIncomeCents', raw)).toThrow();
    expect(() => propose(initialProfile, 'monthlyEssentialsCents', '0')).toThrow();
    expect(() => propose(initialProfile, 'emergencyTargetMonths', '121')).toThrow();
  });
});
