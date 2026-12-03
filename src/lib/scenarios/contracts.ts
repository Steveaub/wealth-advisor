import { z } from 'zod';
import type { EngineSnapshot } from '@/lib/finance/snapshot';
import type { Trace } from '@/lib/finance/trace';
import { FACT_FIELDS, type FactField } from '@/lib/profile/facts';

const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const spendingChangeSchema = z
  .object({
    field: z.enum(FACT_FIELDS as [FactField, ...FactField[]]),
    deltaCents: z.number().int(),
    fromMonth: z.number().int().min(1),
    /** 'topup_complete': lasts through the post-purchase reserve top-up (golden scenario C). */
    throughMonth: z.union([
      z.number().int().min(1),
      z.literal('purchase'),
      z.literal('topup_complete'),
    ]),
  })
  .strict();

export const scenarioSchema = z
  .object({
    id: z.string().min(1).max(80),
    label: z.string().min(1).max(60),
    levers: z
      .object({
        monthlySetAsideCents: cents.optional(),
        spendingChanges: z.array(spendingChangeSchema).max(5),
        goalTargetOverrides: z.record(z.string(), cents),
        /** Bucket priority, e.g. ['reserve', 'home']. */
        order: z.array(z.string()).min(1),
      })
      .strict(),
    createdBy: z.enum(['user', 'advisor', 'rule']),
  })
  .strict();
export type Scenario = z.infer<typeof scenarioSchema>;

export type TradeoffCode =
  | 'goal_delayed'
  | 'thin_safety_at_purchase'
  | 'lifestyle_cut'
  | 'smaller_goal'
  | 'set_aside_exceeds_post_purchase_room';

export interface ScenarioResult {
  scenarioId: string;
  baseline: EngineSnapshot;
  result: EngineSnapshot;
  changes: { label: string; from: string; to: string }[];
  goalImpacts: {
    goalId: string;
    reachedMonth: number | null;
    deltaMonths: number | null;
    onTarget: boolean | null;
  }[];
  contributions: {
    contributedCents: number;
    allocatedCents: Record<string, number>;
    unallocatedCents: number;
  };
  postPurchase?: {
    runwayMonths: number;
    topUpCents: number;
    /** The reserve target after purchase, at the post-purchase emergency budget. */
    reserveTargetCents: number;
    roomCents: number;
    topUpMonths: { from: number; through: number } | null;
  };
  spendingChangeWindows: {
    field: FactField;
    deltaCents: number;
    fromMonth: number;
    throughMonth: number;
  }[];
  tradeoffs: TradeoffCode[];
  assumptionsUsed: string[];
  /** Always includes 'not_an_affordability_check' for home goals. */
  limitations: string[];
  /** Scenario outputs are never facts. */
  basis: 'simulated';
  /** 'preliminary' when any input the scenario used is unconfirmed or an estimate. */
  inputsBasis: 'confirmed' | 'preliminary';
  trace: Trace;
}

export type ScenarioOutcome =
  | { status: 'ready'; result: ScenarioResult }
  | { status: 'blocked'; missing: FactField[] }
  | { status: 'invalid'; month: number; limitCents: number }
  /**
   * Cannot be calculated honestly (PR #64): 'goal_order' when another goal comes before the
   * home on the current path, which these home options do not model; 'post_purchase_budget'
   * when the housing costs leave no necessities after the purchase to budget from.
   */
  | { status: 'unavailable'; reason: 'goal_order' | 'post_purchase_budget' };
