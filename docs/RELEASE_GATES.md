# Release Gates — Security, Privacy, Consumer Trust and Simplicity

**Status:** Engineering/release checklist, not a legal opinion, certified security audit or claim of compliance. Reviewed October 16, 2026. The founder, qualified security reviewers and appropriate US counsel must determine which laws and provider agreements actually apply. The November 2 YC deadline does not waive any gate.

## Core rules — all code, all agents

- **Never expose secrets:** no API keys, bearer tokens, Plaid/SnapTrade secrets, Supabase service-role keys, private keys, real credentials or personally identifiable financial data in commits, Git history, screenshots, test fixtures, client bundles, generated reports, PR descriptions, analytics, logs, AI prompts or CI artifacts. A private repository is **not** a safe secret store.
- Use ignored `.env.local` or local equivalents and backend environment/secret managers. Commit only `.env.example` with fake placeholders. Keep browser-exposed public variables limited to genuinely public values. Rotate and revoke accidentally exposed keys; removal from HEAD does not remove old Git history.
- Before merging a PR: inspect the diff for secrets/PII; run available automated secret scanning and dependency/security checks; check secure defaults, input validation, sessions, authz, API scopes, SSRF/XSS/CSRF/injection risks and cross-user data access. Enable GitHub secret scanning/push protection where available; verify rather than assume enabled.
- Keep code lean: smallest maintainable tested solution; reuse working modules; justify every production dependency; avoid speculative frameworks, duplicated utility layers or false mock integrations. Do **not** remove necessary safety checks or tests just to reduce lines.
- PRs must describe security/privacy impact, new dependencies, tests run and failed/unrun, and which release gate applies. Block critical auth, data exposure or insecure payment defects regardless of deadline.
- Document owners for incident response and security reporting before real data. If secrets/data are exposed: stop unsafe access, revoke/rotate, assess leaked repositories/history/logs/artifacts, preserve incident evidence appropriately, notify provider/security leads and assess legal notification obligations. Do not paste leaked keys into issues or chats.

## Gate A — public fictional-data demo

**Permitted:** Public demonstration with explicitly fictional profiles and simulation-only recommendations; limited/no registration and no real account linking or billing.

- [ ] Build, lint/typecheck, unit tests and demo journey pass; provenance, disclaimers and mathematical assumptions shown.
- [ ] No real credentials, user financial records, misleading live-account claims, or public debug endpoints; secrets exclusively server-side.
- [ ] Clear product identification, support/contact route and honest disclosure of what works versus simulated data.
- [ ] If any personal information or analytics are collected, provide truthful, accessible notice and any applicable consent/control mechanism. Do not claim zero collection when hosting/analytics actually collect identifiable data.
- [ ] Verify basic accessibility and truthful demo claims; do not present the demo as a regulated financial adviser or bank.

**README.md** explains the software to developers; it is **not** a consumer-facing privacy policy, terms of use or security certification.

## Gate B — real user profiles or read-only connected bank/brokerage accounts

**Do not activate until all relevant controls below are implemented, tested and reviewed.**

