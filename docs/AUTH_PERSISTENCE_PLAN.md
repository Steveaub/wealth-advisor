# Supabase authentication and secure persistence — plan

Baseline: main `4324467`. Branch: `feat/supabase-auth-persistence`. Status: proposal. **S1 (database foundation) is implemented locally**, and the founder approved starting it. No cloud project is provisioned yet.

**S1 as built:**
- Supabase CLI `3.5.0` (pinned dev dependency) and `supabase/config.jsonc`.
- Local auth settings: confirmations required, 12-character minimum passwords, reauthentication for password changes, TOTP MFA enabled, redirects limited to `/auth/confirm` on localhost.
- Studio's OpenAI key is removed; realtime, storage and the edge runtime are off.
- Migration `20261206000000_financial_profiles.sql`: the table, check constraints, and a bookkeeping trigger (immutable `user_id`, server-advanced `revision`). RLS gives signed-in users an owner-only **read**, and nothing for `anon`. All writes go through `save_financial_profile`, a compare-and-set function only the server can call (see §4).
- 31 pgTAP tests in `supabase/tests/database`. Removing the owner-only read condition, dropping the provider-fact constraint, or re-opening direct writes to signed-in users each makes them fail.
- A CI `database` job runs them.

First milestone: register → sign in → financial conversation → save → sign out → sign back in → resume the plan.

## 1. Existing infrastructure

