# Unified financial profile (Assignment 002)

Code: `src/lib/profile/` · Tests: `src/lib/profile/profile.test.ts`

One record shape for every way information arrives: conversation, manual entry, fictional demo data and future provider imports. Facts are the system of record. The calculation engine never reads facts directly; a deterministic resolver turns them into engine inputs.

## Fact schema (`facts.ts`)

| Property | Meaning |
|---|---|
| `id` | Unique within the ledger |
| `field` | One of the catalog fields below |
| `value` | Integer cents for amounts; number for counts and percents; string for choices |
| `period` | Required for flow amounts (`weekly`, `biweekly`, `semimonthly`, `monthly`, `annual`); forbidden otherwise |
| `estimated` | The person said it was approximate |
| `status` | `provisional`, `confirmed`, `superseded`, `discarded` |
| `source` | `{ kind: conversation \| manual \| provider_import \| fictional, ref? }`; `ref` is an opaque pointer, never a credential |
| `proposedBy` | `user`, `ai`, `provider`, `fixture` |
| `evidence` | Optional excerpt, at most 280 characters. Long conversation text is not retained |
| `recordedAt`, `asOf` | When recorded; when the value was true (balances), if known |
| `confirmedAt`, `confirmedBy` | Set only by confirmation: `user`, or `fixture` for fictional data only |
| `supersededBy` | Id of the confirmed fact that explicitly replaced this one |

Sensitive content: evidence and source references are rejected if they contain an SSN-shaped value, a run of nine or more digits (account, card or routing numbers), a credential label with its value, a private key or a Google API key. Adapters must redact first (`redactSensitive`); the intake adapter does, before truncating. References must be opaque ids (`[A-Za-z0-9:_.-]`, up to 120 characters).

Validation rules enforced by the schema: amounts are non-negative safe integers; counts, percents and choices are range-checked; AI proposals must come from conversation; provider values must come from imports; fixture values must be fictional; a provisional fact cannot carry a confirmation; a confirmed fact must name who confirmed it and when.

### Field catalog

Flows (canonical monthly): `takeHomeIncome`, `incomeLow`, `incomeHigh`, `essentialSpending`, `committedSpending`, `diningEntertainmentSpending`, `discretionaryTravelSpending`, `savingsContribution`, `debtPayment`.
Flows (canonical annual): `currentLifestyleSpending`, `desiredLifestyleSpending`.
Balances: `emergencySavings`, `eligibleInvestments`, `debtBalance`, `upcomingCommitments`.
Other: `incomeType` (salary/variable/seasonal/mixed), `debtPaymentTreatment` (included/separate), `debtInterestRate` (percent), `emergencyTargetMonths`, `dependents`, `retirementAge`.

Commitment fields (decisions, not descriptions): `savingsContribution`, `emergencyTargetMonths`.

Constraints match the intake contract and the engine (`schema-alignment.test.ts`): essential and lifestyle spending must be above zero; reserve months are any value above 0 up to 120.

### Units

Values are stored in the period the person used. A value already in the field's canonical period is returned unchanged. Other conversions use BigInt: annualize by occurrences per year (weekly 52, biweekly 26, semimonthly 24, monthly 12, annual 1), then for monthly fields divide by 12 with one half-up rounding. A result outside the safe-integer range is a RangeError, and the resolver reports that fact as invalid; an amount is never silently changed.

## Ledger operations

- `proposeFact`: conversation, AI and provider inputs. Always provisional.
- `confirmFact`: the person's explicit confirmation. Supersedes the previous confirmed value for that field. This is the only way a confirmed value is replaced.
- `recordManualEntry`: a value the person typed into a form; confirmed on entry.
- `seedFictionalFact`: fictional demo data, confirmed by the fixture and labeled fictional.
- `discardFact`: removes an active fact from resolution; history is kept.

AI can only propose. It cannot produce a confirmed record.

## Resolution rules (`resolve.ts`)

1. Only provisional and confirmed facts are active.
2. A confirmed value wins. A differing provisional value is a non-blocking `pending_change`.
3. Two or more different confirmed values: blocking `confirmed_disagreement`; the field is unresolved.
4. No confirmed value: one provisional value is used for preliminary results; two or more different values is a blocking `provisional_disagreement`.
5. Values compare in canonical units, so equivalent monthly and annual statements agree.
6. Invalid facts (schema or unit conversion) never throw: they are listed in `invalid` and their field in `invalidFields`, and calculations that use the field return `invalid`.
7. Order-independent: facts are sorted by id before grouping and every output list is sorted, so any permutation of the same facts gives byte-identical output.
8. Missing stays missing. Defaults come only from the versioned assumption set (`src/lib/finance/assumptions.ts`) and are reported in `assumptionsUsed`.

## Engine inputs (`toCalculationInputs`)

Each calculation is `ready` (input, `basis: confirmed | preliminary`, fields and assumptions used), `blocked` (missing fields, conflicting fields) or `invalid` (fields and issues; user-recoverable). Calculations are prepared independently, so an Emergency failure never blocks Freedom.

- **Emergency** requires emergency savings, essential, committed and meals-out spending. Optional: debt payment and treatment, reserve months, money set aside. A reported debt payment without its treatment, or a "separate" treatment without the amount, blocks the calculation instead of guessing. Discretionary travel is excluded by rule. Unknown money set aside means refill time is not calculated.
- **Freedom** requires desired lifestyle spending and eligible investments; the withdrawal rate comes from the assumption set.
- **Basis** is `preliminary` when any used value is provisional or estimated. Unambiguous provisional statements are enough for a labeled preliminary assessment.
- **needsConfirmation** lists blocking conflicts, pending changes, unconfirmed commitments, default assumptions in use, and out-of-order income ranges.

### Variable income

`income` exposes a validated contract only: type plus typical, low and high monthly amounts, with an issue when low ≤ typical ≤ high does not hold. No formula uses it until an approved financial specification defines one.

## Adapters

`intakeSummary` also returns `cashflow`: `within`, `exceeds`, or `incomplete` with the missing fields. A debt payment whose inclusion in the bills is unknown makes spending and cashflow incomplete instead of assuming zero. Deterministic replies use only this status, and model prose that compares spending with income is dropped unless it matches it (`unsupported_cashflow_claim`).

`fromIntakeFacts` maps the existing conversational intake facts into unified facts (monthly periods, `proposedBy: 'ai'`, evidence capped at 280 characters, `unknown` debt treatment left missing, free-text household notes not carried). `intakeSummary` uses it with confirmed facts only, preserving the intake screen's existing behavior.

Not yet built (Assignment 003+): a provider-import adapter from `reconcile.ts` output, persistence of the ledger, and UI that shows `basis` and `needsConfirmation`.
