# Read-only integration development

Status: credential-free fictional fixture flow and tested normalization/reconciliation work. Plaid has a server-only sandbox account reader. SnapTrade has an official-source-verified HMAC signed read-only HTTP transport, not a deployed provider connection. No real account is connected, and no endpoint accepts financial credentials from a browser.

## Run and review

`npm test -- src/lib/integrations` exercises mock-provider success/failure, missing credentials, ownership isolation, revocation, stale/missing balances, duplicate exclusion and reserve/portfolio separation. `npm run typecheck` verifies the contracts.

Browser-safe entry point: `src/lib/integrations/index.ts`. `createDemoImport(now)` returns explicitly fictional `{userId, connections, batch}`. `reconcile(userId, connections, batch, now)` returns separate integer-cent emergency cash, eligible portfolio and liability totals, plus included/excluded accounts, reasons, warnings and review status. Fixtures do not prove provider connectivity.

Provider imports remain unreviewed and restricted. They cannot enter calculations until account access, classification, valuation timestamp and overlap are reviewed. Account balances represent total value; holdings are detail and are never added again. Brokerage cash is not automatically emergency reserve. Retirement/restricted assets are not automatically eligible. No currency conversion is invented. Negative/unknown/stale balances are excluded. Cross-provider identity uses an explicit confirmed `canonicalId`, never names or account-number suffixes; unknown overlap requires review. This MVP does not infer security-level eligibility from a partial holdings list.

## Plaid sandbox

`readPlaidSandboxAccounts` makes POST requests exclusively to `https://sandbox.plaid.com/accounts/get`. Caller must supply a user-owned active `accounts:read` connection and resolve a sandbox access token from secure server storage. Client ID, sandbox secret and access token are required; no values belong in source control, browser storage, logs or AI context. HTTP failures throw a sanitized status-only error. Responses normalize accounts to review-required records. No token exchange/link route is exposed because authentication, consent persistence and a token vault are not implemented yet. `readPlaidSandboxTransactions` reads one sandbox `/transactions/sync` page, preserving added/modified/removed IDs, positive-outflow sign, pending status and pagination. Durable atomic page/cursor persistence and initial historical coverage remain integration work; account-only reads return an explicit transaction coverage warning.

Provider response retrieval time is **not** bank balance freshness. Current imports are quarantined until authoritative as-of data is reviewed. No production hostname option exists.

Official references: https://plaid.com/docs/api/accounts/#accountsget and https://plaid.com/docs/sandbox/ . Free Sandbox calls with the founder's Sandbox credentials were run locally on 2026-12-06 with synthetic data only; no Production call has been made. Account review and the hand-off to advisor facts are described in [PLAID_SANDBOX.md](PLAID_SANDBOX.md#account-review).

## SnapTrade testing

SnapTrade is not assumed to have a separate public sandbox URL or a universal test-broker entitlement. The official generated TypeScript API/README was inspected at https://github.com/passiv/snaptrade-sdks/tree/master/sdks/typescript . It describes signed requests and userId/userSecret authentication. Developer access, permitted demo/paper brokerage availability, read-only scopes, pricing and institution coverage require provider confirmation.

`readSnapTradeTestAccount` requires an approved test account flag, scoped user ownership and holdings/accounts read consent. An injected `SnapTradeReadClient` exposes only account and position reads; it intentionally exposes no trade or payment methods. `createSnapTradeTestTransport` now wires that interface to the official `https://api.snaptrade.com/accounts`, `/accounts/{id}/positions/all` and paged `/accounts/{id}/activities` GET endpoints. Its HMAC SHA-256/base64 signature uses sorted `{content:null,path,query}` and URI-encoded consumer key, matching official `requestAfterHook.ts` and `signing.test.ts`; tests verify those examples and exact signed request query. It requires a server-owned approved test-user allowlist. Holdings retain missing valuation rather than guessing derivatives' contract multipliers. Activities remain a raw server-side typed-review page, never automatically classified as household spending. Provider test entitlement and actual credentials remain unverified; mock responses are the only executed path. Never use the test-account boolean as a substitute for a server-owned entitlement allowlist.