- **Auth:** none. No login, no `proxy.ts`/middleware, no session cookies. Docs say the app has no login and host protection stands in ([DEPLOYMENT.md](DEPLOYMENT.md)).
- **Persistence:** one `AppState` JSON document (`src/lib/state/contracts.ts`: ledger, goals, scenarios, actions, progress, last 12 turns, events, consent). It is saved to `localStorage` by `LocalStateStore` (`persistence.ts`), validated with `appStateSchema`, and scanned for sensitive values. `parseStored` refuses `provider_verified` progress but accepts `provider_import` ledger facts (#73).
- **Calculations:** deterministic and run in the browser (`derive(app)` in `use-app-store.ts`). `/api/advisor` rebuilds the engine view from client-supplied state.
- **Advisor request:** `requestSchema` carries `state.facts` (`source: 'user_report'`) plus an optional `advisor` state. Only `advisor` goes through the provider guard in `state-wire.ts` (#74). Guards: same origin, JSON, size, rate limit, consent.
- **Plaid:** server-only Sandbox adapter, lifecycle, transaction ledger and account review (`src/lib/integrations`). No routes, no token storage, no persisted connections. Confirmed imported facts are never re-checked (#75).
- **Supabase:** none in code or dependencies. The docs anticipate "optional Supabase PostgreSQL with Auth/RLS" (ARCHITECTURE.md, P-01).
- **Account:** the founder created a dedicated **Wealth Advisor** organization for this project; Homepilot.ai is not used. Homepilot.ai is on the free plan, with two paused projects that don't count toward the two-active-free-project limit, and a new project there costs $0/month (checked read-only via the Supabase MCP). The Wealth Advisor organization's plan and cost must be checked the same way before provisioning.
- **Tooling:** Docker 29 is available locally and on GitHub Actions, so the Supabase CLI local stack can run the tests.

## 2. Authentication method

- **Supabase Auth with email + password**, plus mandatory email confirmation and password reset by email. One method, no OAuth apps to register, and it sends fewer emails than magic links.
- **Sessions:** `@supabase/ssr` cookie sessions.
  - By default those cookies (`sb-<project-ref>-auth-token`, split into `.0`/`.1` chunks when large) are **readable by JavaScript**, because the library's browser client needs them. They are `SameSite=Lax`, `Path=/`, and `Secure` only when set over HTTPS.
  - **Decision:** all Supabase calls go through server code (route handlers and server actions). The browser never talks to Supabase. So we set `httpOnly: true` and `secure` in production through the library's cookie options. An injected script then can't read the session.
  - **S2 must verify this against the real library and local stack**, not assume it. A Playwright test records the actual `Set-Cookie` names and attributes after sign-in, refresh and sign-out, asserts `HttpOnly`, `SameSite=Lax` and the cookie removed on sign-out, and asserts `document.cookie` holds no session. If the library can't work with `httpOnly`, S2 stops and reports instead of weakening it.
  - Next 16 `proxy.ts` refreshes tokens.
  - Every server route derives identity from `supabase.auth.getClaims()`, which verifies the JWT. A posted `userId` is never trusted.
  - Mutating routes keep the existing same-origin check (CSRF).
- **Recovery:** `/forgot-password` → email → `/auth/confirm` (token-hash flow) → `/reset-password`. Account deletion is self-serve.
- **Password policy** (configured in the dashboard): minimum 12 characters. Auth rate limits stay at their defaults.
- **MFA:** Supabase TOTP (free). Optional enrollment once accounts exist. **Required (AAL2) for every provider-linking route** before any real-account work.
- **Email delivery:** Supabase's built-in email is for testing only. It has low hourly limits and only delivers to the organization's team members. That's fine for the founder milestone; a custom SMTP sender is a separate decision before outside testers.

## 3. Database schema (version-controlled migrations in `supabase/migrations`)

**Milestone tables:**

```sql
create table public.financial_profiles (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  state          jsonb not null,               -- AppState, validated server-side before write
  schema_version int   not null default 1,
  revision       bigint not null default 1,    -- optimistic concurrency
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint state_size check (octet_length(state::text) < 262144),
  -- Defense in depth for #73: no provider-sourced facts or progress, ever, in a client-written document.
  constraint no_provider_facts check (not jsonb_path_exists(state,
    '$.ledger[*] ? (@.source.kind == "provider_import" || @.proposedBy == "provider" || @.provenance == "provider_verified")')
    and not jsonb_path_exists(state, '$.progress[*] ? (@.provenance == "provider_verified")'))
);
```

Storing the existing `AppState` as one validated document reuses `appStateSchema`, the reducer and the engine unchanged. That preserves deterministic calculations, confirmation status and provenance on every fact. Normalised fact tables can come later if querying needs them.

**Provider tables (later slice, Sandbox only, designed now):**

- `provider_connections` (`id`, `user_id` → `auth.users` cascade, `provider` = 'plaid', `environment` check = 'sandbox', `item_ref`, `institution_name`, `status` active/revoked/error, `consent text[]`, `consented_at`, `revoked_at`, `last_synced_at`).
- `provider_accounts` (`id`, `connection_id` cascade, `user_id`, `source_account_id`, `name`, `provider_type`, `provider_subtype`, `currency`, `balance_cents`, `balance_as_of`, `classification`, `reviewed_at`). No account numbers or masks.
- `provider_secrets` (`connection_id` PK cascade, `ciphertext bytea`, `iv bytea`, `key_version int`). See §6.
- `imported_fact_confirmations` (`id`, `user_id`, `field` (`emergencySavings`/`eligibleInvestments`), `value_cents`, `connection_ids uuid[]`, `basis_as_of`, `confirmed_at`). This is the person's confirmation of a server-computed total; see #75.

## 4. Row-level security

- RLS is **enabled on every table**, with no policies for `anon` (default deny), and `revoke all ... from anon` on these tables.
- `financial_profiles` (built in S1):
  - **Reads:** the `authenticated` role has only `select`, with `using ((select auth.uid()) = user_id)`. The server reads with the user's own session, so the database enforces isolation even if app code has a bug.
  - **Writes are server-only.** The publishable key and a user's own session token could otherwise write straight to the table through the Data API and skip `appStateSchema`. So signed-in users have no insert, update or delete privilege at all, even on their own row.
  - The server validates the whole document first. Then it calls `save_financial_profile(user_id, state, expected_revision)` with the secret key, using the `user_id` from `getClaims()`. This `security definer` function, executable only by `service_role`, does an atomic compare-and-set and returns `null` on a revision conflict (the route answers 409).
  - Even the secret key can't insert or update around that function. The database constraints (#73, shape, size) still apply to every write.
  - **Deletes:** "Delete my data" and account deletion run on the server.
- `provider_connections`, `provider_accounts`, `imported_fact_confirmations`: owner **select** only. All writes go through server routes after consent and ownership checks.
- `provider_secrets`: RLS on, **no policies at all**, and all grants revoked from `anon`/`authenticated`. Only server code holding the secret key can touch it, and it only ever sees ciphertext.
- **Tests:** pgTAP (`supabase test db`) for user A versus user B (select, update, delete, insert-as-other) and for anonymous access. The check constraint rejects forged provider facts. Route-level tests use two real local users.

## 5. Browser-to-server persistence migration

- **Signed in:** the profile loads from `GET /api/profile`. Saves are debounced `PUT /api/profile {state, revision}`. The server re-validates with `appStateSchema`, the sensitive scan and the provider-fact refusal, then saves through `save_financial_profile`. A revision mismatch returns 409. `localStorage` is **not** used for financial data while signed in (shared-device safety). `StateStore` gets an async remote implementation.
- **Existing browser-only sessions are never imported automatically.** After first sign-in, if this browser holds a saved session and the account has no profile, the person sees a one-time choice: *Bring these notes into my account* or *Start fresh*.
  - Bringing them in sends the document through the **same** `PUT` validation. Nothing gets more trust than a fresh save.
  - Provider-sourced or provider-verified records are refused with a visible notice ("N items could not be brought over"), never silently filtered or kept (#73).
  - Fictional demo data (`source.kind: 'fictional'`) is not brought into a real profile.
  - On success, or on *Start fresh*, the browser copy is cleared.
- **Sign-out** clears in-memory state and any cached profile.

## 6. Secure provider-token storage (design; implemented with the provider slice)

- Access tokens are created and used only in server route handlers (`server-only` modules). They are never returned to the browser, put in client state, logged, or included in OpenAI prompts. Advisor prompts receive totals and labels only, as today.
- **Encryption:** AES-256-GCM with `node:crypto` (no new dependency). The key is in `PROVIDER_TOKEN_ENCRYPTION_KEY`, server env only, separate from the database. A database leak alone yields ciphertext. The AAD is `user_id|connection_id`, so a ciphertext copied to another row fails to decrypt. `key_version` allows rotation.
- **Binding:** every connection row has `user_id` from `getClaims()`. Link-token, exchange, sync, review and revoke routes require an authenticated session and **AAL2 MFA**. Network policy stays fixed to `sandbox.plaid.com`.
- **Revocation with secure retries.** The encrypted token is the only way to remove the Item at Plaid, so it must survive until removal succeeds. But it must never be usable for reading data again.
  1. **One transaction:**
     - Set the connection to `revoked`, which immediately blocks every read path.
     - Delete its accounts and balances.
     - Move the encrypted token from `provider_secrets` into a `provider_removal_jobs` row (`connection_id`, `ciphertext`, `iv`, `key_version`, `attempts`, `next_attempt_at`, `last_error_code`, `created_at`). Its RLS has no policies and all grants are revoked, so only the server sees it.
     - Imported confirmations referencing the connection stop counting from this moment (#75).
  2. **Removal:** the server calls Plaid `/item/remove` through the existing removal-only path (`plaid-lifecycle.server.ts` accepts revoked, owned connections for removal only). Success deletes the job row and with it the last copy of the token.
  3. **Retries:** failures keep the job with exponential backoff. Retries run on the person's next visit and from an authenticated admin/cron route; no new paid scheduler is needed on the free tier. Only a status code is recorded, never a provider body.
  4. **Escalation:** after a capped number of attempts (for example 10 over 7 days), the job is flagged for manual removal in the Plaid dashboard. The ciphertext is then deleted, and the incident procedure records it.
  5. **Code rule:** no code path may decrypt a removal-job token for anything except `/item/remove`. Tests assert that sync, accounts and balance reads refuse revoked connections even while a removal job exists.
  6. **Account deletion:** account deletion first revokes every connection, which creates the removal jobs. Removal-job rows are **not** cascade-deleted with the user (`user_id ... on delete set null`), so deleting an account can't orphan a live Plaid Item.

## 7. Environment variables

| Variable | Where | Slice | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | browser + server | S2 | Project URL; public. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser + server | S2 | `sb_publishable_…`; public by design; safe only because of RLS. |
| `SUPABASE_SECRET_KEY` | server only | S3 | `sb_secret_…`; the server-only key for profile saves (`save_financial_profile`), deletes, account deletion (`auth.admin.deleteUser`) and, later, the token vault. Imported only from `server-only` modules. Never `NEXT_PUBLIC_`, never in tests' output. |
| `PROVIDER_TOKEN_ENCRYPTION_KEY` | server only | S5 | 32 random bytes, base64. |

The legacy `anon`/`service_role` keys are not used; Supabase retires them at the end of 2026. Auth redirect URLs (Site URL plus an allow list for `http://localhost:3000` and the production alias) are dashboard settings, not env vars. Adding these to Vercel needs founder approval and doesn't affect the frozen YC deployments, which are immutable builds. Local development and CI use the CLI stack's own local keys, so no cloud credentials go into CI.

## 8. Implementation slices and acceptance criteria

New dependencies: `@supabase/supabase-js` and `@supabase/ssr` (runtime), plus `supabase` (CLI, dev). Nothing else.

1. **S1 — Database foundation.** `supabase init`, the `financial_profiles` migration, RLS, check constraints, pgTAP tests, and a CI job running `supabase start` + `supabase test db`.
   - *Accept:* migrations apply cleanly from empty; isolation and anonymous-denial tests pass; forged provider facts are rejected by the database.
2. **S2 — Authentication.** `lib/supabase/{browser,server,proxy}.ts`, `proxy.ts`, and the `/login`, `/register`, `/auth/confirm`, `/forgot-password`, `/reset-password` pages, plus a POST sign-out.
   - Protected: `/`, `/api/advisor`, `/api/intake`, `/api/conversation`, `/api/profile`.
   - Public: auth pages, `/privacy`, static assets.
   - *Accept:* signed-out pages redirect to `/login` and APIs return 401; identity comes only from `getClaims`; Playwright covers register → confirm (local mail catcher) → sign in → sign out → reset.
3. **S3 — Server persistence.** `/api/profile` GET/PUT/DELETE, the remote store, the one-time browser-session choice, and account deletion.
   - *Accept:* the milestone journey passes end to end in Playwright; user B's session cannot read or overwrite A's profile (API and database); engine outputs are identical before and after a save/load round trip (golden scenarios); forged provider facts are refused with a notice; no financial data is in `localStorage` while signed in.
4. **S4 — Request provenance (#74).** The advisor and intake routes require a session. A single provenance validator covers `state.facts` and `advisor`, and trusted provenance is assigned server-side only.
   - *Accept:* negative tests for relabelled imports on each route.
5. **S5 — Provider vault and Sandbox linking (#75).** Separate approval needed. Covers the §3 provider tables, §6 vault, MFA-gated routes, review UI, import confirmations and the freshness/revocation resolver. Sandbox only.

Each slice is its own PR with docs and an independent review. The existing provider-import guards stay unchanged until S4/S5 are implemented and independently verified.

## 9. Release blockers

- **#73, saved sessions.** Fixed in S1/S3:
  - Client-written documents can never contain provider-sourced facts or provider-verified progress. This is enforced by the server validator **and** the database check constraint.
  - The browser-session import refuses them visibly.
  - `parseStored` also refuses them locally for signed-out browsers.
- **#74, request provenance.** Fixed in S4:
  - **Contract:** client-supplied financial values are always the person's statements ('stated'), whatever their labels say. `provider_import`/`provider_verified` can only be assigned by the server, from `provider_accounts` and `imported_fact_confirmations` rows owned by the session's user.
  - Every route that accepts financial values (`state.facts`, `advisor`, conversation) runs the same validator.
  - The `state-wire.ts` guard is not relaxed until S5 supplies server-resolved imported facts.
- **#75, freshness and revocation.** Fixed in S5:
  - Imported facts are not stored in the profile document. They are resolved on every load and request from server records.
  - An `imported_fact_confirmations` row counts only while every referenced connection is active with `accounts:read` consent, the balances are within the freshness window (7 days, the current `reconcile` default), and the recomputed total equals the confirmed value.
  - Otherwise the field shows as stale, revoked or changed with a reason, and the person's own value (if any) stands. It is never silently kept.

## Standing constraints (unchanged by this plan)

- **Frozen YC demo:** `release/yc-demo-2` stays at `9868ce2`. Its deployment, domains, protection exceptions and the redirect rule are untouched, and no env vars are added to it. It is an immutable build, so auth on `main` can't change it.
- **Hosted OpenAI stays disabled:** `OPENAI_HOSTED_ACCESS_CONFIRMED` stays unset on deployments.
- **No real Plaid connectivity:** only `sandbox.plaid.com`, and no Production, Development or Trial connections.
- **Existing guards stay:** the provider-import guard in `state-wire.ts` and every release blocker (#68–#71, #73–#75) remain open until fixed and independently verified. Auth doesn't relax them.
- **S5 (provider vault and linking) needs separate founder approval.**

## Retention and deletion

- **Profile:** deleted with the account (`on delete cascade`) and erasable via "Delete my data" (`DELETE /api/profile`). Conversation turns stay capped at the last 12, as today.
- **Provider data:** on revocation, accounts and balances are deleted immediately and the connection stops counting. The encrypted token is kept only in a removal job until Plaid confirms the Item is removed (or it's escalated), then deleted. Audit events record that a revocation happened, without amounts.
- **Backups:** the free tier's backup and log retention must be confirmed and stated in `/privacy` before outside users. A deleted row can persist in platform backups until they expire.
- **Inactivity:** a free project pauses after inactivity. That's acceptable for the milestone and is a known limitation before any beta.

## Founder decisions needed

1. Create the free project `wealth-advisor-dev` (us-east-1) in the **Wealth Advisor** organization, not Homepilot.ai, after verifying availability and a $0 cost. Synthetic data only.
2. Signed-out experience on production: require sign-in everywhere except `/privacy` (recommended), or keep a public fictional demo route.
3. A custom SMTP sender before inviting anyone outside the Supabase team (later; not needed for the founder milestone).
