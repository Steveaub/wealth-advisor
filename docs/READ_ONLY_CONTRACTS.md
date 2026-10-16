# Read-only normalized account contracts

Issue #8 foundation: fixture-backed normalized accounts, holdings and transactions have provider/source IDs, internal user/account ownership and timestamps. Explicit scoped read consent and revocation reject unauthorized access; fictional demo fixtures do not represent connected accounts.

Reconciliation produces separate integer-cent emergency cash, eligible investments and liabilities. It excludes missing/stale/non-USD/restricted/unreviewed balances. Account balances already include holdings; positions are never added again. Source IDs and user-confirmed canonical account mapping form duplicate groups across providers independent of input order; conflicting classifications fail closed. Unknown cross-provider overlap requires user review, never an inferred identity from account names or suffixes.

Resolved duplicate/disconnected exclusions preserve a usable reviewed subset; unresolved quality problems and an empty included subset require review/manual fallback. Provider retrieval time is not institution freshness. Future imports must remain quarantined until timestamp, classification, account access and overlap are reviewed.

The browser-safe barrel exports pure contracts, fixtures and reconciliation only. No provider HTTP transport, token storage, actual connection, payment or trading capability is included. Authentication, encrypted per-user credentials, provider entitlement and privacy/security review remain prerequisites for any actual connection. Unit tests use fictional data only.
