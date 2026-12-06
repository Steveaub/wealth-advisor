# Plaid sandbox adapter and transaction ledger

Issue #9 provides server-only account reads, Link token creation, synthetic sandbox public tokens, sandbox token exchange, read-only transaction sync and administrative Item removal. All URLs are fixed to `https://sandbox.plaid.com`; only the transactions product is requested. No public application route exposes credentials or provider services. Browser code receives no provider tokens. New imports are restricted/unreviewed, because retrieval time does not prove bank balance freshness.

`npm run verify:plaid` explicitly requires securely configured `PLAID_CLIENT_ID` and `PLAID_SANDBOX_SECRET`. With no credentials it exits before any provider request. With authorized sandbox credentials it creates a synthetic Item, exchanges the token, reads accounts and bounded sync pages, reports counts only, and removes the Item in `finally`. Failed cleanup requires dashboard removal. Free credentialed Sandbox validation was run locally on 2026-12-06 (synthetic Items on `ins_109508`, each removed afterwards); it used no Production or Trial connection. Run it with `npx tsx --env-file=.env.local scripts/verify-plaid.ts`: `npm run verify:plaid` does not load `.env.local`. Authentication, an encrypted per-user token vault, durable consent/cursor persistence and privacy/security review remain prerequisites before exposing any account linking.

The pure transaction ledger atomically validates and applies additions/modifications/removals together with cursor advancement. It rejects foreign users/connections/accounts, conflicting duplicate IDs, stale cursor races and partial invalid batches, without changing prior state or printing sensitive IDs. Identical replay is idempotent. Terminal empty same-cursor polls refresh successful-sync freshness; unchanged cursors with changes or more pages fail. Pending and posted rows remain separate; pending-to-posted replacements remove the old ID. Transaction dates can legitimately be old history; staleness uses the last successful completed sync. Partial/stale history carries warnings and cannot imply continuous monitoring.

Local revocation immediately blocks reads; the owned removal-only administrative path permits remote cleanup after revocation. Retain a protected deletion-job credential only until remote removal succeeds, then delete it. No payment/write/trading scope exists. Tests use provider response mocks and fictional records, including pending/stale/duplicate transactions and isolation failures.

## Account review

`src/lib/integrations/account-review.ts` is the step between an import and the advisor's ledger. All of it is pure and tested; there is no UI or route yet.

- The adapter keeps Plaid's `type`/`subtype` (`providerType`/`providerSubtype`) as hints. Values that are not short lowercase provider words are dropped.
- `accountRole` names the kind of money from Plaid's type/subtype. `ALLOWED` lists the classifications each role may take; the first one is the suggestion. A suggestion alone changes no total.

  | Role | Plaid type/subtype | Suggested | Allowed |
  | --- | --- | --- | --- |
  | Operating cash | depository / checking | excluded | excluded |
  | Liquid reserve | depository / savings, money market, cash management | emergency | emergency, excluded |
  | Term deposit | depository / cd | excluded | excluded |
  | Retirement | investment / ira, 401k, 403b, 457b, roth, roth 401k, sep ira, simple ira, pension and similar | excluded | excluded |
  | Taxable investment | investment / brokerage, mutual fund | investment | investment, excluded |
  | Healthcare restricted | hsa (any type) | excluded | excluded |
  | Liability | credit, loan | liability | liability, excluded |
  | Unknown | anything else, or type/subtype missing | excluded | excluded |

- **Limitation, handled conservatively.** The advisor has only two asset facts: `emergencySavings` (money available now) and `eligibleInvestments` (readily accessible investments, used for the financial-independence projection). It has no fields for operating cash, term deposits, retirement assets or HSAs. So those accounts are shown with their role and a note (`ROLE_NOTES`) but are left out of both totals. `applyAccountReview` refuses any choice outside `ALLOWED`, for example a CD or 401(k) as emergency savings, or an IRA as investments. As a result, projections understate retirement and other restricted money rather than overstating what the person can use. Adding those fields is a separate model decision, not part of this slice.
- `applyAccountReview` applies the person's decisions. Every decision must name one of their own accounts on an active connection with `accounts:read` consent and a classification its role allows. Each account is decided once per call, and an unknown or foreign account fails the whole call the same way. A decision other than `unreviewed` sets `reviewed: true, restricted: false`. `excluded` is a resolved exclusion, so it does not block the rest.
- `proposeImportedFacts` turns a fully resolved reconciliation into provisional `emergencySavings` and `eligibleInvestments` facts (`provider_import`, `proposedBy: 'provider'`, `provider_verified`). The `asOf` is the oldest included balance. The person still confirms each fact through the existing `proposeFacts`/`confirmFacts` actions. It proposes nothing while any account is unresolved (unreviewed, stale, missing balance, other currency), because a partial total would understate savings.
- **No double counting with manual balances.** An imported total is a new value for the same field, never an addition. While it is pending, a confirmed manual value stands and the difference shows as a pending change. Confirming the import supersedes the manual value. A field the import does not cover keeps the person's own value. If the person has accounts that are not linked, the confirmed total covers only the linked ones; the review screen must say so.
- **Liabilities stay separate.** They are totalled (`liabilityCents`) but never mapped to `debtBalance` or any other debt fact until there is a debt model (rates, payments, which debts count).
- The advisor request guard (`src/lib/advisor/state-wire.ts`) still refuses any provider-imported fact. That stays until the real-account gates in [DEPLOYMENT.md](DEPLOYMENT.md) are met.
- **Release blocker:** saved sessions (`src/lib/state/persistence.ts`) currently accept `provider_import` ledger facts; only the advisor wire refuses them. This must be fixed before imported facts become reachable through the application (issue #73; [RELEASE_GATES.md](RELEASE_GATES.md), Gate B).

Still open: transaction history completeness, mapping transactions to income/spending, and a reachable review UI (which needs auth and a token vault first).

Official references: https://plaid.com/docs/sandbox/ and https://plaid.com/docs/api/products/transactions/#transactionssync . Provider access, terms, supported institutions, pricing and product entitlement still require verification. Fixture-backed operation satisfies development fallback without pretending a connection exists.