## Consent, revocation and production prerequisites

`assertConsent` rejects foreign users, missing scopes, unavailable/revoked connections; `revokeConnection` removes scopes and blocks future reads and reconciliation. It returns updated state; the caller must persist revocation, delete server-side credential references and perform provider revocation/deletion through a reviewed authenticated service. There is no credential persistence in this MVP, so local demo disconnect does not claim a remote provider revocation.

Required before any real-account pilot: explicit founder/security/privacy review, authenticating users, server-derived identity (never trust a posted userId), per-user encrypted token vault and retention/deletion policy, durable consent/account mapping, provider least-privilege entitlement confirmation, secure linking flow, provider revocation, audit minimization, freshness and partial-coverage review, and authenticated isolation/error-flow tests. Nothing here enables live accounts or executes a trade/transfer. API keys alone do not satisfy these gates.

Missing setup: Plaid sandbox developer credentials and sandbox access token; SnapTrade developer credentials, provider-approved test user/user secret and brokerage entitlement; review of activity-type mapping and actual provider test response coverage; authenticated durable ownership/consent/vault. Supply secrets only through secure server environment settings when these paths are ready, never chat. Network destinations, when enabled, include `sandbox.plaid.com`; add SnapTrade's verified official API destination only after SDK/provider configuration review. Existing network allowlists were not changed.

## Sandbox lifecycle and transport details

`createPlaidSandboxLifecycle` provides Link token creation (transactions product only), provider sandbox public token creation, sandbox-only public/access-token exchange, Item removal, and bounded transactions synchronization (default 5 pages, maximum 20). Token exchange output belongs only in a server vault. Persist local revocation immediately to stop reads, then request remote Item removal; retain only a protected deletion-job credential until remote cleanup succeeds. The removal-only administrative path accepts owned revoked connections so cleanup can be retried. Mutation-during-pagination errors must discard the uncommitted page batch; cursor and all add/modify/remove changes must be persisted atomically. Provider methods have no public application routes. Sandbox credentials alone do not supply authentication/consent persistence.

SnapTrade authoritative signing references (fetched and inspected): https://github.com/passiv/snaptrade-sdks/blob/master/sdks/typescript/requestAfterHook.ts and https://github.com/passiv/snaptrade-sdks/blob/master/sdks/typescript/signing.test.ts . Endpoint and account-balance model references: the same official SDK README and `models/account-balance-total.ts`. The canonical endpoint root has no `/api/v1` prefix. No generic configurable HTTP method/path is exposed by the read transport, and foreign account IDs are rejected before calls. SnapTrade's canonical API hostname is used only behind the test-user allowlist; no separate sandbox domain is invented.

## Source re-verification and exclusion semantics

Independently re-fetched official SDK `base.ts` (BASE_PATH line 76: `https://api.snaptrade.com`), `configuration.ts` (optional basePath override only), and `api/account-information-api-generated.ts` (root `/accounts/...` operation paths). Source: https://github.com/passiv/snaptrade-sdks/blob/master/sdks/typescript/base.ts and https://github.com/passiv/snaptrade-sdks/blob/master/sdks/typescript/api/account-information-api-generated.ts . These are current upstream references, not a claim of executed authenticated provider validation.

`requiresReview` signals unresolved input quality/classification problems and an empty accepted subset. Explicit duplicate, disconnected/unauthorized and person-`excluded` exclusions do not block importing the remaining reviewed subset. Every exclusion still appears with its reason. If no records are included, manual inputs remain the fallback. Live-provider retrieval timestamps remain quarantined (`restricted: true`, `reviewed: false`) because request completion is not bank/broker freshness.

## Provider network policy (Assignment 002)

`src/lib/integrations/network-policy.server.ts` is default-deny, and `providerTransport()` is the only function provider code uses to send a request. On **every request** it enforces:

