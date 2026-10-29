import { z } from 'zod';

/**
 * The single, versioned source of default modeling assumptions. Every caller that needs a
 * default reads it from here; nothing else may hardcode these values. A user's confirmed
 * choice (for example their own reserve months) always overrides the default.
 */
export const ASSUMPTIONS_VERSION = '2026-10-29.1';

export const assumptionSetSchema = z
  .object({
    version: z.string().min(1),
    /** Illustrative annual withdrawal rate; a model parameter, not a guarantee. */
    withdrawalRate: z.number().finite().positive().max(1),
    /** Share of meals-out and fun spending kept in the reduced emergency budget. */
    retainedDiningFraction: z.number().finite().min(0).max(1),
    /** Reserve months used only until the person chooses their own. */
    emergencyTargetMonths: z.number().finite().positive().max(120),
    /** Debt rate at or above which a debt is screened for comparison; never a payoff rule. */
    debtRateScreeningThreshold: z.number().finite().min(0).max(1),
    /** Runway below this many months raises the starter-reserve finding. */
    starterReserveMonths: z.number().finite().positive().max(120),
    /** Upper bound for month-by-month goal simulation. */
    simulationHorizonMonths: z.number().int().positive().max(1200),
  })
  .strict();
export type AssumptionSet = z.infer<typeof assumptionSetSchema>;

export const DEFAULT_ASSUMPTIONS: Readonly<AssumptionSet> = Object.freeze(
  assumptionSetSchema.parse({
    version: ASSUMPTIONS_VERSION,
    withdrawalRate: 0.04,
    retainedDiningFraction: 0.5,
    emergencyTargetMonths: 6,
    debtRateScreeningThreshold: 0.08,
    starterReserveMonths: 1,
    simulationHorizonMonths: 600,
  }),
);

/** Display helper so prose and grounding checks quote the same rate the engine uses. */
export function percent(rate: number): number {
  return Math.round(rate * 10000) / 100;
}
