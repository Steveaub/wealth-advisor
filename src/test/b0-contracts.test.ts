import { describe, expect, it } from 'vitest';
import { actionSchema, progressEntrySchema } from '@/lib/actions/contracts';
import { advisorTurnSchema, MODE_LABELS } from '@/lib/advisor/contracts';
import { DEFAULT_ASSUMPTIONS, assumptionSetSchema } from '@/lib/finance/assumptions';
import { engineSnapshot } from '@/lib/finance/snapshot';
import {
  JORDAN_EXPECTED,
  JORDAN_INPUTS,
  JORDAN_SCENARIOS,
  QUICK_NUMBERS,
  jordanHomeGoal,
  jordanLedger,
} from '@/lib/golden/jordan';
import { financialFactSchema } from '@/lib/profile/facts';
import { toPlanningInputs } from '@/lib/profile/planning';
import { resolveFacts } from '@/lib/profile/resolve';
import { scenarioSchema } from '@/lib/scenarios/contracts';
import { appStateSchema, emptyAppState } from '@/lib/state/contracts';
import { TEST_IDS } from '@/lib/testids';

const at = '2026-11-01T12:00:00.000Z';

describe('B0 contracts', () => {
  it('extends the versioned assumption set', () => {
    expect(assumptionSetSchema.parse(DEFAULT_ASSUMPTIONS)).toEqual(DEFAULT_ASSUMPTIONS);
    expect(DEFAULT_ASSUMPTIONS).toMatchObject({
      debtRateScreeningThreshold: 0.08,
      starterReserveMonths: 1,
      simulationHorizonMonths: 600,
    });
  });

  it('seeds the Jordan golden ledger without conflicts', () => {
    const ledger = jordanLedger();
    expect(ledger).toHaveLength(JORDAN_INPUTS.length);
    const r = resolveFacts(ledger);
    expect(r.conflicts).toEqual([]);
    expect(r.invalid).toEqual([]);
    expect(r.fields.debtInterestRate).toBeUndefined();
    expect(QUICK_NUMBERS).toHaveLength(8);
    expect(jordanHomeGoal().home?.ownerHousingCents).toBe(310_000);
  });

  it('keeps golden scenario accounting conserved', () => {
    for (const s of Object.values(JORDAN_SCENARIOS))
      expect(s.toReserveCents + s.toHomeCents + s.unallocatedCents).toBe(s.contributedCents);
    expect(JORDAN_EXPECTED.today.spendingCents + JORDAN_EXPECTED.today.roomCents).toBe(850_000);
  });

  it('restricts provenance to its source', () => {
    const base = {
      id: 'f1',
      field: 'emergencySavings',
      value: 1_400_000,
      estimated: false,
      status: 'confirmed',
      recordedAt: at,
      confirmedAt: at,
      confirmedBy: 'user',
    } as const;
    const manual = { ...base, source: { kind: 'manual' }, proposedBy: 'user' } as const;
    expect(
      financialFactSchema.safeParse({ ...manual, provenance: 'user_reported_change' }).success,
    ).toBe(true);
    expect(
      financialFactSchema.safeParse({ ...manual, provenance: 'provider_verified' }).success,
    ).toBe(false);
  });

  it('validates actions, progress, scenarios, advisor turns and app state', () => {
    const action = actionSchema.parse({
      id: 'c2',
      kind: 'contribution',
      title: 'Set aside $2,000/mo to emergency cash',
      why: 'Brings emergency cash to the 6-month target before home saving starts.',
      amountCents: 200_000,
      fromMonth: 1,
      throughMonth: 9,
      targetBucket: 'reserve',
      targetCents: 3_000_000,
      optional: false,
      dependsOn: [{ actionId: 'c1', condition: 'accepted' }],
      decision: 'accepted',
      history: [],
    });
    expect(
      actionSchema.safeParse({ ...action, dependsOn: [{ actionId: 'c2', condition: 'done' }] })
        .success,
    ).toBe(false);
    expect(
      progressEntrySchema.safeParse({
        id: 'p1',
        actionId: 'c2',
        at,
        kind: 'contribution',
        provenance: 'simulated',
        amountCents: 200_000,
        factId: 'f1',
        aheadOfPlan: false,
      }).success,
    ).toBe(false);
    const c = JORDAN_SCENARIOS.C;
    expect(
      scenarioSchema.parse({
        id: 'C',
        label: 'Cut travel $500; reserve, then home',
        levers: {
          monthlySetAsideCents: c.monthlyCents,
          spendingChanges: [
            {
              field: 'discretionaryTravelSpending',
              deltaCents: c.travelCut.deltaCents,
              fromMonth: 1,
              throughMonth: 'topup_complete',
            },
          ],
          goalTargetOverrides: {},
          order: ['reserve', 'golden:jordan:home'],
        },
        createdBy: 'rule',
      }).id,
    ).toBe('C');
    expect(
      advisorTurnSchema.parse({
        mode: 'scripted',
        reply: 'What would you like your money to make possible?',
        facts: [],
        goals: [],
        intents: [{ type: 'show', view: 'today' }],
        notice: '',
      }).mode,
    ).toBe('scripted');
    expect(MODE_LABELS.scripted).not.toMatch(/AI/);
    const state = {
      ...emptyAppState(),
      ledger: jordanLedger(),
      goals: [jordanHomeGoal()],
      actions: [action],
    };
    expect(appStateSchema.parse(state).ledger).toHaveLength(JORDAN_INPUTS.length);
    expect(appStateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false);
  });

  it('reports blocked rather than inventing numbers for an empty profile', () => {
    const snap = engineSnapshot(toPlanningInputs(resolveFacts([]), [], DEFAULT_ASSUMPTIONS));
    expect(snap.today.status).toBe('blocked');
    expect(snap.safety.status).toBe('blocked');
    expect(snap.freedom.status).toBe('blocked');
    expect(snap.goals).toBeNull();
    expect(jordanHomeGoal().status).toBe('confirmed');
  });

  it('has unique test ids', () => {
    const ids = Object.values(TEST_IDS);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
