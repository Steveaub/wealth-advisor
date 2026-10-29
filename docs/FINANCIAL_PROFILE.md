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

Validation rules enforced by the schema: amounts are non-negative safe integers; counts, percents and choices are range-checked; AI proposals must come from conversation; provider values must come from imports; fixture values must be fictional; a provisional fact cannot carry a confirmation; a confirmed fact must name who confirmed it and when.

### Field catalog

Flows (canonical monthly): `takeHomeIncome`, `incomeLow`, `incomeHigh`, `essentialSpending`, `committedSpending`, `diningEntertainmentSpending`, `discretionaryTravelSpending`, `savingsContribution`, `debtPayment`.
Flows (canonical annual): `currentLifestyleSpending`, `desiredLifestyleSpending`.
Balances: `emergencySavings`, `eligibleInvestments`, `debtBalance`, `upcomingCommitments`.
Other: `incomeType` (salary/variable/seasonal/mixed), `debtPaymentTreatment` (included/separate), `debtInterestRate` (percent), `emergencyTargetMonths`, `dependents`, `retirementAge`.

Commitment fields (decisions, not descriptions): `savingsContribution`, `emergencyTargetMonths`.

### Units

Values are stored in the period the person used. Conversion to canonical units is integer arithmetic: annualize by occurrences per year (weekly 52, biweekly 26, semimonthly 24, monthly 12, annual 1), then divide by 12 and round once for monthly fields. Annual lifestyle spending is canonical annual so "$100,000 a year" stays exact.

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
6. Missing stays missing. Defaults come only from the versioned assumption set (`src/lib/finance/assumptions.ts`) and are reported in `assumptionsUsed`.

## Engine inputs (`toCalculationInputs`)

Each calculation is either `ready` (input, `basis: confirmed | preliminary`, fields and assumptions used) or `blocked` (missing fields, conflicting fields).

- **Emergency** requires emergency savings, essential, committed and meals-out spending. Optional: debt payment and treatment, reserve months, money set aside. A reported debt payment without its treatment, or a "separate" treatment without the amount, blocks the calculation instead of guessing. Discretionary travel is excluded by rule. Unknown money set aside means refill time is not calculated.
- **Freedom** requires desired lifestyle spending and eligible investments; the withdrawal rate comes from the assumption set.
- **Basis** is `preliminary` when any used value is provisional or estimated. Unambiguous provisional statements are enough for a labeled preliminary assessment.
- **needsConfirmation** lists blocking conflicts, pending changes, unconfirmed commitments, default assumptions in use, and out-of-order income ranges.

### Variable income

`income` exposes a validated contract only: type plus typical, low and high monthly amounts, with an issue when low ≤ typical ≤ high does not hold. No formula uses it until an approved financial specification defines one.

## Adapters

`fromIntakeFacts` maps the existing conversational intake facts into unified facts (monthly periods, `proposedBy: 'ai'`, evidence capped at 280 characters, `unknown` debt treatment left missing, free-text household notes not carried). `intakeSummary` uses it with confirmed facts only, preserving the intake screen's existing behavior.

Not yet built (Assignment 003+): a provider-import adapter from `reconcile.ts` output, persistence of the ledger, and UI that shows `basis` and `needsConfirmation`.
