import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { engineSnapshot } from '@/lib/finance/snapshot';
import {
  JORDAN_EXPECTED,
  JORDAN_INPUTS,
  JORDAN_PLAN_START,
  QUICK_NUMBERS,
  jordanHomeGoal,
  jordanLedger,
} from '@/lib/golden/jordan';
import {
  confirmFact,
  proposeFact,
  recordManualEntry,
  type FactField,
  type FinancialFact,
} from '@/lib/profile/facts';
import { toPlanningInputs } from '@/lib/profile/planning';
import { resolveFacts } from '@/lib/profile/resolve';

const now = new Date('2026-11-01T12:00:00Z');
const plan = (ledger: FinancialFact[]) =>
  toPlanningInputs(resolveFacts(ledger), [jordanHomeGoal()], DEFAULT_ASSUMPTIONS, {
    planStart: JORDAN_PLAN_START,
  });
const snap = (ledger: FinancialFact[]) => engineSnapshot(plan(ledger));
const without = (...fields: FactField[]) => jordanLedger().filter((f) => !fields.includes(f.field));
const one = (x: number) => x.toFixed(1);

describe('Jordan golden values (spec §2.2)', () => {
  it('Today: spending, room and unassigned room', () => {
    const { today } = snap(jordanLedger());
    expect(today.status).toBe('complete');
    expect(today).toMatchObject(JORDAN_EXPECTED.today);
    expect(today.setAsideExceedsRoom).toBe(false);
  });

  it('Safety: budget, runway, target and gap', () => {
    const { safety } = snap(jordanLedger());
    expect(safety.status).toBe('ready');
    if (safety.status !== 'ready') return;
    const e = JORDAN_EXPECTED.safety;
    expect(safety.input.monthlyEmergencyBudgetCents).toBe(e.monthlyEmergencyBudgetCents);
    expect(one(safety.input.emergencyRunwayMonths)).toBe(one(e.runwayMonths));
    expect(safety.input.reserveTargetCents).toBe(e.reserveTargetCents);
    expect(safety.input.shortfallCents).toBe(e.shortfallCents);
  });

  it('Freedom: 0.4 of 12 funded months at $100,000', () => {
    const { freedom } = snap(jordanLedger());
    expect(freedom.status).toBe('ready');
    if (freedom.status !== 'ready') return;
    expect(freedom.input.modeledAnnualFundingCents).toBe(
      JORDAN_EXPECTED.freedom.modeledAnnualFundingCents,
    );
    expect(one(freedom.input.fundedMonthsPerYear)).toBe(
      JORDAN_EXPECTED.freedom.fundedMonthsDisplayed,
    );
  });

  it('traces name fact ids, provenance, assumptions and versions', () => {
    const t = snap(jordanLedger()).traces;
    expect(t['safety.runway'].factIds).toContain('golden:jordan:emergencySavings');
    expect(t['safety.runway'].assumptionsVersion).toBe(DEFAULT_ASSUMPTIONS.version);
    expect(t['safety.runway'].assumptionsUsed.join(' ')).toMatch(/50%/);
    expect(t['today.room'].factIds).toContain('golden:jordan:discretionaryTravelSpending');
    expect(t['freedom.funded'].method).toMatch(/withdrawal rate/);
    expect(t['safety.runway'].provenance).toEqual(['stated']);
  });
});

