import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ASSUMPTIONS,
  calculateEmergency,
  calculateFreedom,
  type AssumptionSet,
} from '@/lib/finance';
import {
  canonicalValue,
  confirmFact,
  discardFact,
  financialFactSchema,
  proposeFact,
  recordManualEntry,
  resolveFacts,
  seedFictionalFact,
  toCalculationInputs,
  type FactField,
  type FinancialFact,
  type Period,
} from './index';

const now = new Date('2026-10-28T12:00:00Z');
const later = new Date('2026-10-28T12:05:00Z');

type Stated = { field: FactField; value: number | string; period?: Period; estimated?: boolean };
// FINANCIAL_RULES.md §A/§B golden values: essentials $4,000, committed $500, dining $1,000,
// cash $30,000, q=0.5, m=6; $100k desired lifestyle, $416,666.67 eligible investments.
const golden: Stated[] = [
  { field: 'essentialSpending', value: 400000, period: 'monthly' },
  { field: 'committedSpending', value: 50000, period: 'monthly' },
  { field: 'diningEntertainmentSpending', value: 100000, period: 'monthly' },
  { field: 'emergencySavings', value: 3000000 },
  { field: 'emergencyTargetMonths', value: 6 },
  { field: 'desiredLifestyleSpending', value: 10000000, period: 'annual' },
  { field: 'eligibleInvestments', value: 41666667 },
];

let n = 0;
const id = () => `f${++n}`;
function viaConversation(list: Stated[], confirm = true) {
  let ledger: FinancialFact[] = [];
  for (const s of list) {
    const factId = id();
    ledger = proposeFact(
      ledger,
      {
        id: factId,
        estimated: false,
        source: { kind: 'conversation', ref: 'turn-1' },
        proposedBy: 'ai',
        evidence: 'fictional quote',
        ...s,
      },
      now,
    );
    if (confirm) ledger = confirmFact(ledger, factId, later);
  }
  return ledger;
}
function viaManual(list: Stated[]) {
  return list.reduce<FinancialFact[]>(
    (l, s) => recordManualEntry(l, { id: id(), estimated: false, ...s }, now),
    [],
  );
}
function viaFictional(list: Stated[]) {
  return list.reduce<FinancialFact[]>(
    (l, s) => seedFictionalFact(l, { id: id(), estimated: false, ref: 'persona-alex', ...s }, now),
    [],
  );
}
function viaProviderReviewed(list: Stated[]) {
  let ledger: FinancialFact[] = [];
  for (const s of list) {
    const factId = id();
    ledger = proposeFact(
      ledger,
      {
        id: factId,
        estimated: false,
        source: { kind: 'provider_import', ref: 'fixture-connection:acct' },
        proposedBy: 'provider',
        ...s,
      },
      now,
    );
    ledger = confirmFact(ledger, factId, later);
  }
  return ledger;
}
const inputsOf = (ledger: FinancialFact[], a?: AssumptionSet) =>
  toCalculationInputs(resolveFacts(ledger), a);

describe('1. supported financial examples still produce correct results', () => {
  it('golden emergency and freedom cases through the fact model', () => {
    const c = inputsOf(viaConversation(golden));
    if (c.emergency.status !== 'ready' || c.freedom.status !== 'ready') throw new Error('blocked');
    const e = calculateEmergency(c.emergency.input);
    expect(e.monthlyEmergencyBudgetCents).toBe(500000);
    expect(e.emergencyRunwayMonths).toBe(6);
    expect(e.reserveTargetCents).toBe(3000000);
    expect(calculateFreedom(c.freedom.input).fundedMonthsPerYear).toBeCloseTo(2, 6);
    expect(c.emergency.basis).toBe('confirmed');
  });

  it('keeps cash runway and investment-funded months independent', () => {
    const base = viaManual(golden);
    const moreCash = recordManualEntry(
      base,
      { id: id(), field: 'emergencySavings', value: 6000000, estimated: false },
      later,
    );
    const a = inputsOf(base),
      b = inputsOf(moreCash);
    if (a.freedom.status !== 'ready' || b.freedom.status !== 'ready') throw new Error('blocked');
    if (a.emergency.status !== 'ready' || b.emergency.status !== 'ready')
      throw new Error('blocked');
    expect(b.freedom.input).toEqual(a.freedom.input);
    expect(calculateEmergency(b.emergency.input).emergencyRunwayMonths).toBe(12);
  });
});

