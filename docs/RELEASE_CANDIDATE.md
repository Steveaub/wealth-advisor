# Fictional-data MVP release candidate

**Branch:** `release/fictional-demo-rc` · **Base:** `main` at `e82552ab4099a2b29fc1be74ecf7adddc9422691` · **Validation date:** October 16, 2026.

This is a working local release candidate for founder review, not an approved public launch, real-account pilot or production financial adviser. Nothing was deployed, merged into main, or connected to a real institution. Existing PR branches were not rewritten or closed.

## Integration provenance and dependency order

The core dependency stack is **#15 → #17 → #18 → #19 → #20 → #21 → #22 → #23 → #25 → #26 → #27**. The UI uses both financial engines, so emergency math precedes the dashboard in this review stack even though the dashboard's issue number is lower. Contracts precede both provider readers; reviewed snapshot application follows those interfaces. This ordering preserves the already-completed implementation rather than rebuilding it.

| PR | Incorporated work |
| --- | --- |
| #14 | Agent security/simplicity standards, founder preferences, staged release gates |
| #15 | Next.js/TypeScript foundation and quality gates |
| #17 / #18 | Freedom and emergency/contribution engines |
| #19 / #20 / #21 | Dashboard, pyramid/scenarios/actions, explicit-save hypothetical onboarding |
| #22 / #23 / #25 | Read-only contracts, Plaid sandbox/transaction ledger, gated SnapTrade test transport |
| #26 / #27 | Reviewed fictional snapshot application and core browser validation |
| #28 | Immutable historical Gemini review of commit `9969c365acf058833a1a16f0fc3dad867e781d7c` |

PR #28 reviews the earlier completed `feat/integrated-mvp` snapshot, not the narrower #27 stack. Its existing conversation, factual demo-data notice and security-check workflow were therefore included from that audited snapshot. The RC's runtime `src/` tree matches that snapshot: there is one implementation of each model/view, not a duplicate feature set. Additional snapshot browser coverage from #26/#27 is retained. Every open input PR head through #28 was checked as an ancestor of this RC. Historical review prose is preserved verbatim; its Windows file links and old test counts describe that review session.

Merges happened only on this newly created integration branch. Founder review can evaluate this single main-based diff; whether it supersedes the individual stack is a founder decision. No automatic closing keywords or merge/closure actions are used.

## Minimal integration corrections

- Resolve overlapping manifest, styles, views and test changes using the audited complete app, retaining the scoped snapshot test and all latest smoke-selector fixes.
- Regenerate Next route validators before TypeScript (`next typegen && tsc --noEmit`), avoiding stale validators after moving between branches with different routes.
- Format the inherited snapshot test to the retained Prettier configuration.
- Make release/status documentation describe the complete RC rather than an earlier scoped PR.

No new dependency, application feature, financial formula or provider permission was introduced for this integration.

## What works, and what is simulated

| Capability | Actual behavior |
| --- | --- |
| Financial calculations | Deterministic typed models with integer-cent inputs, safe-range checks, explicit rate assumptions; ratios use normal numeric modeling and display rounding. No LLM arithmetic. |
| Profile/dashboard/pyramid | Three fictional personas, hypothetical manual input with explicit save, current/desired/projected spending perspectives, separate cash runway, contribution comparisons. No real financial data should be entered. |
| Action follow-through | Selection and self-reported completion in browser session storage. Numeric profiles and notes stay in page memory. A selection never creates a bank instruction. |
| Conversation | Credential-free deterministic self-report proposals, evidence labels, accept/correct/delete and cancellation controls. Optional AI only selects approved follow-up templates using category labels; disabled unless the operator enables it and the user opts in. Actual model calls remain unverified. |
| Connections | Consent/classification/review/disconnect of explicitly fictional account fixtures. Reviewed values update separate portfolio and cash models. No financial institution is connected. |
| Provider adapters | Existing server-only Plaid sandbox lifecycle/read/sync and signed SnapTrade approved-test read transports; mocked tests only. No public credential-bearing provider routes or durable token vault. No provider acceptance command was invoked during RC validation. |
| Monitoring | Opt-in simulated lower-paycheck example only. No live monitoring, scheduled messages, notifications, transfers, trading or billing. |
| Data notice | `/privacy` factually describes demo storage, message processing and conditional model sharing. It is not a legal/privacy certification or proof that a host's logging is configured. |