1. the exact provider host over HTTPS (`sandbox.plaid.com`, `api.snaptrade.com`), no other host, scheme or port;
2. for the real network: refused under test runners (`VITEST`, `NODE_ENV=test`) and CI (`CI`) whatever credentials exist; SnapTrade additionally requires `SNAPTRADE_PAPER_NETWORK_ENABLED=true` and is refused when `NODE_ENV=production`, because its only host serves real brokerage accounts;
3. for an injected transport: allowed only inside a test runner. Passing an explicit HTTP function cannot bypass rules 1 and 2 in production, CI scripts or a developer shell.

The environment is read per request, so a change takes effect on the next request. Setting `VITEST`/`NODE_ENV=test` on a real deployment is an operator-level action outside this control.

### Test network isolation: what is enforced

Enforced in every Vitest worker by `src/test/network-guard.ts`: `net.Socket.prototype.connect` refuses all TCP/TLS connections (this covers `node:http`, `node:https`, `node:net`, `node:tls` and built-in `fetch`), UDP sends are refused, and global `fetch` is a rejecting stub. Local IPC sockets stay allowed so the runner works. Verified locally by reaching the npm registry (HTTP 200) without the guard and being blocked with it.

Not enforced (environment-dependent): child processes (for example `curl`), worker threads that skip the setup file, native addons, and code that restores the original prototypes. Complete isolation needs an OS-level control such as a network-less container or namespace for the test job; this is not configured in CI today.

### SnapTrade credentials in request URLs

SnapTrade's official SDK sends `clientId`, `userId` and `userSecret` as query parameters in commercial-key mode, so the request URL carries credentials by provider design. Over HTTPS the query is encrypted in transit, but URLs can be recorded by TLS-inspecting proxies and provider-side logs. This code never logs or rethrows request URLs or response bodies (covered by tests). Moving credentials out of the URL, or using SnapTrade's personal-key mode, needs provider confirmation and is escalated rather than changed here.

`verify:snaptrade` now requires the test user to appear in a separate, server-owned `SNAPTRADE_APPROVED_PAPER_USER_IDS` allowlist. Previously the script built the allowlist from the same user id it was checking, so the user effectively approved itself.

## Explicit provider acceptance commands

`npm run verify:plaid` requires `PLAID_CLIENT_ID` and `PLAID_SANDBOX_SECRET` supplied securely. It creates only a sandbox synthetic Item, exchanges its sandbox token, reads accounts, synchronizes up to five transaction pages, reports counts only, and removes the test Item in a finally block. A partial page batch is reported as incomplete. If cleanup fails, remove the test Item through the provider dashboard. It never prints credentials or provider response bodies and does not expose a linking route.

`npm run verify:snaptrade` requires `SNAPTRADE_PAPER_NETWORK_ENABLED=true`, the user id listed in `SNAPTRADE_APPROVED_PAPER_USER_IDS`, `SNAPTRADE_TEST_APPROVED=true`, `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY`, `SNAPTRADE_TEST_USER_ID` and `SNAPTRADE_TEST_USER_SECRET`. The operator must first obtain provider confirmation that this is a paper/demo user. It reads existing accounts and positions only and reports counts. This flag is a local operator assertion, not proof of provider approval, and must never derive from a browser request. Do not run it with a real-money user.

SnapTrade HMAC signing requires the **actual server-held** consumer key. A platform proxy placeholder cannot compute HMAC locally; use an approved secure runner/vault integration that can perform signing. Declaring a proxy-only binding does not resolve that requirement. No keys are requested in chat. Neither acceptance command runs during CI, installation or app startup. Their missing-configuration preflight is verified; authenticated provider acceptance remains unrun.

## Transaction ledger

`applyTransactionSync` stages immutable added/modified/removed pages and commits the cursor atomically. It validates user/connection/account ownership, duplicate IDs and cursor races; exact replay is idempotent. Pending transactions remain separate from posted history, and pending-to-posted replacement removes the previous record. `transactionLedgerView` marks stale or incomplete synchronization without treating old transaction dates as inherently stale. This pure helper has fixture tests; durable database persistence remains a real-account prerequisite.