describe('2. identical confirmed facts give identical calculation inputs regardless of source', () => {
  it('conversation, manual, fictional and reviewed import agree exactly', () => {
    const results = [viaConversation, viaManual, viaFictional, viaProviderReviewed].map((f) => {
      const c = inputsOf(f(golden));
      return { emergency: c.emergency, freedom: c.freedom };
    });
    for (const r of results.slice(1)) expect(r).toEqual(results[0]);
  });

  it('equal amounts in different periods agree, and conversion is integer-exact', () => {
    const monthly = viaManual([
      { field: 'desiredLifestyleSpending', value: 833333, period: 'monthly' },
    ]);
    expect(canonicalValue(monthly[0])).toBe(9999996);
    const fact = (value: number, period: Period) =>
      financialFactSchema.parse({
        id: id(),
        field: 'essentialSpending',
        value,
        period,
        estimated: false,
        status: 'provisional',
        source: { kind: 'manual' },
        proposedBy: 'user',
        recordedAt: now.toISOString(),
      });
    expect(canonicalValue(fact(4800000, 'annual'))).toBe(400000);
    expect(canonicalValue(fact(200000, 'semimonthly'))).toBe(400000);
    expect(canonicalValue(fact(100000, 'weekly'))).toBe(433333); // 52/12 weeks, rounded once
    expect(canonicalValue(fact(100001, 'biweekly'))).toBe(216669);
    // A monthly and an equivalent annual statement are the same fact, not a conflict.
    const r = resolveFacts([
      ...viaManual([{ field: 'essentialSpending', value: 400000, period: 'monthly' }]),
      ...viaConversation([{ field: 'essentialSpending', value: 4800000, period: 'annual' }], false),
    ]);
    expect(r.conflicts).toEqual([]);
  });
});

describe('3. missing information remains explicitly missing', () => {
  it('reports exactly which inputs block each calculation', () => {
    const c = inputsOf(
      viaManual(
        golden.filter((g) => g.field !== 'committedSpending' && g.field !== 'eligibleInvestments'),
      ),
    );
    expect(c.emergency).toEqual({
      status: 'blocked',
      missing: ['committedSpending'],
      conflicts: [],
    });
    expect(c.freedom).toEqual({
      status: 'blocked',
      missing: ['eligibleInvestments'],
      conflicts: [],
    });
  });

  it('does not invent zero for an unknown cost or savings amount', () => {
    const c = inputsOf(viaManual(golden));
    if (c.emergency.status !== 'ready') throw new Error('blocked');
    expect(c.emergency.fieldsUsed).not.toContain('savingsContribution');
    expect(c.emergency.assumptionsUsed.join(' ')).toMatch(/refill time is not calculated/);
  });

  it('labels the default reserve months as an assumption, and a chosen value replaces it', () => {
    const withoutChoice = inputsOf(
      viaManual(golden.filter((g) => g.field !== 'emergencyTargetMonths')),
    );
    if (withoutChoice.emergency.status !== 'ready') throw new Error('blocked');
    expect(withoutChoice.emergency.input.emergencyTargetMonths).toBe(
      DEFAULT_ASSUMPTIONS.emergencyTargetMonths,
    );
    expect(withoutChoice.needsConfirmation).toContainEqual({
      field: 'emergencyTargetMonths',
      reason: 'default_assumption',
    });
    const chosen = inputsOf(
      viaManual([
        ...golden.filter((g) => g.field !== 'emergencyTargetMonths'),
        { field: 'emergencyTargetMonths', value: 9 },
      ]),
    );
    if (chosen.emergency.status !== 'ready') throw new Error('blocked');
    expect(chosen.emergency.input.emergencyTargetMonths).toBe(9);
  });
});

describe('4. conflicting inputs are detected rather than silently overwritten', () => {
  it('two different confirmed values block the field', () => {
    const ledger = [
      ...viaManual(golden),
      ...viaFictional([{ field: 'emergencySavings', value: 1000000 }]),
    ];
    const r = resolveFacts(ledger);
    expect(r.fields.emergencySavings?.state).toBe('conflict');
    expect(r.fields.emergencySavings?.value).toBeUndefined();
    expect(r.conflicts).toEqual([
      expect.objectContaining({
        field: 'emergencySavings',
        kind: 'confirmed_disagreement',
        blocking: true,
      }),
    ]);
    const c = toCalculationInputs(r);
    expect(c.emergency).toEqual({
      status: 'blocked',
      missing: [],
      conflicts: ['emergencySavings'],
    });
    expect(c.needsConfirmation).toContainEqual({ field: 'emergencySavings', reason: 'conflict' });
  });

  it('two different provisional values block until the person chooses', () => {
    const ledger = viaConversation(
      [
        { field: 'emergencySavings', value: 3000000 },
        { field: 'emergencySavings', value: 2500000 },
      ],
      false,
    );
    expect(resolveFacts(ledger).conflicts[0]).toMatchObject({
      kind: 'provisional_disagreement',
      blocking: true,
    });
  });

  it('an explicit confirmation is the only way to replace a confirmed value', () => {
    let ledger = viaManual(golden);
    const original = ledger.find((f) => f.field === 'emergencySavings')!;
    ledger = proposeFact(
      ledger,
      {
        id: 'new-cash',
        field: 'emergencySavings',
        value: 2000000,
        estimated: false,
        source: { kind: 'conversation' },
        proposedBy: 'ai',
      },
      later,
    );
    expect(resolveFacts(ledger).fields.emergencySavings?.value).toBe(3000000);
    ledger = confirmFact(ledger, 'new-cash', later);
    expect(resolveFacts(ledger).fields.emergencySavings?.value).toBe(2000000);
    expect(ledger.find((f) => f.id === original.id)).toMatchObject({
      status: 'superseded',
      supersededBy: 'new-cash',
    });
    expect(resolveFacts(ledger).conflicts).toEqual([]);
  });
});

