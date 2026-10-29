import {
  DEFAULT_ASSUMPTIONS,
  assumptionSetSchema,
  emergencyInputSchema,
  freedomInputSchema,
  type AssumptionSet,
} from '@/lib/finance';
import { ZodError, type z } from 'zod';
import {
  COMMITMENT_FIELDS,
  FACT_FIELDS,
  canonicalValue,
  financialFactSchema,
  provenanceOf,
  type FactField,
  type FinancialFact,
} from './facts';

/**
 * Deterministic resolution from facts to one value per field, then to engine inputs.
 *
 * Rules:
 * 1. Only provisional and confirmed facts are active; superseded and discarded are ignored.
 * 2. A confirmed value always wins over provisional values. A provisional value that differs
 *    is reported as a pending change and never replaces it.
 * 3. Two or more different confirmed values for a field (no explicit supersession) is a
 *    blocking conflict: the field is left unresolved, never silently picked.
 * 4. With no confirmed value, a single provisional value is used for preliminary results;
 *    two or more different provisional values is a blocking conflict.
 * 5. Values are compared in canonical units, so "$1,000 a month" and "$12,000 a year" agree.
 * 6. Missing stays missing. Defaults come only from the versioned assumption set and are
 *    reported as assumptions, never presented as the person's facts.
 */

