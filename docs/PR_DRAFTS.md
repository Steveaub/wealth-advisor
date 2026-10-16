# Historical PR drafting notes

For the current integrated founder-review candidate, use [RELEASE_CANDIDATE.md](RELEASE_CANDIDATE.md). The descriptions below are retained as historical preparation notes, not current PR state or release approval.

GitHub API access recovered. Foundation draft PR #15 exists with green CI. These descriptions are the starting point for focused dependency-stacked draft PRs after review of Issues #1–#12. No merge is authorized by their preparation.

## Foundation

Head: `feat/1-app-foundation`; base: `main`.

Title: `Bootstrap Next.js application and quality gates (#1)`

Adds the initial responsive fictional-data page, Next.js/React/TypeScript project, frozen npm lockfile, lint/typecheck/Vitest scripts, security response headers, and desktop/mobile Playwright smoke checks. GitHub Actions runs the same gates. This is the foundation for the dependency-ordered financial MVP; it does not claim a financial feature, external provider connection or deployment.

Validation at the foundation stage: lint/typecheck passed, 1 unit test passed, production build passed, 2 desktop/mobile browser checks passed. No credentials or real financial data added. Proposed stack follows repository architecture; no founder product decision, money movement or live personalized advice is introduced. Installation uses Node 24 and `npm ci`; `npm run check` and `npm run test:e2e` reproduce checks with Chromium installed.

## Integrated MVP review draft

Head: `feat/integrated-mvp`; base: `feat/1-app-foundation` until foundation is reviewed.

Title: `Integrate tested fictional-data wealth planning MVP`

The planning-only repository now supports profile → freedom dashboard → emergency pyramid → contribution comparison → tracked action, with separate reviewable conversational discovery and fictional provider imports. Editing hypothetical spending updates deterministic funded months without changing cash runway. Clear/reset removes local context; in-flight requests cannot restore deleted notes.

Modules: financial models/personas, dashboard/forms/pyramid/plan components, guarded conversation API, read-only provider normalization/reconciliation/Plaid sandbox/SnapTrade test transports, acceptance scripts, CI, deployment/research/review documentation. Issues #1–#7 cover core MVP, #8–#12 cover read-only integrations/pilot, and #16 covers conversation. Repository W-001–W-017 progress is in IMPLEMENTATION_STATUS.md. The integration branch is the acceptance target; review proceeds through focused dependency-ordered issue PRs.

Validation: 91 unit/API tests, 22 desktop/mobile browser checks, lint, TypeScript, format check and production build passed. Provider calls and AI model calls use mocked tests; authenticated external verification and hosted deployment remain unrun. Provider runners stop at missing-credential preflight. Independent reviews and regression fixes are recorded in the status report.

Financial/privacy boundaries: integer-cent validated models; illustrative withdrawal rates; separate designated emergency cash; no LLM arithmetic, real-account browser route, stored private profile, real monitoring, trade or transfer. Optional AI transmits category labels only and requires operator enablement plus user opt-in. Real-account pilot remains blocked on explicit founder/provider/security/privacy approvals and authenticated encrypted storage. No genuine customer/traction evidence is claimed.

Reproduction: Node 24, `npm ci`, `npm run check`, install Chromium, `npm run test:e2e`; follow README's fictional Alex journey. Remaining external actions: choose/connect hosting project, optionally supply approved sandbox/model credentials securely, then review PRs and approve merges/deployment as appropriate.
