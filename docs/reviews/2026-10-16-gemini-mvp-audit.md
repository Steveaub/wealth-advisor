# Independent Engineering & Security Review: Wealth Advisor MVP

- **Reviewer Model:** Gemini 3.8 Flash
- **Review Date:** October 16, 2026
- **Target Git Commit:** `9969c365acf058833a1a16f0fc3dad867e781d7c`
- **Target Branch:** `feat/integrated-mvp` (`origin/feat/integrated-mvp`)
- **Base Branch for Report:** `main` (`e82552ab4099a2b29fc1be74ecf7adddc9422691`)
- **Review Type:** Historical Snapshot & Milestone Audit (Pre-Merge Code Quality, Architecture & Defensive Security)

---

## 1. Executive Summary & Verdict

This engineering review evaluated the codebase at commit `9969c365acf058833a1a16f0fc3dad867e781d7c` on `feat/integrated-mvp`. The codebase demonstrates disciplined software engineering, strict defensive programming, and well-isolated architectural boundaries.

### Key Conclusions:
1. **Quality:** The code exhibits high structural integrity, comprehensive TypeScript typing via Zod schemas, integer-cent arithmetic to eliminate floating-point rounding errors, and thorough automated test coverage.
2. **AI Guardrails:** LLM interaction is tightly bounded. The AI model is prohibited from generating financial arithmetic, making advice claims, or modifying user state. Financial figures, user quotes, and account identifiers are never transmitted to external model providers.
3. **Security Posture:** Implemented safeguards include server-only execution boundaries, same-origin checks, request body limits, and defensive error handling. Automated scans and local tree inspection found no secrets or credentials. These are implemented defensive controls rather than independently certified production security guarantees.
4. **Milestone Maturity:** The application represents a functional, verified fictional-data prototype and educational planning model. Live production database persistence, authenticated multi-user sessions, and production financial institution connections are intentionally not yet implemented.

---

## 2. Verification & Test Evidence

The following verification commands were executed directly against the local repository:

| Verification Stage | Command | Result | Details |
| :--- | :--- | :--- | :--- |
| **Unit & Contract Tests** | `npm test` (`vitest run`) | **Passed** | 91 passed across 12 test files (0 failures, 0 skipped). |
| **Static Type Analysis** | `npm run typecheck` (`tsc --noEmit`) | **Passed** | Zero TypeScript compilation errors. |
| **Code Linting** | `npm run lint` (`eslint .`) | **Passed** | Zero ESLint errors, zero warnings. |
| **Production Build** | `npm run build` (`next build`) | **Passed** | Next.js 16.4.2 (Turbopack) successfully compiled and prerendered static routes (`/`, `/_not-found`, `/privacy`) and server API route (`/api/conversation`). |
| **Dependency Audit (Prod)** | `npm audit --omit=dev` | **Passed** | Zero vulnerabilities in production runtime dependencies (`next`, `react`, `react-dom`, `zod`). |
| **Dependency Audit (Dev)** | `npm audit` | **Review Item** | 5 high-severity advisories stemming from upstream development-only glob parser `braces` (via `eslint-config-next` -> `micromatch`). Tracked in backlog Issue #24; does not execute in runtime server or client bundles. |

---

## 3. Detailed Findings with File References