## Current validation

| Check | Result |
| --- | --- |
| Frozen `npm ci --cache /workspace/.npm-cache --no-fund --no-audit` | Passed |
| `npm run format:check` / `npm run lint` | Passed; no lint warnings |
| `npm run typecheck` | Passed, including regenerated route validators |
| `npm test` | **91 passed, 12 files; zero skipped or failed** |
| `npm run build` | Passed: `/`, `/privacy`, not-found page and Node conversation route |
| System Chromium `npm run test:e2e` | **24 passed across desktop/mobile; zero skipped or failed** |
| Gitleaks 8.30.1 `npm run check:secrets` | No known secret-pattern findings in scanned local history/source; full redaction, reports outside checkout |
| `npm audit --omit=dev` | Exit 0; zero findings |
| Full `npm audit` | Exit 1; five HIGH dependency entries for one known unpatched development-tool advisory, #24 |

Browser tests cover profile edits, invalid/oversized inputs, rate/model presentation, pyramid, plan selection/completion/refresh/delete, consented simulation, conversation evidence/correction/deletion and in-flight clearing, fictional import classification/revocation, viewport/keyboard basics, and the demo-data notice. Specific numerical checks include 2.0 funded months versus 6.0 cash runway; changing spending to $50k produces 4.0 funded months with cash unchanged; moving the fictional $30k cash classification to investment produces about 2.1 funded months and 0.0 cash runway, then reset restores 2.0/6.0.

Security limits: Gitleaks detects known patterns, not all possible secrets; ignored dependencies/generated files and external symlink targets are excluded from the source snapshot. GitHub secret-scanning/push-protection status was not established by available repository metadata. Basic browser layout/keyboard tests are not a complete accessibility audit. No actual provider, external model, hosted URL, database tenant isolation or certified security/legal review is claimed.

## Remaining risks and preview launch steps

1. **Founder review/approval:** review this RC, Gate A in [RELEASE_GATES.md](RELEASE_GATES.md), the factual data notice, and open dependency risk #24. Main remains unchanged.
2. **Hosting and support:** choose a Node 24-compatible Next.js preview host/project and a genuine support/contact route. Review actual host logging/retention; do not invent legal-entity details or claim that hosting collects nothing. These are missing inputs for sharing a public demo.
3. **After separate preview authorization:** deploy this exact reviewed branch/commit with `npm ci`, `npm run build` and the host's Next.js runtime (`npm run start` on a Node server). Keep `AI_FOLLOWUP_ENABLED=false`, omit model/provider secrets and set `APP_ORIGIN` to the exact preview HTTPS origin without a trailing slash. No database or financial API access is needed. Prefer host-level access protection for initial founder review.
4. **Verify before sharing:** run the acceptance walkthrough against the actual HTTPS URL on desktop/mobile; check fictional notices, data notice, reset, chat fallback, imports and response headers. Record real URL/commit/results only after verification. No deployment was performed by this task.

The unpatched development lint chain is `eslint-config-next → @next/eslint-plugin-next → fast-glob → micromatch → braces@3.0.3`, advisory GHSA-vfj7-8cjw-p6xm. Current production dependencies audit clean; no application route imports this parser. The full development audit is not clean. No force downgrade, suppressed finding or checksum bypass was used. Track #24 and assess CI/developer exposure before merge/release.

Do not enable paid AI on an Internet-facing service without distributed gateway abuse/cost controls; the current 60/minute limiter is per instance. Real accounts additionally require provider entitlements, authentication, encrypted durable per-user credentials, retention/revocation/deletion, actual negative isolation tests, privacy/security/legal review and founder sign-off. Gates B–D remain unsatisfied and are unnecessary for a credential-free fictional preview.
