# Architecture Proposal — AI Wealth Advisor

> **Wealth Advisor 2.0:** the approved architecture for the November 2 demonstration, with contracts, scope and acceptance criteria, is in [`WEALTH_ADVISOR_2_ARCHITECTURE.md`](WEALTH_ADVISOR_2_ARCHITECTURE.md). This document remains the long-term proposal, especially for integrations.

**Status:** Proposed design; stack not yet decided. API-first integration and read-only sandbox connectivity are early engineering priorities. Minimize components while designing safe extension points for a real fintech company.

## 1. Proposed deployment shape

- **UI:** Next.js (App Router), React, TypeScript, responsive design; server-side rendering where useful.
- **Server:** Next.js route handlers/server functions for MVP; dedicated backend only when genuine operational separation is needed.
- **Financial rules package:** pure TypeScript functions; explicit typed inputs/outputs, version numbers, no LLM arithmetic.
- **Persistence:** Initial fictional data in code; optional Supabase PostgreSQL with Auth/RLS once persistence is justified; avoid collecting sensitive customer data prematurely.
- **AI integration:** server-only gateway, provider-agnostic interface, structured outputs validated by schema, bounded retrieval of minimum necessary user context.
- **Financial data APIs:** small server-side read-only adapter contracts, with Plaid (banking/transactions) and SnapTrade (brokerage holdings) as *initial candidates to verify*, not assumed universal providers. Use sandbox fixtures before enabling real accounts; normalize data before it reaches calculators or AI.
- **CI/testing:** GitHub Actions; Vitest for financial rules, Playwright for main journey, lint/typecheck/dependency checks.
- **Deploy:** Vercel or equivalent; preview deployments gated, production separated; no secret tokens in the browser.

## 2. Logical modules

`profile` (fictional / manual input) → `financial-calculators` (Freedom + Emergency) → `insights` (rule-based proposal) → `presentation` (time-based dashboards) → `action-plans` (user-selected, not executed)

Optional `conversation` input flows via a server-only **materiality/extraction gate** to proposed `profile-facts`, not directly to trusted financial calculations until checked. Model output is explanatory or a *proposed* data mutation; calculators verify inputs.

Read-only import path: `user consent + provider authorization` → `server-side provider adapter` → `normalized account/holding/transaction records` → `dedupe + classifications + freshness/quality checks` → `reviewable unified profile snapshot` → `deterministic financial calculations` → `insights/action workflow`. Model prompts get minimal validated, user-authorized derived context—not raw provider tokens or entire unfiltered transaction histories. Manual/fictional data use the same normalized calculator inputs.

Near-term `read-only-account-connectors` and `connection-consent` should be small real modules. Future modules isolated behind contracts: `notifications`, `monitoring`, `automation-policy`, `execution-partner`, `audit-log`, `emergency-mode`, `benefits-assistance`. Do not implement speculative abstractions prematurely.

## 3. Data contract concepts

- `FinancialProfile`: user_id, household assumptions, annual goal spending, income kind, current essentials, discretionary categories, investment assets, emergency cash, debt, updated_at, source type.
- `ExternalConnection` (early): internal user ID; provider; consent scope; connection status; server-side credential reference; linked date; last-successful-sync; revoked_at. No tokens in frontend, AI context, logs or repo.
- `NormalizedAccount` (early): internal account ID, provider/source IDs, institution, holder context, type/subtype, currency, posted/available balances where offered, liability sign rules, timestamp, verification/classification status, dedupe identity. Treat identifiers as sensitive.
- `NormalizedHolding` / `NormalizedTransaction` (early): account ID, source IDs, as-of time, amount/quantity/value, category/security identifiers if available, pending flags, provenance, coverage gaps and possible duplicates. No invented cost basis or prices.
- `FinancialSnapshot` (early): reconciled totals and exclusions with source timestamps and user-confirmed overrides; review before influencing advice.
- `FinancialCalculation`: rule_version, input snapshot, numeric result, disclaimers, calculated_at.
- `ProfileClaim`: claim_id, field, value, source (manual, self_report, provider, computation), evidence pointer, confidence, is_confirmed, timestamp, expiry/review date.
- `Goal`: type, target, horizon, user language, priority.
- `PlanScenario`: scenario inputs, assumptions, result, risks and confidence notes.
- `Action`: user choice, due date, status, and check-in history.
- `PermissionGrant` (future): scoped purpose, accounts, max transfer, recipients, time bounds, renewal/revocation.
- `AuditEvent` (future): who/what/why/when, before/after, outcome, idempotency key, no secrets.

