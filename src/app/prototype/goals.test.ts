import { describe, expect, it } from 'vitest';
import { initialProfile, capacity } from './model';
import { amount, recommend, allocationTotal, validateAllocation, goalDuration } from './goals';
const goals = [
  { name: 'Travel', target: 500000, saved: 100000 },
  { name: 'Home', target: 4000000, saved: 0 },
];
describe('prototype competing goals', () => {
  it('uses reserve scenarios before assigning the remainder to goals in stated order', () => {
    const a = recommend(initialProfile, 'split', false, goals);
    expect(a.reserve).toBe(100000);
    expect(a.goals).toEqual([100000, 0]);
    expect(a.investments).toBe(0);
    expect(allocationTotal(a)).toBe(initialProfile.monthlySavingsCents);
  });
  it('frees future reserve contributions at target without mutating balances', () => {
    const a = recommend(initialProfile, 'reserve-first', true, goals);
    expect(a.reserve).toBe(0);
    expect(a.goals[0]).toBe(200000);
    expect(initialProfile.emergencySavingsCents).toBe(3000000);
  });
  it('handles completed goals and explicit unallocated amounts', () => {
    const a = recommend(initialProfile, 'invest-first', false, [
      { name: 'Done', target: 10000, saved: 10000 },
    ]);
    expect(a.goals).toEqual([0]);
    expect(a.investments).toBe(200000);
    expect(capacity(initialProfile) - allocationTotal(a)).toBe(100000);
    expect(goalDuration(goals[0], 100000)).toBe(4);
    expect(goalDuration(goals[0], 0)).toBeNull();
  });
  it('rejects over-allocation, negative and nonfinite amounts', () => {
    for (const a of [
      { reserve: 200001, investments: 0, goals: [] },
      { reserve: -1, investments: 0, goals: [] },
      { reserve: NaN, investments: 0, goals: [] },
    ])
      expect(() => validateAllocation(a, initialProfile)).toThrow();
    for (const n of ['', '-1', '1e4', 'NaN', '100000001']) expect(() => amount(n)).toThrow();
  });
});
