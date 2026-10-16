# Read-only integration development

Status: credential-free fictional fixture flow and tested normalization/reconciliation work. Plaid has a server-only sandbox account reader. SnapTrade has an injected read-only SDK contract, not a deployed provider connection. No real account is connected, and no endpoint accepts financial credentials from a browser.

## Run and review

`npm test -- src/lib/integrations/integrations.test.ts` exercises mock-provider success/failure, missing credentials, ownership isolation, revocation, stale/missing balances, duplicate exclusion and reserve/portfolio separation. `npm run typecheck` verifies the contracts.

Browser-safe entry point: `src/lib/integrations/index.ts`. `createDemoImport(now)` returns explicitly fictional `{userId, connections, batch}`. `reconcile(userId, connections, batch, now)` returns separate integer-cent emergency cash, eligible portfolio and liability totals, plus included/excluded accounts, reasons, warnings and review status. Fixtures do not prove provider connectivity.

Provider imports remain unreviewed and restricted. They cannot enter calculations until account access, classification, valuation timestamp and overlap are reviewed. Account balances represent total value; holdings are detail and are never added again. Brokerage cash is not automatically emergency reserve. Retirement/restricted assets are not automatically eligible. No currency conversion is invented. Negative/unknown/stale balances are excluded. Cross-provider identity uses an explicit confirmed `canonicalId`, never names or account-number suffixes; unknown overlap requires review. This MVP does not infer security-level eligibility from a partial holdings list.

## Plaid sandbox

`readPlaidSandboxAccounts` makes POST requests exclusively to `https://sandbox.plaid.com/accounts/get`. Caller must supply a user-owned active `accounts:read` connection and resolve a sandbox access token from secure server storage. Client ID, sandbox secret and access token are required; no values belong in source control, browser storage, logs or AI context. HTTP failures throw a sanitized status-only error. Responses normalize accounts to review-required records. No token exchange/link route is exposed because authentication, consent persistence and a token vault are not implemented yet. `readPlaidSandboxTransactions` reads one sandbox `/transactions/sync` page, preserving added/modified/removed IDs, positive-outflow sign, pending status and pagination. Durable atomic page/cursor persistence and initial historical coverage remain integration work; account-only reads return an explicit transaction coverage warning.

Provider response retrieval time is **not** bank balance freshness. Current imports are quarantined until authoritative as-of data is reviewed. No production hostname option exists.

Official references: https://plaid.com/docs/api/accounts/#accountsget and https://plaid.com/docs/sandbox/ . No provider call with real credentials has been executed.

## SnapTrade testing

SnapTrade is not assumed to have a separate public sandbox URL or a universal test-broker entitlement. The official generated TypeScript API/README was inspected at https://github.com/passiv/snaptrade-sdks/tree/master/sdks/typescript . It describes signed requests and userId/userSecret authentication. Developer access, permitted demo/paper brokerage availability, read-only scopes, pricing and institution coverage require provider confirmation.

`readSnapTradeTestAccount` requires an approved test account flag, scoped user ownership and holdings/accounts read consent. An injected `SnapTradeReadClient` exposes only account and position reads; it intentionally exposes no trade or payment methods. The official signed SDK must be wired on the server with a reviewed mapping from SDK account/position responses to this narrow interface. No custom signing algorithm is implemented or claimed tested. Until SDK wiring and provider test entitlement are verified, fixture mocks are the only SnapTrade path. Never use the test-account boolean as a substitute for a server-owned entitlement allowlist.

## Consent, revocation and production prerequisites

`assertConsent` rejects foreign users, missing scopes, unavailable/revoked connections; `revokeConnection` removes scopes and blocks future reads and reconciliation. It returns updated state; the caller must persist revocation, delete server-side credential references and perform provider revocation/deletion through a reviewed authenticated service. There is no credential persistence in this MVP, so local demo disconnect does not claim a remote provider revocation.

Required before any real-account pilot: explicit founder/security/privacy review, authenticating users, server-derived identity (never trust a posted userId), per-user encrypted token vault and retention/deletion policy, durable consent/account mapping, provider least-privilege entitlement confirmation, secure linking flow, provider revocation, audit minimization, freshness and partial-coverage review, and authenticated isolation/error-flow tests. Nothing here enables live accounts or executes a trade/transfer. API keys alone do not satisfy these gates.

Missing setup: Plaid sandbox developer credentials and sandbox access token; SnapTrade developer credentials, provider-approved test user/user secret and brokerage entitlement; official SnapTrade SDK wiring; authenticated durable ownership/consent/vault. Supply secrets only through secure server environment settings when these paths are ready, never chat. Network destinations, when enabled, include `sandbox.plaid.com`; add SnapTrade's verified official API destination only after SDK/provider configuration review. Existing network allowlists were not changed.