describe('5. provisional values cannot silently replace confirmed values', () => {
  it('a differing AI or provider proposal is a pending change, not a replacement', () => {
    let ledger = viaManual(golden);
    ledger = proposeFact(
      ledger,
      {
        id: 'ai-guess',
        field: 'essentialSpending',
        value: 450000,
        period: 'monthly',
        estimated: true,
        source: { kind: 'conversation' },
        proposedBy: 'ai',
      },
      later,
    );
    ledger = proposeFact(
      ledger,
      {
        id: 'import',
        field: 'eligibleInvestments',
        value: 1,
        source: { kind: 'provider_import', ref: 'c:a' },
        proposedBy: 'provider',
        estimated: false,
      },
      later,
    );
    const r = resolveFacts(ledger);
    expect(r.fields.essentialSpending).toMatchObject({ state: 'confirmed', value: 400000 });
    expect(r.fields.eligibleInvestments).toMatchObject({ state: 'confirmed', value: 41666667 });
    const c = toCalculationInputs(r);
    expect(c.needsConfirmation).toEqual(
      expect.arrayContaining([
        { field: 'essentialSpending', reason: 'pending_change' },
        { field: 'eligibleInvestments', reason: 'pending_change' },
      ]),
    );
    expect(c.emergency.status).toBe('ready');
  });

  it('AI cannot create a confirmed record; confirmation requires the person', () => {
    const bad = {
      id: 'x',
      field: 'emergencySavings',
      value: 1,
      estimated: false,
      status: 'confirmed',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
      recordedAt: now.toISOString(),
    };
    expect(financialFactSchema.safeParse(bad).success).toBe(false);
    expect(
      financialFactSchema.safeParse({
        ...bad,
        confirmedAt: now.toISOString(),
        confirmedBy: 'fixture',
      }).success,
    ).toBe(false);
    expect(financialFactSchema.safeParse({ ...bad, source: { kind: 'manual' } }).success).toBe(
      false,
    );
    expect(() =>
      proposeFact(
        [],
        {
          id: 'y',
          field: 'emergencySavings',
          value: 1,
          estimated: false,
          source: { kind: 'manual' },
          proposedBy: 'user',
        },
        now,
      ),
    ).toThrow(/recordManualEntry/);
  });

  it('unambiguous provisional statements still give a clearly labeled preliminary assessment', () => {
    const c = inputsOf(viaConversation(golden, false));
    expect(c.emergency.status).toBe('ready');
    expect(c.freedom.status).toBe('ready');
    if (c.emergency.status !== 'ready') return;
    expect(c.emergency.basis).toBe('preliminary');
    // Commitments the person has not confirmed are flagged; plain descriptions are not.
    expect(c.needsConfirmation).toEqual([{ field: 'emergencyTargetMonths', reason: 'commitment' }]);
  });

  it('confirmed estimates stay preliminary, and discarded facts are ignored', () => {
    let ledger = viaManual(
      golden.map((g) => (g.field === 'emergencySavings' ? { ...g, estimated: true } : g)),
    );
    const c = inputsOf(ledger);
    expect(c.emergency.status === 'ready' && c.emergency.basis).toBe('preliminary');
    ledger = discardFact(ledger, ledger.find((f) => f.field === 'emergencySavings')!.id);
    expect(inputsOf(ledger).emergency).toMatchObject({
      status: 'blocked',
      missing: ['emergencySavings'],
    });
  });
});

