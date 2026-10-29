import { z } from 'zod';
import { MAX_EVIDENCE_CHARS, containsSensitive } from './facts';

const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const iso = z.iso.datetime({ offset: true });

/**
 * Goals are first-class profile entities, separate from facts. Missing amounts are null, never 0,
 * and a goal's saved money is never counted as emergency cash or investments.
 */
export const goalSchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: z.enum(['home', 'education', 'travel', 'vehicle', 'retirement', 'custom']),
    name: z.string().min(1).max(80),
    targetCents: cents.nullable(),
    /** Money already set aside for this goal only. */
    savedCents: cents.nullable(),
    targetMonth: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .nullable(),
    /** User-orderable; 1 is highest. */
    priority: z.number().int().min(1),
    home: z
      .object({
        /** The part of necessities that ends at purchase (rent). */
        currentHousingCents: cents.nullable(),
        /** Expected monthly owner cost after purchase; the person's estimate. */
        ownerHousingCents: cents.nullable(),
      })
      .strict()
      .optional(),
    status: z.enum(['provisional', 'confirmed', 'discarded', 'cash_ready']),
    proposedBy: z.enum(['user', 'ai', 'fixture']),
    evidence: z
      .string()
      .min(1)
      .max(MAX_EVIDENCE_CHARS)
      .refine((v) => !containsSensitive(v), 'Evidence must be redacted before storage')
      .optional(),
    recordedAt: iso,
    confirmedAt: iso.optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (g.home && g.kind !== 'home')
      ctx.addIssue({ code: 'custom', message: 'Only home goals have housing costs' });
    if (g.kind === 'retirement' && g.targetCents !== null)
      ctx.addIssue({
        code: 'custom',
        message: 'Retirement uses lifestyle spending, not a lump sum',
      });
    if (g.status === 'confirmed' && !g.confirmedAt)
      ctx.addIssue({ code: 'custom', message: 'Confirmed goals need confirmedAt' });
  });
export type Goal = z.infer<typeof goalSchema>;