describe('missing is never zero (spec §8 step 2)', () => {
  it('missing travel makes Today preliminary with room before travel', () => {
    const { today } = snap(without('discretionaryTravelSpending'));
    expect(today.status).toBe('preliminary');
    expect(today.missing).toEqual(['travel']);
    expect(today.roomBeforeMissingCents).toBe(
      JORDAN_EXPECTED.todayWithoutTravel.roomBeforeMissingCents,
    );
    expect(today.roomCents).toBeNull();
    expect(today.unassignedRoomCents).toBeNull();
  });

  it('missing necessities blocks Today and Safety', () => {
    const s = snap(without('essentialSpending'));
    expect(s.today.status).toBe('blocked');
    expect(s.safety).toMatchObject({ status: 'blocked', missing: ['essentialSpending'] });
  });

  it('missing set-aside leaves it null; Today stays complete', () => {
    const inputs = plan(without('savingsContribution'));
    expect(inputs.setAsideCents).toBeNull();
    const { today } = engineSnapshot(inputs);
    expect(today.status).toBe('complete');
    expect(today.unassignedRoomCents).toBeNull();
  });

  it('missing desired lifestyle blocks Freedom', () => {
    expect(snap(without('desiredLifestyleSpending')).freedom).toMatchObject({
      status: 'blocked',
      missing: ['desiredLifestyleSpending'],
    });
  });

  it('a debt payment with unknown treatment blocks Safety and leaves Today preliminary', () => {
    const s = snap(without('debtPaymentTreatment'));
    expect(s.safety).toMatchObject({ status: 'blocked', missing: ['debtPaymentTreatment'] });
    expect(s.today.status).toBe('preliminary');
    expect(s.today.missing).toEqual(['separateDebtPayments']);
  });

  it('an unknown debt rate stays unknown', () => {
    expect(plan(jordanLedger()).debts).toEqual([
      { balanceCents: 1_800_000, ratePercent: null, paymentTreatment: 'included' },
    ]);
  });
});

describe('one profile from any path', () => {
  const quick = JORDAN_INPUTS.filter((i) => QUICK_NUMBERS.includes(i.field));

  it('the eight Quick numbers via manual entry, conversation and fixture give identical inputs', () => {
    const manual = quick.reduce<FinancialFact[]>(
      (l, i) => recordManualEntry(l, { id: `m:${i.field}`, estimated: false, ...i }, now),
      [],
    );
    const conversation = quick.reduce<FinancialFact[]>((l, i) => {
      const proposed = proposeFact(
        l,
        {
          id: `c:${i.field}`,
          estimated: false,
          source: { kind: 'conversation' },
          proposedBy: 'ai',
          ...i,
        },
        now,
      );
      return confirmFact(proposed, `c:${i.field}`, now);
    }, []);
    const fixture = jordanLedger().filter((f) => QUICK_NUMBERS.includes(f.field));
    const shape = (l: FinancialFact[]) => {
      const p = plan(l);
      return {
        cashflow: p.cashflow,
        setAside: p.setAsideCents,
        emergency: p.emergency.status === 'ready' ? p.emergency.input : p.emergency,
      };
    };
    expect(shape(manual)).toEqual(shape(fixture));
    expect(shape(conversation)).toEqual(shape(fixture));
    const today = engineSnapshot(plan(manual)).today;
    expect(today).toMatchObject(JORDAN_EXPECTED.today);
  });

  it("a goal's saved money is never counted as reserve or investments", () => {
    const p = plan(jordanLedger());
    expect(p.emergency.status === 'ready' && p.emergency.input.emergencySavingsCents).toBe(
      1_200_000,
    );
    expect(p.freedom.status === 'ready' && p.freedom.input.eligibleInvestmentsCents).toBe(
      9_000_000,
    );
    expect(p.goals).toEqual([
      expect.objectContaining({
        status: 'ready',
        input: expect.objectContaining({ savedCents: 1_500_000, deadlineMonth: 36 }),
      }),
    ]);
  });

  it('a reported balance carries user_reported_change provenance into the trace', () => {
    const ledger = recordManualEntry(
      jordanLedger().map((f) =>
        f.field === 'emergencySavings' ? { ...f, status: 'superseded' as const } : f,
      ),
      {
        id: 'report:1',
        field: 'emergencySavings',
        value: 1_400_000,
        estimated: false,
        provenance: 'user_reported_change',
      },
      now,
    );
    const s = snap(ledger);
    expect(s.traces['safety.runway'].provenance).toEqual(['stated', 'user_reported_change']);
    expect(s.traces['safety.runway'].provenance).not.toContain('provider_verified');
    expect(s.safety.status === 'ready' && one(s.safety.input.emergencyRunwayMonths)).toBe(
      one(JORDAN_EXPECTED.afterOneReportedContribution.runwayMonths),
    );
  });
});
