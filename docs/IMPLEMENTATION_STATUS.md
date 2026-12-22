# Current implementation status

**Current status (December 20, 2026).** This supersedes the Assignment 002 snapshot below, which is kept for history.

- `main` includes S1 (database foundation), **S2 (Supabase authentication with server-only sessions)** including the S2 hardening (typed authentication outcomes, transient refresh handling and session-bound password account switching, PR #85), the database parts of S3.1 and S3.2a (profile generation; session-bound, server-only profile RPCs), S3.2b-1 (authentication response budgets and the `service_role` database deadline; migration applied locally only), S3.2b-2 (the server-only profile API, PR #88, merged December 20, 2026; not enabled on any hosted project), **S3.3 (client persistence, PR #89)**: signed-in plans load from and save to the account, with conflict handling across tabs and devices, unknown-outcome reconciliation without automatic write retries, and "Start fresh"; and **S3.4 local acceptance, complete** (PR #90, merged as `03519c9`): every S3 criterion is met against the local stack except the deferred legacy-notes choice. Next: S3.5 hosted acceptance, which needs founder approvals (plan, "S3.5 hosted acceptance"). Account deletion is tracked as #91, required before external beta access. Details, tests and blockers: [AUTH_PERSISTENCE_PLAN.md](AUTH_PERSISTENCE_PLAN.md).
- **Not yet built:** the legacy pre-account notes import, account deletion, provider linking (S4/S5) and live connections. Issues #77 and #84 stay open.
- **Deployments:** alpha (`wealth-advisor-alpha.vercel.app`) deploys from `release/alpha`, which is still pre-S2. `main` builds protected Previews only. The YC demos are frozen builds. See [HOSTED_AUTH_ROLLOUT_PLAN.md](HOSTED_AUTH_ROLLOUT_PLAN.md) §7.
- No hosted database migration beyond S1 has been applied.

## Assignment 002 snapshot (historical)

**Active work:** `feat/a002-foundation-unified-profile` (Assignment 002), based on `fix/conversational-intake-reliability` @ `f70cd3f`. Nothing is merged into `main`; the earlier stacked PRs remain open and unchanged. The architecture audit that scoped this work is summarized in the PR description.

Assignment 002 adds:

- A default-deny provider network policy; SnapTrade (real-account host) is off unless explicitly enabled, never in production, CI or tests. Unit tests cannot reach the network. See [INTEGRATIONS.md](INTEGRATIONS.md).
- A unified, source-aware financial fact model and deterministic resolver. See [FINANCIAL_PROFILE.md](FINANCIAL_PROFILE.md).
- Engine corrections: separately reported debt payments, one versioned assumption set. See [FINANCIAL_RULES.md](FINANCIAL_RULES.md).

Unchanged: the three user experiences (`/`, `/prototype`, `/intake`), provider adapters' read behavior, AI providers, and the absence of authentication, persistence and live connections. The UI does not yet show preliminary/confirmed basis or confirmation needs.

Earlier documents ([RELEASE_CANDIDATE.md](RELEASE_CANDIDATE.md), [CONVERSATION_FIRST_PROTOTYPE.md](CONVERSATION_FIRST_PROTOTYPE.md), [PR_DRAFTS.md](PR_DRAFTS.md) and the Gemini historical review) describe their own snapshots and test counts.