- [ ] Provider eligibility/production entitlement, legal agreements, approved scopes and account linking terms verified. Read-only only; no transfer/trading permission or user bank password handling.
- [ ] Strong authentication; scoped sessions; backend-only OAuth/token exchange and encrypted tokens; restricted admin/service access; per-user authorization on **every** record/API route; tenant-isolation and IDOR tests.
- [ ] Explicit purpose-specific consent, source/last-sync display, incomplete-data warnings, supported revocation/disconnect and secure deletion policies; link only accounts user chooses.
- [ ] Privacy notice accurately describes collection, use, retention, service providers/AI sharing, rights and contact process; terms and applicable required financial-data notices reviewed. Don't invent legal-entity details or paste boilerplate that doesn't describe deployed practice.
- [ ] Minimize collection and retention; encrypt in transit/at rest; appropriate backups, incident response, monitoring without PII logs; verified retention/deletion and incident escalation.
- [ ] Vendor webhooks (if used) signature-verified and replay-safe; external merchant/transaction content treated as untrusted; no raw datasets transmitted to LLMs by default. Test abuse, reconnect, stale, missing and duplicate data.
- [ ] Assess whether FTC GLBA Safeguards Rule, privacy and breach notification laws, state-specific consumer rights, investment-adviser/SEC or state rules and applicable data aggregation agreements cover the business activities. Obtain **qualified professional advice** before offering potentially regulated advice or collecting real financial data.
- [ ] **Blocker: saved-session validation of imported facts.** `parseStored` in `src/lib/state/persistence.ts` accepts `provider_import` / `proposedBy: 'provider'` ledger facts; only the advisor request guard (`state-wire.ts`) refuses them. Before any route or screen can put imported facts in the ledger, a saved session must not be able to carry forged or stale imported facts. Re-validate them against server-side import records, or refuse them on load, with tests (issue #73).
- [ ] **Blocker: hosted session-authorization compatibility (issue #77, S3.2a).** Saved profiles are reachable only through database RPCs that authorize the session against Supabase Auth's internal tables. Before any profile API is live on a hosted project, run the hosted acceptance checks in `docs/AUTH_PERSISTENCE_PLAN.md` ("S3.2a as built") on that project and record the evidence; repeat after Supabase Auth or Postgres upgrades.
- [ ] Founder approves real-account activation after documented security and legal/provider gate results. Missing a gate means **sandbox only**.

## Gate C — paid subscription or trial converting to paid

In addition to Gates A/B as applicable:

- [ ] Legal/consumer-review of pricing, recurring billing, free-trial conversion, auto-renewal, required reminders/notices and applicable states/jurisdictions.
- [ ] Material price, frequency, renewal terms and charge timing clearly displayed before billing info/charge; record express informed consent where required.
- [ ] Implement an **actual working, easy-to-find cancellation flow**, with confirmation, verified charge stoppage, correct effective dates, and customer-accessible billing status. Do not ship a fake/inert cancellation button.
- [ ] Use vetted payment processor and hosted payment UI to avoid storing card details; validate payment webhooks and test cancellation/failed payment/refund flows; give support contact and receipts/records as legally required.
- [ ] Check US federal ROSCA plus relevant state subscription laws, e.g. California's Automatic Renewal Law. The FTC's 2024 expanded Click-to-Cancel Rule was **vacated in July 2025**; do not cite it as an operative nationwide rule. Existing ROSCA and state protections remain relevant.
- [ ] Publish accurate consumer Terms of Service, privacy notice and financial disclosures when relevant, with accessible links in the app and onboarding. Get counsel review for real-world terms, not generated legal-text assertions.

## Gate D — regulated advice, trades, transfers and proactive actions

**Not part of initial MVP.** Require separate regulatory/custody/partner analysis, suitability/fiduciary obligations as applicable, account-specific permissions, human approval for material actions, deterministic financial safety limits, transaction idempotency/audit and incident procedures. No implied authority from read-only account access.

## Reviewer handoff — independent agent roles

- **Codex:** build and run validation; own secret scanning, secure implementation, dependency discipline and tests.
- **Claude:** independent review of financial correctness, threat boundaries, API scopes, auth and authorization; also evaluate unnecessary complexity.
- **Gemini:** *read-only by default* second review focusing on overengineering, duplicate code, dependency sprawl and security regressions; cite exact file/line and recommend deletions, tests or fixes. No automatic mass refactors or merges.
- **ChatGPT/founder:** reconcile reviewer findings against product requirements, authorize risk decisions and actual launch stage. No AI may self-certify regulatory compliance.

## Primary legal/security references to re-check before activation

- FTC, Safeguards Rule guide: https://www.ftc.gov/business-guidance/resources/ftc-safeguards-rule-what-your-business-needs-know
- FTC, Consumer Privacy: https://www.ftc.gov/business-guidance/privacy-security/consumer-privacy
- FTC, ROSCA and recurring billing: https://www.ftc.gov/legal-library/browse/statutes/restore-online-shoppers-confidence-act
- FTC, Negative Option Rule history: https://www.ftc.gov/legal-library/browse/rules/negative-option-rule
- Federal Register (March 2026), notes vacation of 2024 Click-to-Cancel Rule: https://www.govinfo.gov/content/pkg/FR-2026-03-13/html/2026-04952.htm
- California AG, Automatic Renewal Law: https://oag.ca.gov/node/608083
- GitHub, secret leakage and remediation risks: https://docs.github.com/en/code-security/concepts/secret-security/secret-leakage-risks

**These sources provide starting points, not a complete 50-state, federal or cross-border legal inventory.**
