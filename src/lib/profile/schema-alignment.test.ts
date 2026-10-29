import { describe, expect, it } from 'vitest';
import { fields, validValue, type Fact as IntakeFact } from '@/lib/intake/contracts';
import { financialFactSchema, fromIntakeFacts, resolveFacts, toCalculationInputs } from './index';

const now = new Date('2026-10-28T12:00:00Z');
const boundaries = [0, 0.25, 0.5, 1, 1.5, 17, 18, 99, 100, 100.5, 101, 120, 120.5, 1e10];

describe('intake, fact records and engine accept the same values', () => {
  it('every value the intake accepts becomes a valid fact, and vice versa', () => {
    for (const field of fields) {
      if (['householdNote', 'incomeType', 'debtPaymentTreatment'].includes(field)) continue;
      for (const value of boundaries) {
        const intakeOk = validValue(field, value);
        const fact = {
          id: `${field}-${value}`,
          field,
          value,
          evidence: 'fictional',
          turnId: 't',
          status: 'confirmed',
          estimated: false,
          source: 'user_report',
        } as IntakeFact;
        const [mapped] = fromIntakeFacts([fact], now);
        const factOk = financialFactSchema.safeParse(mapped).success;
        expect({ field, value, ok: factOk }).toEqual({ field, value, ok: intakeOk });
      }
    }
  });

  it('accepted facts never make calculation preparation throw', () => {
    for (const value of boundaries) {
      const facts = fields
        .filter((f) => !['householdNote', 'incomeType', 'debtPaymentTreatment'].includes(f))
        .filter((f) => validValue(f, value))
        .map(
          (field) =>
            ({
              id: `${field}`,
              field,
              value,
              evidence: 'fictional',
              turnId: 't',
              status: 'confirmed',
              estimated: false,
              source: 'user_report',
            }) as IntakeFact,
        );
      expect(() => toCalculationInputs(resolveFacts(fromIntakeFacts(facts, now)))).not.toThrow();
    }
  });
});