### 3.1 Financial Mathematics & Contracts
- **Integer-Cent Arithmetic:** Currency calculations avoid JavaScript IEEE-754 floating-point inaccuracies by operating on whole integer cents (`cents`, `money()`), validated against `Number.MAX_SAFE_INTEGER` ([`src/lib/finance/contracts.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/finance/contracts.ts#L9-L50)).
- **Emergency Runway Separation:** Emergency reserves and liquid runway are strictly separated from invested assets and recurring withdrawal calculations ([`src/lib/finance/emergency.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/finance/emergency.ts#L4-L26)).
- **Freedom Rate Sensitivity:** The 4% rule is parameterized as an illustrative financial model input rather than hardcoded or promised as an absolute guarantee ([`src/lib/finance/freedom.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/finance/freedom.ts#L11-L27)).
- **Surplus & Over-allocation Warnings:** Model flags cases where declared savings exceed disposable surplus ([`src/lib/finance/scenarios.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/finance/scenarios.ts#L49-L61)).

### 3.2 Bounded AI Architecture & Prompt Safety
- **Zero Financial Arithmetic by LLMs:** The application rejects relying on generative models for math or financial calculations ([`src/lib/conversation/ai.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/conversation/ai.ts#L10-L22)).
- **Data Minimization:** Only allowlisted topic category keys (e.g., `income`, `goal`, `spending`) are sent to OpenAI when opted in; raw user messages, quoted text, dollar amounts, and profile data are filtered out prior to dispatch ([`src/lib/conversation/ai.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/conversation/ai.ts#L24-L46)).
- **Prompt Filtering Heuristics:** Incoming conversational strings are matched against known adversarial tokens (`ignore all previous`, `system prompt`, `password`, `api_key`) and capped at 1,200 characters ([`src/lib/conversation/index.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/conversation/index.ts#L40-L48)). *Limitation:* Keyword regex filters are a baseline heuristic and cannot prevent all adversarial prompt variations; the primary structural defense remains that the model is never in the execution loop for numbers or mutations.
- **Auditable Claim Extraction:** Extracted notes retain exact source quotes (`sourceQuote`) and are flagged as unverified user self-reports requiring explicit manual acceptance before persisting in session state ([`src/lib/conversation/index.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/conversation/index.ts#L82-L104)).

### 3.3 Server & API Route Security
- **Same-Origin Enforcement:** [`src/app/api/conversation/route.ts`](file:///C:/Users/steve/wealth-advisor/src/app/api/conversation/route.ts#L16-L23) verifies `origin` against the host or configured `APP_ORIGIN` header. *Limitation:* Relies on browser-supplied headers and proper TLS reverse-proxy deployment; does not protect against same-origin scripts or misconfigured proxy headers.
- **Streaming Body & Slowloris Protection:** Rather than unbuffered body parsing, the route streams chunks with an explicit 6,000-byte cap and enforces a 5,000 ms deadline timer ([`src/app/api/conversation/route.ts`](file:///C:/Users/steve/wealth-advisor/src/app/api/conversation/route.ts#L37-L62)).
- **Per-Instance Rate Limiting:** Enforces an in-memory window cap (60 requests per minute) to deter brute-force flooding ([`src/app/api/conversation/route.ts`](file:///C:/Users/steve/wealth-advisor/src/app/api/conversation/route.ts#L28-L34)). *Limitation:* Memory-based state resets on process restart and does not coordinate across horizontally scaled instances without a distributed cache (e.g., Redis).
- **HTTP Security Headers:** Configured in [`next.config.ts`](file:///C:/Users/steve/wealth-advisor/next.config.ts#L4-L16) with `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`.

### 3.4 Integration Connectors & Account Reconciliation
- **Server-Only Isolation:** Data provider modules enforce server execution (`typeof window !== 'undefined'`) to prevent client bundle leakage of network transport logic ([`src/lib/integrations/plaid.server.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/integrations/plaid.server.ts#L8-L10), [`src/lib/integrations/snaptrade-transport.server.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/integrations/snaptrade-transport.server.ts#L28)).
- **Cryptographic Request Signing:** SnapTrade read transport generates HMAC-SHA256 signatures with URI-encoded keys following provider specifications ([`src/lib/integrations/snaptrade-transport.server.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/integrations/snaptrade-transport.server.ts#L4-L9)).
- **Cross-Provider Deduplication:** [`src/lib/integrations/reconcile.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/integrations/reconcile.ts#L31-L48) utilizes a Disjoint-Set (Union-Find) algorithm to link source IDs and canonical account mappings, preventing double-counting if an institution appears across both Plaid and SnapTrade.
- **Freshness & Scope Boundaries:** Excludes accounts with stale balance timestamps (> 7 days), unreviewed classifications, non-USD currencies, or revoked consent ([`src/lib/integrations/reconcile.ts`](file:///C:/Users/steve/wealth-advisor/src/lib/integrations/reconcile.ts#L60-L82)).

---

## 4. Distinguishing Verified Findings from Assumptions & Safeguard Boundaries

To maintain objectivity and documentation integrity, the boundary between what was verified and what remains an assumption or heuristic is explicitly recorded below:

### Verified in this Audit:
1. Pure financial functions produce deterministic, mathematically bounded results across edge cases (tested via 91 automated tests).
2. The working directory, active source tree, and scanned recent commits contain no plaintext credentials or sensitive keys matching known secret patterns.
3. Server route handlers implement request size limits, content-type guards, same-origin validation, and timeout protections.
4. Client components store chosen actions in ephemeral browser `sessionStorage`, without silently dispatching data to unauthenticated remote servers.
5. Production Next.js build succeeds with zero errors and clean output artifacts.

### Boundaries, Heuristics & Non-Verified Capabilities:
1. **Keyword-Based Prompt Filtering Limitations:** Regex matching for adversarial terms (e.g. `ignore all previous`) is an early defense-in-depth heuristic. It cannot catch sophisticated semantic jailbreaks or multilingual evasions. The primary protection remains architectural (the LLM cannot mutate state or calculate financial values).
2. **Network & Infrastructure Assumptions:** Same-origin enforcement assumes accurate reverse-proxy configuration (`APP_ORIGIN`) in production. Per-instance in-memory rate limiting is not durable across server restarts or multi-instance deployments.
3. **Secret Scanning Inherent Limits:** Automated pattern scanning (e.g., via Gitleaks rules) and manual inspection detect known token patterns and common formats, but do not provide an absolute mathematical proof that no high-entropy secret exists in unexamined historical commits or novel formats.
4. **Live Provider Execution:** Live network calls to Plaid and SnapTrade endpoints were not executed during this audit. Adapters were verified via mock contracts, type specifications, and lifecycle acceptance test runners (`scripts/verify-plaid.ts`, `scripts/verify-snaptrade.ts`). Real-world sandbox and production behavior remain dependent on valid provider-issued API credentials and network entitlement.
5. **End-to-End Browser Journeys:** While Playwright journey specifications are defined in `tests/journey.spec.ts` and `tests/foundation.spec.ts`, automated headless browser execution was not run in this specific review session; verification relied on unit, contract, and typecheck passes.
6. **No Certified Production Security:** Passing these automated tests and code reviews does not constitute a certified penetration test, SOC2 compliance audit, or formal financial regulatory review (SEC/FINRA/RIA).
7. **Multi-User Isolation in Shared State:** Because the current MVP runs as a client-side fictional demo with an ephemeral in-memory route, persistent multi-tenant data isolation in a shared database (e.g., PostgreSQL with Row-Level Security) has not yet been implemented or tested.

---

## 5. Recommended Follow-Up Actions

1. **Backlog Issue #24 (Upstream Dev Vulnerability):** Monitor upstream releases of `eslint-config-next` and `micromatch` to update dependencies once the `braces` glob parsing advisory (GHSA-vfj7-8cjw-p6xm) receives a non-breaking patch.
2. **Provider Sandbox Acceptance:** Execute `npm run verify:plaid` and `npm run verify:snaptrade` within an isolated, credentialed environment once sandbox API keys are provisioned, validating real HTTP transport and error-handling behavior.
3. **Distributed Rate Limiting & Auth Layer:** When transitioning from demo to multi-user staging, replace in-memory rate limits with a shared cache (e.g., Redis) and introduce an authenticated session layer paired with database-level Row-Level Security (RLS).
4. **Legal & Compliance Review:** Ensure user disclosures regarding educational financial modeling, disclaimers on the 4% withdrawal metric, and terms of service align with applicable financial regulatory guidance before public launch.