export type FieldState = 'confirmed' | 'provisional' | 'conflict';
export interface ResolvedField {
  field: FactField;
  state: FieldState;
  /** Canonical value; undefined when the field is in blocking conflict. */
  value?: number | string;
  estimated: boolean;
  /** Ids of the active facts that support the resolved value, sorted. */
  factIds: string[];
  /** Source kinds of those facts, sorted. */
  sources: FinancialFact['source']['kind'][];
  /** Provenance of those facts, sorted; absent provenance counts as 'stated'. */
  provenance: ReturnType<typeof provenanceOf>[];
}
export interface Conflict {
  field: FactField;
  kind: 'confirmed_disagreement' | 'provisional_disagreement' | 'pending_change';
  /** Blocking conflicts leave the field unresolved. */
  blocking: boolean;
  /** Sorted. */
  factIds: string[];
}
/** A fact that failed validation or unit conversion. It is excluded, never partly used. */
export interface InvalidFact {
  id: string;
  field?: string;
  issues: string[];
}
export interface Resolution {
  fields: Partial<Record<FactField, ResolvedField>>;
  /** Ordered by catalog field order. */
  conflicts: Conflict[];
  /** Sorted by id. */
  invalid: InvalidFact[];
  /** Fields with at least one invalid active fact; calculations using them report 'invalid'. */
  invalidFields: FactField[];
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sorted = <T extends string>(xs: Iterable<T>) => [...new Set(xs)].sort();

/**
 * Pure and order-independent: facts are validated, then sorted by id before grouping, and
 * every list in the output is sorted, so any permutation of the input gives identical output.
 * Never throws on bad facts; they are reported in `invalid`.
 */
export function resolveFacts(input: readonly unknown[]): Resolution {
  const facts: { fact: FinancialFact; canonical: number | string }[] = [];
  const invalid: InvalidFact[] = [];
  const invalidFields = new Set<FactField>();
  for (const raw of input) {
    const parsed = financialFactSchema.safeParse(raw);
    const r = (raw ?? {}) as { id?: unknown; field?: unknown; status?: unknown };
    const id = typeof r.id === 'string' ? r.id : '(missing id)';
    const field = typeof r.field === 'string' ? r.field : undefined;
    const active = r.status === 'confirmed' || r.status === 'provisional';
    const markField = () => {
      if (active && field && (FACT_FIELDS as string[]).includes(field))
        invalidFields.add(field as FactField);
    };
    if (!parsed.success) {
      invalid.push({ id, field, issues: parsed.error.issues.map((i) => i.message).sort() });
      markField();
      continue;
    }
    try {
      facts.push({ fact: parsed.data, canonical: canonicalValue(parsed.data) });
    } catch (e) {
      invalid.push({ id, field, issues: [e instanceof Error ? e.message : 'Invalid value'] });
      markField();
    }
  }
  facts.sort(
    (a, b) => byId(a.fact, b.fact) || (JSON.stringify(a.fact) < JSON.stringify(b.fact) ? -1 : 1),
  );
  invalid.sort((a, b) => byId(a, b) || (a.issues.join() < b.issues.join() ? -1 : 1));

  const fields: Resolution['fields'] = {};
  const conflicts: Conflict[] = [];
  for (const field of FACT_FIELDS) {
    const active = facts.filter(
      ({ fact: f }) =>
        f.field === field && (f.status === 'confirmed' || f.status === 'provisional'),
    );
    if (!active.length || invalidFields.has(field)) continue;
    const confirmed = active.filter(({ fact }) => fact.status === 'confirmed');
    const provisional = active.filter(({ fact }) => fact.status === 'provisional');
    const ids = (list: typeof active) => sorted(list.map(({ fact }) => fact.id));
    const kinds = (list: typeof active) => sorted(list.map(({ fact }) => fact.source.kind));
    const proven = (list: typeof active) => sorted(list.map(({ fact }) => provenanceOf(fact)));
    const groups = (list: typeof active) => {
      // Insertion order follows the sorted facts, so group order is stable too.
      const map = new Map<number | string, typeof active>();
      for (const item of list) map.set(item.canonical, [...(map.get(item.canonical) ?? []), item]);
      return map;
    };
    const describe = (state: FieldState, value: number | string, support: typeof active) =>
      ({
        field,
        state,
        value,
        // An estimate stays an estimate unless some supporting fact is exact.
        estimated: support.every(({ fact }) => fact.estimated),
        factIds: ids(support),
        sources: kinds(support),
        provenance: proven(support),
      }) satisfies ResolvedField;
    const unresolved = (list: typeof active): ResolvedField => ({
      field,
      state: 'conflict',
      estimated: false,
      factIds: ids(list),
      sources: kinds(list),
      provenance: proven(list),
    });
    const confirmedGroups = groups(confirmed);
    if (confirmedGroups.size > 1) {
      conflicts.push({
        field,
        kind: 'confirmed_disagreement',
        blocking: true,
        factIds: ids(confirmed),
      });
      fields[field] = unresolved(confirmed);
      continue;
    }
    if (confirmedGroups.size === 1) {
      const [[value, support]] = [...confirmedGroups];
      const differing = provisional.filter(({ canonical }) => canonical !== value);
      if (differing.length)
        conflicts.push({
          field,
          kind: 'pending_change',
          blocking: false,
          factIds: ids([...support, ...differing]),
        });
      fields[field] = describe('confirmed', value, support);
      continue;
    }
    const provisionalGroups = groups(provisional);
    if (provisionalGroups.size > 1) {
      conflicts.push({
        field,
        kind: 'provisional_disagreement',
        blocking: true,
        factIds: ids(provisional),
      });
      fields[field] = unresolved(provisional);
      continue;
    }
    const [[value, support]] = [...provisionalGroups];
    fields[field] = describe('provisional', value, support);
  }
  return {
    fields,
    conflicts,
    invalid,
    invalidFields: FACT_FIELDS.filter((f) => invalidFields.has(f)),
  };
}

// ---- Engine inputs ----

export type Basis = 'confirmed' | 'preliminary';
export interface NeedsConfirmation {
  field: FactField;
  reason: 'conflict' | 'pending_change' | 'invalid' | 'commitment' | 'default_assumption' | 'range';
}
interface Ready<T> {
  status: 'ready';
  input: T;
  /** 'preliminary' when any used value is provisional or estimated. */
  basis: Basis;
  fieldsUsed: FactField[];
  assumptionsUsed: string[];
}
interface Blocked {
  status: 'blocked';
  missing: FactField[];
  conflicts: FactField[];
}
/** A user-recoverable validation failure; other calculations are unaffected. */
interface Invalid {
  status: 'invalid';
  fields: FactField[];
  issues: string[];
}
export type Prepared<T> = Ready<T> | Blocked | Invalid;

export interface CalculationInputs {
  assumptionsVersion: string;
  emergency: Prepared<z.infer<typeof emergencyInputSchema>>;
  /** Freedom at the person's desired lifestyle (the Freedom layer). */
  freedom: Prepared<z.infer<typeof freedomInputSchema>>;
  /** Contract only: validated, not yet used by any formula (needs an approved specification). */
  income: {
    type?: string;
    typicalMonthlyCents?: number;
    lowMonthlyCents?: number;
    highMonthlyCents?: number;
    issues: string[];
  };
  needsConfirmation: NeedsConfirmation[];
}

export function toCalculationInputs(
  resolution: Resolution,
  assumptions: AssumptionSet = DEFAULT_ASSUMPTIONS,
): CalculationInputs {
  const a = assumptionSetSchema.parse(assumptions);
  const { fields } = resolution;
  const needs: NeedsConfirmation[] = [];
  const add = (n: NeedsConfirmation) => {
    if (!needs.some((x) => x.field === n.field && x.reason === n.reason)) needs.push(n);
  };
  for (const c of resolution.conflicts)
    add({ field: c.field, reason: c.blocking ? 'conflict' : 'pending_change' });
  for (const f of resolution.invalidFields) add({ field: f, reason: 'invalid' });

  function prepare<T>(
    required: FactField[],
    optional: FactField[],
    build: (
      get: (f: FactField) => number | string | undefined,
      used: string[],
      note: (n: NeedsConfirmation) => void,
    ) => T,
    extraMissing: (get: (f: FactField) => number | string | undefined) => FactField[] = () => [],
  ): Prepared<T> {
    const involved = [...required, ...optional];
    const bad = involved.filter((f) => resolution.invalidFields.includes(f));
    if (bad.length)
      return {
        status: 'invalid',
        fields: bad,
        issues: resolution.invalid
          .filter((i) => bad.includes(i.field as FactField))
          .flatMap((i) => i.issues),
      };
    const conflicted = [...required, ...optional].filter((f) => fields[f]?.state === 'conflict');
    const get = (f: FactField) => (fields[f]?.state === 'conflict' ? undefined : fields[f]?.value);
    const missing = [...required.filter((f) => fields[f] === undefined), ...extraMissing(get)];
    if (conflicted.length || missing.length)
      return { status: 'blocked', missing, conflicts: conflicted };
    const assumptionsUsed: string[] = [];
    const notes: NeedsConfirmation[] = [];
    let input: T;
    try {
      input = build(get, assumptionsUsed, (n) => notes.push(n));
    } catch (e) {
      // Engine schema or range rejection: report it here without affecting other calculations.
      const issues =
        e instanceof ZodError
          ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
          : [e instanceof Error ? e.message : 'Calculation input rejected'];
      return { status: 'invalid', fields: [], issues };
    }
    notes.forEach(add);
    const fieldsUsed = [...required, ...optional].filter((f) => fields[f] !== undefined);
    const preliminary = fieldsUsed.some(
      (f) => fields[f]!.state === 'provisional' || fields[f]!.estimated,
    );
    for (const f of fieldsUsed)
      if (fields[f]!.state === 'provisional' && COMMITMENT_FIELDS.includes(f))
        add({ field: f, reason: 'commitment' });
    return {
      status: 'ready',
      input,
      basis: preliminary ? 'preliminary' : 'confirmed',
      fieldsUsed,
      assumptionsUsed,
    };
  }

  const emergency = prepare(
    ['emergencySavings', 'essentialSpending', 'committedSpending', 'diningEntertainmentSpending'],
    ['debtPayment', 'debtPaymentTreatment', 'emergencyTargetMonths', 'savingsContribution'],
    (get, used, note) => {
      const payment = get('debtPayment') as number | undefined;
      const treatment = get('debtPaymentTreatment');
      if (payment === undefined)
        used.push(
          'No separate debt payment reported: required payments are assumed to be within listed costs.',
        );
      let months = get('emergencyTargetMonths') as number | undefined;
      if (months === undefined) {
        months = a.emergencyTargetMonths;
        used.push(
          `Reserve target uses the default ${a.emergencyTargetMonths} months until chosen.`,
        );
        note({ field: 'emergencyTargetMonths', reason: 'default_assumption' });
      }
      used.push(
        `Emergency budget keeps ${Math.round(a.retainedDiningFraction * 100)}% of meals-out and fun spending.`,
      );
      const savings = get('savingsContribution') as number | undefined;
      if (savings === undefined)
        used.push('Monthly money set aside is unknown, so refill time is not calculated.');
      return emergencyInputSchema.parse({
        emergencySavingsCents: get('emergencySavings'),
        monthlyEssentialsCents: get('essentialSpending'),
        monthlyCommittedCents: get('committedSpending'),
        monthlyDiningEntertainmentCents: get('diningEntertainmentSpending'),
        // Travel is excluded from the emergency budget by rule; it is not an input here.
        monthlyDiscretionaryTravelCents: 0,
        monthlySeparateDebtPaymentsCents: treatment === 'separate' ? payment : 0,
        emergencyTargetMonths: months,
        retainedDiningFraction: a.retainedDiningFraction,
        monthlySavingsCents: savings ?? 0,
      });
    },
    // A reported payment is ambiguous until we know whether it is already in the bills.
    (get) =>
      get('debtPayment') !== undefined && get('debtPaymentTreatment') === undefined
        ? ['debtPaymentTreatment']
        : get('debtPaymentTreatment') === 'separate' && get('debtPayment') === undefined
          ? ['debtPayment']
          : [],
  );

  const freedom = prepare(['desiredLifestyleSpending', 'eligibleInvestments'], [], (get, used) => {
    used.push(
      `Illustrative ${Math.round(a.withdrawalRate * 10000) / 100}% yearly withdrawal assumption; not a forecast or guarantee.`,
    );
    return freedomInputSchema.parse({
      annualSpendingCents: get('desiredLifestyleSpending'),
      eligibleInvestmentsCents: get('eligibleInvestments'),
      withdrawalRate: a.withdrawalRate,
    });
  });

  const num = (f: FactField) =>
    fields[f]?.state === 'conflict' ? undefined : (fields[f]?.value as number | undefined);
  const income: CalculationInputs['income'] = {
    type:
      fields.incomeType?.state === 'conflict' ? undefined : (fields.incomeType?.value as string),
    typicalMonthlyCents: num('takeHomeIncome'),
    lowMonthlyCents: num('incomeLow'),
    highMonthlyCents: num('incomeHigh'),
    issues: [],
  };
  const { lowMonthlyCents: lo, typicalMonthlyCents: mid, highMonthlyCents: hi } = income;
  const ordered = [lo, mid, hi].filter((v): v is number => v !== undefined);
  if (ordered.some((v, i) => i > 0 && v < ordered[i - 1])) {
    income.issues.push('Income range is out of order: expected low ≤ typical ≤ high.');
    for (const f of ['incomeLow', 'takeHomeIncome', 'incomeHigh'] as const)
      if (fields[f]) add({ field: f, reason: 'range' });
  }

  return { assumptionsVersion: a.version, emergency, freedom, income, needsConfirmation: needs };
}
