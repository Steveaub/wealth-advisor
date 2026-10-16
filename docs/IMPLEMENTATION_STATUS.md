# Implementation status — October 16, 2026

## Verified outcome

The integrated fictional-data MVP works locally on branch `feat/integrated-mvp`. A separate `feat/1-app-foundation` branch contains the initial Issue #1 foundation. `main` is unchanged; no merge or production deployment has occurred.

Next.js/React/TypeScript, minimal Zod validation, integer-cent pure financial models, three fictional personas, reviewed hypothetical inputs, lifestyle perspectives and sensitivity scenarios, cash runway/pyramid, allocation choices, browser-session action tracking, reviewable conversation notes, fictional account classification/imports, and consented simulated check-ins are implemented. AI selects bounded follow-up templates only; it does not author financial arithmetic. Provider transports are server-only and not exposed by anonymous app routes.

## Validation evidence

- `npm ci --cache /workspace/.npm-cache --no-fund --no-audit`: clean lockfile installation passed; the subsequent `tsx` acceptance-runner dependency was added with its lockfile.
- `npm run check`: lint, TypeScript, **79 unit/API tests in 7 files**, and optimized production build passed. No tests in that run were skipped or expected failures.
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium npm run test:e2e`: **20 tests passed**, split across desktop and mobile Chromium. No tests skipped. Tests use a fresh production server, not a preexisting process.
- `npm run format:check` and `git diff --check`: passed.
- Provider/model transports are mocked in automated tests; actual provider/model connectivity is **unrun**.
- `npm run verify:plaid` and `npm run verify:snaptrade`: missing-configuration preflight returns exit 2 before any provider request. This is a confirmed external prerequisite, not an authenticated acceptance pass.
- Visual inspection performed at desktop and mobile widths. No formal accessibility certification, Safari/Firefox validation, hosted smoke test or real-user research is claimed.

Independent reviews identified and resolved projection-overflow crashes, reserve-refill timing when the buffer is already funded, transitive duplicate-account counting, refresh action restoration/provenance, Next request-origin normalization, and late conversation-response restoration after deletion. Regression tests cover these cases.

## Backlog progress

These are repository **W-identifiers**, not assumed GitHub issue numbers. GitHub API reads were blocked, so mapping to the latest Issues #1–#12 and their discussions remains unverified.

| Repository backlog | Implementation and evidence | Remaining |
| --- | --- | --- |
| W-001 foundation / requested Issue #1 | Next.js, responsive fictional demo, lockfile, CI, lint/typecheck/Vitest/Playwright and secure defaults; foundation branch pushed | PR creation/review; hosted preview |
| W-002 freedom math | Validated pure models, rate sensitivities, published golden examples, zero/overflow cases | Review/merge |
| W-003 dashboard | Current, desired and 10-year spending frames, target/gap, assumptions, separate cash metric | Hosted acceptance |
| W-004 emergency math | Reduced budget, cash runway, target/shortfall, zero-surplus and household context | Review/merge |
| W-005 pyramid/choices | Three levels and contribution alternatives; obligations earmarked first | Review/merge |
| W-006 onboarding | Three fictional personas and accessible hypothetical inputs; invalid/inconsistent surplus rejected | Review/merge |
| W-007 integrated demo | End-to-end mobile/desktop acceptance, README/scripted journey | Hosted URL and deployed acceptance |
| W-008 conversation | Self-report provenance/review/corrections/delete; labeled fallback; guarded opt-in AI transport | Secure AI credential, gateway controls, actual model verification |
| W-009 follow-through | Scenario selection, self-reported completion, session restoration/delete | Real retention evaluation; no reminders actually sent |
| W-010 research | Interview guide and evidence sheet | Founder segment/outreach choices and genuine sessions; zero participants claimed |
| W-011 monitoring demonstration | Explicit opt-in simulated single-paycheck check-in; no crisis inference | No live monitoring planned in this demo |
| W-012 collaboration | CI, bug template, PR template and review/handoff checklist | Actual GitHub PR review evidence |
| W-013 contracts/consent | Read-only normalized records, source/freshness/ownership, consent/revoke and dedupe tests | Durable authenticated consent/vault before real data |
| W-014 Plaid | Sandbox account reads, Link/public-token/exchange/remove lifecycle, bounded transaction sync, mocked tests, acceptance runner | Sandbox credentials/network activation and authenticated acceptance |
| W-015 SnapTrade | Current official-source-verified HMAC signed reads, test-user allowlist, account/holding mapping, mocked tests, acceptance runner | Confirmed paper/demo entitlement, real server-held signing secret and authenticated acceptance |
| W-016 unified snapshot | Fictional review/classification/apply, conservative dedupe, separate portfolio/reserve, disconnected/stale exclusions | Actual provider linking, durable mappings, real-data coverage review |
| W-017 conditional pilot | Explicit gates documented; public credential routes absent | Founder/security/privacy/provider approvals, auth, encrypted vault, retention/revocation/isolation tests; live access remains disabled |

## GitHub and deployment access

Native Git reads/pushes work through the existing platform proxy. GitHub REST/GraphQL API calls returned Forbidden; no issue-body review, issue update or created PR is claimed. Public issue pages returned 404 for this private repository. No new token was requested merely because CLI API access failed. Once `api.github.com` access is active, read Issues #1–#12, reconcile acceptance details and attach progress; split the integrated branch into dependency-ordered issue review slices rather than guessing issue mappings. PR bodies are prepared in PR_DRAFTS.md.

No Vercel or other hosting project/credential was provided. A hosting-project question is pending; DEPLOYMENT.md contains a concrete preview path and hosted acceptance gates. Do not represent the local server as a published URL.

## Saved cloud environment draft

Saved `install_script`, `start_skill`, exact API network domains (`api.github.com`, `api.openai.com`, `sandbox.plaid.com`, `api.snaptrade.com`), default-disabled AI flag, Plaid client-ID requirement and optional user-provided AI/Plaid sandbox secret requirements. Existing package-manager presets were preserved. Values were not supplied, printed or saved in repository files. SnapTrade HMAC needs an actual server-held signing key; a proxy-only secret placeholder is insufficient, so no unusable signing binding was declared.

The draft is persisted; it is not applied or published by the save tool. Review and save changes in environment settings, enter needed values securely, then publish the environment to activate the prepared configuration/snapshot. Fresh-task restoration and runtime propagation have not been independently verified.