## 4. Security and safety boundaries

- Never send passwords, provider access tokens, SSNs, full bank account numbers, API keys, or raw bank credentials to a language model.
- Read-only consent must be explicit and revocable per source; do not request payment or trading scopes. Verify institution/provider authorization flows and accepted terms. Store provider tokens only on server with encryption/secret management and scoped access; rotate/revoke as supported.
- Normalization must handle multi-provider overlap, duplicate accounts, different currency/account labels, delayed balances, stale syncs, incomplete holdings, pending transactions, ownership mismatches and provider outages before producing portfolio or net-worth totals.
- Gate any real-account pilot on authentication, per-user isolation tests, secure persistence, least-privilege OAuth/linking flows, privacy disclosures, data retention/deletion, error/reconnect handling, and explicit founder approval. No raw customer data in sample personas, fixtures, analytics, issue text or CI.
- All AI provider calls from server; redact/log-minimize, enforce retention and user consent. Treat bank merchant strings, emails and retrieved webpages as untrusted data (prompt injection prevention).
- If using Supabase: RLS everywhere customer data exists, policies test users cannot read others' data, rotate/separate service roles.
- Auth and authorization distinct: users must be authenticated before accessing private data; irreversible/regulated actions need scope-specific authorization and often new confirmation.
- AI can recommend and prepare, but cannot directly invoke money movement without deterministic policy checks, partner permissions, verification and human approval flows where needed.
- Encrypt data at rest/in transit, audit sensitive operations, maintain data deletion/export pathways and incident procedures.

## 5. Multi-provider workflow

- GitHub is canonical: PRD, architecture, financial rules, decisions, code and tests.
- `AGENTS.md` instructs Codex and other agents; `CLAUDE.md` points Claude Code to the same truth. Neither chat transcript is the authority.
- Each issue specifies outcome, owner branch, acceptance tests, boundaries and documentation to update.
- Coding agent authors small PR; another agent reviews correctness, security and coverage; founder accepts product behavior; CI verifies.
- Agents must not change the same files in parallel unless isolated worktrees and integration ownership are explicit.

## 6. Architecture decisions deferred intentionally

Native mobile, paid subscriptions, final bank/broker aggregator choice and commercial terms, actual AI inference cost control, identity and risk checks, legal entity structure, regulatory partner or RIA model, bank/broker execution and human support workflows all need focused design and user evidence before commitment. Validate provider coverage, read-only capabilities and costs in parallel with core MVP development.

## Security and code economy — cross-agent standards

Refer to `docs/RELEASE_GATES.md` for launch stages and mandatory evidence. All engineering agents (Codex, Claude and Gemini reviewers included) are responsible for secret leakage checks, secure token lifecycle, tenancy isolation, permission scopes, consent and deletion, untrusted third-party inputs and minimal logging. Vendor SDKs remain server-side; financial customer data must not appear in AI prompts unless purpose-limited and affirmatively authorized.

Prefer existing Next.js capabilities and small provider adapters over extra services and speculative architecture. New dependencies require a clear justification and maintenance/security review. An independent Gemini review should identify safe deletions, duplicated logic and unneeded complexity; it does not automatically rewrite files. No production bank linking, paid checkout or legal promises before their gates are satisfied.