describe('6. separately reported debt payments (regression)', () => {
  const base = golden.filter((g) => g.field !== 'emergencyTargetMonths');
  it('adds a separate payment to the emergency budget, reducing runway', () => {
    const c = inputsOf(
      viaManual([
        ...base,
        { field: 'debtPayment', value: 100000, period: 'monthly' },
        { field: 'debtPaymentTreatment', value: 'separate' },
      ]),
    );
    if (c.emergency.status !== 'ready') throw new Error('blocked');
    const e = calculateEmergency(c.emergency.input);
    expect(e.monthlyEmergencyBudgetCents).toBe(600000);
    expect(e.emergencyRunwayMonths).toBe(5);
  });
  it('does not double count a payment already inside the bills', () => {
    const c = inputsOf(
      viaManual([
        ...base,
        { field: 'debtPayment', value: 100000, period: 'monthly' },
        { field: 'debtPaymentTreatment', value: 'included' },
      ]),
    );
    if (c.emergency.status !== 'ready') throw new Error('blocked');
    expect(calculateEmergency(c.emergency.input).monthlyEmergencyBudgetCents).toBe(500000);
  });
  it('asks rather than guesses when it is unclear whether the payment is included', () => {
    expect(
      inputsOf(viaManual([...base, { field: 'debtPayment', value: 100000, period: 'monthly' }]))
        .emergency,
    ).toEqual({
      status: 'blocked',
      missing: ['debtPaymentTreatment'],
      conflicts: [],
    });
    expect(
      inputsOf(viaManual([...base, { field: 'debtPaymentTreatment', value: 'separate' }]))
        .emergency,
    ).toMatchObject({
      status: 'blocked',
      missing: ['debtPayment'],
    });
  });
});

describe('7. arithmetic is deterministic and reproducible', () => {
  it('same facts in any order give identical output', () => {
    const ledger = viaConversation(golden);
    const a = inputsOf(ledger);
    const b = inputsOf([...ledger].reverse());
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.assumptionsVersion).toBe(DEFAULT_ASSUMPTIONS.version);
  });

  it('assumptions come from one versioned set and can be varied explicitly', () => {
    const c = inputsOf(viaManual(golden), {
      ...DEFAULT_ASSUMPTIONS,
      version: 'test',
      withdrawalRate: 0.05,
    });
    if (c.freedom.status !== 'ready') throw new Error('blocked');
    expect(c.freedom.input.withdrawalRate).toBe(0.05);
    expect(c.assumptionsVersion).toBe('test');
  });
});

describe('variable income input contract (no formula yet)', () => {
  it('validates the stated range and flags an out-of-order range for confirmation', () => {
    const ok = inputsOf(
      viaManual([
        { field: 'incomeType', value: 'variable' },
        { field: 'incomeLow', value: 500000, period: 'monthly' },
        { field: 'takeHomeIncome', value: 850000, period: 'monthly' },
        { field: 'incomeHigh', value: 1200000, period: 'monthly' },
      ]),
    );
    expect(ok.income).toEqual({
      type: 'variable',
      lowMonthlyCents: 500000,
      typicalMonthlyCents: 850000,
      highMonthlyCents: 1200000,
      issues: [],
    });
    const bad = inputsOf(
      viaManual([
        { field: 'incomeLow', value: 900000, period: 'monthly' },
        { field: 'takeHomeIncome', value: 850000, period: 'monthly' },
      ]),
    );
    expect(bad.income.issues).toHaveLength(1);
    expect(bad.needsConfirmation).toContainEqual({ field: 'incomeLow', reason: 'range' });
    expect(() => viaManual([{ field: 'incomeType', value: 'lottery' }])).toThrow();
  });
});

describe('fact validation', () => {
  it('rejects malformed amounts, units and oversized evidence', () => {
    const base = {
      id: 'v',
      estimated: false,
      status: 'provisional',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
      recordedAt: now.toISOString(),
    };
    const ok = (f: object) => financialFactSchema.safeParse({ ...base, ...f }).success;
    expect(ok({ field: 'essentialSpending', value: 100, period: 'monthly' })).toBe(true);
    expect(ok({ field: 'essentialSpending', value: 100 })).toBe(false); // no period
    expect(ok({ field: 'essentialSpending', value: 1.5, period: 'monthly' })).toBe(false);
    expect(ok({ field: 'essentialSpending', value: -1, period: 'monthly' })).toBe(false);
    expect(ok({ field: 'emergencySavings', value: 100, period: 'monthly' })).toBe(false);
    expect(ok({ field: 'dependents', value: 1.5 })).toBe(false);
    expect(ok({ field: 'emergencySavings', value: 1, evidence: 'x'.repeat(281) })).toBe(false);
    expect(ok({ field: 'emergencySavings', value: 1, proposedBy: 'provider' })).toBe(false);
  });
});
