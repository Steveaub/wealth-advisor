# Wealth Advisor

A responsive financial-planning MVP that translates hypothetical finances into lifestyle time, emergency resilience and a reviewable next action.

**Current implementation:** Next.js/React/TypeScript demo with three fictional personas, editable hypothetical profiles, deterministic calculators, freedom dashboard, financial pyramid, contribution comparisons, session action tracking, bounded conversational discovery, and reviewable fictional provider imports. No real bank/brokerage connection, trade, transfer, production deployment or regulated advice capability is implied.

Current review target: **`release/fictional-demo-rc`**. See the [release-candidate report](docs/RELEASE_CANDIDATE.md) for integrated validation (91 unit/API and 24 browser checks), preserved PR order, known risks and preview prerequisites. No public deployment or main merge is implied.

## Conversational AI

OpenAI is the only live conversational provider, behind a server flag and each person's OpenAI opt-in; see [docs/OPENAI_INTAKE.md](docs/OPENAI_INTAKE.md). Gemini was retired (DECISIONS F-23); its history stays in Git and on `feat/gemini-conversational-intake`. Scripted and local modes need no key. The older `/intake` page is local-only.

## Develop

Use Node.js 24 (CI uses 24; package minimum 22).

```sh
npm ci
npm run dev
```

In the Codex cloud machine, use `npm ci --cache /workspace/.npm-cache` if the default npm home is unwritable. No environment variables are needed for the fictional demo. Work in the existing checkout on a development branch; each cloud task is isolated already, so do not create a Git worktree unless explicitly requested.

```sh
npm run check       # lint, TypeScript, unit/API tests, production build
npx playwright install --with-deps chromium
npm run test:e2e    # desktop and mobile against its own production server
npm run format:check
```

If Chromium is preinstalled in the cloud image, run `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium npm run test:e2e`. Keep port 3000 free; browser tests intentionally refuse to reuse an existing server because its assets may belong to a previous build. For a production process, build first, then run `npm run start`. Stop that process before rebuilding.

Profiles, draft messages and reviewed notes stay in page memory. Only the selected action and its completion state are stored in browser session storage; reset/delete removes that action. Refresh resets hypothetical numeric inputs, so an action from custom inputs must be reviewed again. Nothing is persisted server-side. Do not enter real financial details or credentials in the public demo.

## Local database (Supabase)

Accounts and saved profiles are being added in slices ([docs/AUTH_PERSISTENCE_PLAN.md](docs/AUTH_PERSISTENCE_PLAN.md)). Sign-in (S2) uses Supabase Auth; plans are not saved to the database yet (while signed in, a plan is kept only in the current browser tab, per account). Every page except the sign-in pages and `/privacy` requires an account, and the app answers 503 until `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (server-only, never `NEXT_PUBLIC_`) are set, plus `APP_ORIGIN` on any deployment. The schema lives in `supabase/migrations`, and its isolation tests in `supabase/tests/database`. They run on a local stack that needs Docker and no cloud project or credentials:

```bash
npm run db:start   # local Postgres, Auth and mail catcher (first run downloads images)
npm run db:test    # row-level security, cross-user isolation and provider-fact refusal
npm run db:reset   # re-apply migrations from empty
npm run db:stop
```

CI runs the same tests in the `database` job.

Browser tests need the local stack running (`npm run db:start`). Playwright reads its URL, publishable key and mail catcher from the environment or, if they are not set, from `supabase status`, creates fictional `@example.test` users with the local secret key, passes that local key to the local test server only (for the profile API's database calls; S3.2b-2), and refuses any non-local Supabase or mail-catcher URL from either source before starting the test servers. For `npm run dev`, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in `.env.local` to the values `npx supabase status` prints; confirmation and reset emails appear in the local mail catcher at http://127.0.0.1:54324. Open the app at http://127.0.0.1:3000 so email links match the redirect allow list.

## Acceptance journey

1. Select Alex: $100,000 desired annual lifestyle, approximately $416,667 eligible portfolio, illustrative 4% rate → **2.0 funded months each year**.
2. Verify **6.0 months emergency cash runway** separately, using $30,000 cash and $5,000 monthly emergency budget.
3. In Discover, change desired annual spending to $50,000 and save. Freedom becomes **4.0**; cash runway remains **6.0**.
4. Review Your Pyramid; compare reserve-first, split and investment-first choices in Your Plan. Select an action, mark it complete, refresh, and verify the action is retained for the browser session.
5. In Discover, consent to a fictional conversation and enter “I dined out more after a promotion.” Review its unverified self-report evidence, accept/correct/delete it. It never changes numeric inputs.
6. In Connections, consent to load fictional fixtures, review classifications, apply balances or disconnect. No actual institution is connected.

## AI and providers

Default discovery is an explicitly labeled deterministic fallback. Optional AI selects follow-up questions from approved templates, with operator enablement and user opt-in; only topic categories leave the server. It cannot author financial calculations. See [conversation behavior](docs/CONVERSATION.md).

Plaid sandbox lifecycle/transaction readers and SnapTrade signed read-only test transport are implemented and tested with mocked responses. Actual authenticated provider verification remains blocked on credentials and approved test entitlement. The public app exposes **no credential-bearing provider route**. See [integrations and acceptance commands](docs/INTEGRATIONS.md) and [.env.example](.env.example). Never put secrets in `NEXT_PUBLIC_*` variables.

## Delivery and source of truth

- [Implementation progress and remaining blockers](docs/IMPLEMENTATION_STATUS.md)
- [Deployment and production gates](docs/DEPLOYMENT.md)
- [Research guide and evidence sheet](docs/USER_RESEARCH.md)
- [Master product requirements](docs/MASTER_PRD.md)
- [MVP specification](docs/MVP_SPEC.md)
- [Financial rules](docs/FINANCIAL_RULES.md) and [implementation details](docs/FINANCE_IMPLEMENTATION.md)
- [Architecture proposal](docs/ARCHITECTURE.md), [decisions](docs/DECISIONS.md), [backlog](docs/SPRINT_BACKLOG.md)
- [Agent instructions](AGENTS.md)

The November 2, 2026 YC deadline is a milestone toward a sustainable company. Use branches and reviewed pull requests; do not merge or deploy production without required approvals. Keep founder decisions distinct from implementation proposals. Do not invent customer feedback, provider connectivity or product capability.

**License:** Undecided. Do not add an open-source license without founder approval.
