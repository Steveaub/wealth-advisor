# Architecture Proposal — AI Wealth Advisor

**Status:** Proposed design; stack not yet decided. Minimize components for the first demo; design extension points for a real fintech company.

## 1. Proposed deployment shape

- **UI:** Next.js (App Router), React, TypeScript, responsive design; server-side rendering where useful.
- **Server:** Next.js route handlers/server functions for MVP; dedicated backend only when genuine operational separation is needed.
- **Financial rules package:** pure TypeScript functions; explicit typed inputs/outputs, version numbers, no LLM arithmetic.
- **Persistence:** Initial fictional data in code; optional Supabase PostgreSQL with Auth/RLS once persistence is justified; avoid collecting sensitive customer data prematurely.
- **AI integration:** server-only gateway, provider-agnostic interface, structured outputs validated by schema, bounded retrieval of minimum necessary user context.
- **CI/testing:** GitHub Actions; Vitest for financial rules, Playwright for main journey, lint/typecheck/dependency checks.
- **Deploy:** Vercel or equivalent; preview deployments gated, production separated; no secret tokens in the browser.

## 2. Logical modules

`profile` (fictional / manual input) → `financial-calculators` (Freedom + Emergency) → `insights` (rule-based proposal) → `presentation` (time-based dashboards) → `action-plans` (user-selected, not executed)

Optional `conversation` input flows via a server-only **materiality/extraction gate** to proposed `profile-facts`, not directly to trusted financial calculations until checked. Model output is explanatory or a *proposed* data mutation; calculators verify inputs.

Future modules isolated behind contracts: `account-aggregation`, `notifications`, `monitoring`, `consent`, `automation-policy`, `execution-partner`, `audit-log`, `emergency-mode`, `benefits-assistance`. Do not implement speculative abstractions prematurely.

## 3. Data contract concepts

- `FinancialProfile`: user_id, household assumptions, annual goal spending, income kind, current essentials, discretionary categories, investment assets, emergency cash, debt, updated_at, source type.
- `FinancialCalculation`: rule_version, input snapshot, numeric result, disclaimers, calculated_at.
- `ProfileClaim`: claim_id, field, value, source (manual, self_report, provider, computation), evidence pointer, confidence, is_confirmed, timestamp, expiry/review date.
- `Goal`: type, target, horizon, user language, priority.
- `PlanScenario`: scenario inputs, assumptions, result, risks and confidence notes.
- `Action`: user choice, due date, status, and check-in history.
- `PermissionGrant` (future): scoped purpose, accounts, max transfer, recipients, time bounds, renewal/revocation.
- `AuditEvent` (future): who/what/why/when, before/after, outcome, idempotency key, no secrets.

## 4. Security and safety boundaries

- Never send passwords, provider access tokens, SSNs, full bank account numbers, API keys, or raw bank credentials to a language model.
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

Native mobile, paid subscriptions, real aggregation provider, actual AI inference cost control, identity and risk checks, legal entity structure, regulatory partner or RIA model, bank/broker execution and human support workflows all need focused design and user evidence before commitment.
