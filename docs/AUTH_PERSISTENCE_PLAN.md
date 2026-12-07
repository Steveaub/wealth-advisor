# Supabase authentication and secure persistence — plan

Baseline: main `4324467`. Branch: `feat/supabase-auth-persistence`. Status: S1 merged (`de00fa1`) and applied to the free `wealth-advisor-dev` project; **S2 (authentication) implemented on `feat/s2-authentication`, awaiting independent review.** S3–S5 not started.

**S1 as built:**
- Supabase CLI `3.5.0` (pinned dev dependency) and `supabase/config.jsonc`.
- Local auth settings: confirmations required, 12-character minimum passwords, reauthentication for password changes, TOTP MFA enabled, redirects limited to `/auth/confirm` on localhost.
- Studio's OpenAI key is removed; realtime, storage and the edge runtime are off.
- Migration `20261206000000_financial_profiles.sql`: the table, check constraints, and a bookkeeping trigger (immutable `user_id`, server-advanced `revision`). RLS gives signed-in users an owner-only **read**, and nothing for `anon`. All writes go through `save_financial_profile`, a compare-and-set function only the server can call (see §4).
- The schema version must be present, numeric and explicitly supported (`schema_version in (1)`, and the document's `schemaVersion` equal to it). Missing, null, string, malformed, fractional, structured and unsupported values are refused as constraint violations, without casting client text. The application still validates the complete AppState first.
- 38 pgTAP tests in `supabase/tests/database`. Removing the owner-only read condition, dropping the provider-fact constraint, re-opening direct writes to signed-in users, or dropping the version constraints each makes them fail.
- **Open S3 blocker #77 (profile reset race):** `revision` alone can't tell one profile's life from the next, so a stale save or delayed create after "Delete my data" could restore deleted data. S3 must add a profile generation (or equivalent) before persistence is exposed.
- A CI `database` job runs them.
- **Cloud:** applied to `wealth-advisor-dev` (Free plan) after merge `de00fa1`; the same pgTAP suite plus a catalog check passed there (44/44), with fictional data only and no residue.

**S2 (authentication) as built** on `feat/s2-authentication` (PR pending independent review; not merged):
- **Server-only Supabase.** The browser has no Supabase client. `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are read at runtime by server code only (no `NEXT_PUBLIC_` values). Config fails closed on plain HTTP outside loopback and on a `sb_secret_` key in the publishable slot.
- **Cookies** are forced to `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` everywhere except plain-HTTP loopback (`src/lib/supabase/config.ts`), overriding the library defaults (`httpOnly: false`) on every write, chunks included.
- **`src/proxy.ts`** refreshes sessions with `getClaims()`, writes refreshed cookies with that policy and the library's no-cache headers, and protects every route except `/login`, `/register`, `/forgot-password`, `/check-email`, `/privacy` and `/auth/confirm`. Pages redirect to `/login`; API routes answer 401 `no-store`. Without auth config or a trusted origin (`APP_ORIGIN`, or a loopback Host locally) it answers 503: it fails closed. Every page now renders per request, so no signed-in page can be prerendered or shared-cached.
- **Email links** carry a one-time token in the URL **fragment**: `/auth/confirm#token_hash=…&type=email|recovery` (templates in `supabase/templates`). Browsers never send a fragment to servers or in `Referer`, so the token stays out of server logs and analytics; the page also sends `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, loads no third-party resources, and strips the fragment from the address bar on load. **Opening a link changes nothing**: the page explains what continuing does, and the token is consumed only by a user-initiated same-origin POST (a server action). The token is verified on a detached client first, so an invalid, expired, superseded or reused link leaves the current session untouched. If someone else is signed in, the page names that account and the button says "Sign out of … and continue". Cancel consumes nothing. Destinations stay fixed by `type`.
- **Account switching never leaves the browser worse off.** After the token is verified, the new session is **staged**: the library validates it with the Auth server and the cookies it would write are only collected (`stageSession`), so the browser's existing cookies are untouched. Only a valid session for the link's user is committed, replacing every previous session cookie and chunk in one step. The previous session is then retired separately by its own access token (`retireSession`). If staging fails after the token was used, the existing session is kept and the page gives the recovery path (email confirmed: "sign in with your password"; recovery: "request a new reset link"). If retirement fails, the person is signed in as the new account and told that the previous account's session could not be confirmed ended, with what to do.
- **Session-bound forms and strict Origin.** Email-link confirmation, password change and both sign-outs carry a hidden binding to the session the server rendered the form for: a SHA-256 digest of the purpose and the verified `session_id` claim, or a fixed "signed-out" value (`src/lib/supabase/form-binding.ts`). It is never used as identity or authorization (those come only from the verified cookie); the server recomputes it from the session present at submission and refuses a mismatch **before** any token is consumed, session revoked or account changed. So a form rendered for account A can never act on B, or on a sign-in made after a signed-out confirmation page was opened. Every auth action also requires an Origin header exactly equal to the trusted origin (`isSameOriginRequest`) before doing anything, rather than relying only on Next.js's server-action check, which tolerates a missing Origin. Sign-in, registration and reset requests are not session-bound: they act only on credentials or an address the person types, and change nothing for a signed-in account until they succeed.
- **Server actions** (`src/app/auth/actions.ts`) show only fixed, app-authored messages. Registration and password-reset requests always answer the same way (no account enumeration). Passwords are 12–128 characters.
- **Revocation:** "Sign out" is `signOut({ scope: 'local' })`; "Sign out of all devices" is `global`. A password change requires authentication within 10 minutes (`amr` timestamps) and then runs `signOut({ scope: 'others' })` (local Supabase Auth also revokes other sessions on a password change itself; ours is a second safeguard). **Outcomes are reported truthfully:** if Supabase returns an error, the app still removes this device's session cookies but says the server-side revocation is unconfirmed (local) or that other devices could not be signed out (global), and a password change whose follow-up sign-out fails says "Password changed" and, separately, that signing out other devices is unconfirmed. A revoked session's access token can stay valid until it expires (up to 1 hour) because `getClaims` verifies it locally; its next refresh is refused (see the S3 requirement below).
- **Browser-state containment (interim, until S3).** Plans are not yet saved to the account. While signed in, a plan is kept in **this tab's `sessionStorage` under a key derived from an opaque account marker** (SHA-256 of the user id, never the id itself): it survives a reload but not another account, a new tab or signing out. Signing out (or any page load while signed out) clears the tab's copies; a different account remounts the page so nothing in memory carries over; and every page load announces the current account to other tabs, so a stale tab clears its copy and reloads instead of displaying or saving another account's plan. The **pre-account `localStorage` notes are never loaded into an account and never deleted**: the app says they were kept on the device, for the S3 migration choice.
- **Tests:** unit tests for config, cookie policy, trusted origin, route access, recent authentication and the proxy; Playwright against the real `@supabase/ssr` and the local Auth server and mail catcher:
  - `tests/auth.spec.ts`: signed-out redirects and 401s; malformed, query-string and forged links; register → unconfirmed sign-in refused → link opened (nothing consumed) → explicit confirm → signed in; cookie attributes on every chunk and no session in `document.cookie`; single-use links; **refresh** (the stored session is marked expired so `proxy.ts` refreshes it with the refresh token, rather than shortening `jwt_expiry`); sign-out clearing every chunk; replayed cookies refused after sign-out; global sign-out; recovery (no enumeration, explicit continue, new password works, old one refused, other sessions refused on refresh); a superseded recovery link refused; and with **two accounts**: opening or cancelling a link for another account changes nothing, a forged link leaves the signed-in account in place, and an explicit switch signs in the new account and revokes the old session.
  - **Two-tab session binding:** a stale sign-out form (both scopes), a stale password form, and a confirmation page opened signed out or as another account are each refused after another tab changes the session, leaving the current account untouched and the link unused (it then works when reopened). A confirmation replayed outside the browser with no, `null` or a foreign Origin is refused and the token stays usable. Disabling the binding and Origin checks makes all five tests fail.
  - **Provider failures** through a test-only fault proxy between the app and local Supabase (`tests/support/auth-fault-proxy.mjs`, armed per fictional user and scope): failed local sign-out, failed global sign-out and a failed sign-out of others after a password change, each checking the message, the cookie state and what still authenticates afterwards; and during account switching, a failed validation of the new session (the old session's cookies are unchanged and it still refreshes; the email stays confirmed and the person signs in with their password), the same for a signed-out recovery link, and a failed retirement of the previous session (reported, and that session indeed still refreshes).
  - `tests/account-isolation.spec.ts`: two accounts sharing a browser (no shared plan, legacy notes kept and never loaded, nothing restored after sign-out), a stale tab resetting when another tab switches accounts, and a same-account tab left alone.
  - The existing journeys run signed in as a fictional confirmed user (`tests/auth.setup.ts`). CI starts a local stack for them; no cloud credentials are used.
- **CI flake under investigation:** one CI run (`47735599231`) needed a retry of the registration test: "No email arrived" after the sign-up itself succeeded. Locally it did not reproduce (61/61 over 6 repeats on 2 workers); local mail rate limits are effectively off (`GOTRUE_RATE_LIMIT_EMAIL_SENT=360000`) and the first email after an Auth cold start uses the right template, so both are ruled out. Retries, timeouts and assertions are unchanged. The helper now reports what the mail catcher held when it gives up, and CI keeps traces plus the Auth and mail-catcher logs for every run, so the next occurrence identifies the cause.
- **Hosted preview:** follow [HOSTED_AUTH_CHECKLIST.md](HOSTED_AUTH_CHECKLIST.md); nothing there is done yet.
- **Not done in S2:** cloud auth settings for `wealth-advisor-dev` (templates, Site URL, redirect allow list, password policy, MFA) are not pushed; deployments are not configured (see Founder decisions). Account deletion, email change and MFA enrollment UI come later.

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
| `SUPABASE_URL` | server only (runtime) | S2 | Project URL. Not `NEXT_PUBLIC_`: the browser never calls Supabase. |
| `SUPABASE_PUBLISHABLE_KEY` | server only (runtime) | S2 | `sb_publishable_…`; public by design and safe only because of RLS, but kept server-side since nothing in the browser needs it. A `sb_secret_` value here is refused. |
| `APP_ORIGIN` | server only | S2 | Required on every deployment (exact public HTTPS origin); without it only loopback hosts are trusted and auth answers 503. |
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
   - *Accept:*
     - Signed-out pages redirect to `/login`, and APIs return 401.
     - Identity comes only from `getClaims`.
     - Playwright covers register → confirm (local mail catcher) → sign in → sign out → reset.
   - **Session-cookie verification against the real `@supabase/ssr` and local Auth.** Record the actual `Set-Cookie` headers and assert:
     - every session cookie, including each `.0`/`.1` chunk, is `HttpOnly`, `SameSite=Lax` and `Path=/`, and `Secure` whenever served over HTTPS (asserted from the attributes the code sets, since local runs use HTTP);
     - the same attributes persist after a **token refresh** (run with a short local `jwt_expiry` so `proxy.ts` refreshes during the test);
     - **sign-out** expires every session cookie and chunk, the browser jar keeps none, and `document.cookie` never exposes a session value.
   - **Session revocation:** sign-out revokes the session server-side (`signOut({ scope: 'local' })` for this device). A "sign out everywhere" action (`scope: 'global'`) revokes every refresh token, and a password change or reset signs out other sessions. Access tokens are short-lived (1 hour default), and revoked refresh tokens can't be reused (rotation on).
   - **Recent authentication for sensitive operations:** changing the password or email, deleting the account, "Delete my data", and (S5) every provider-linking route require a sign-in within the last 10 minutes (checked from the session's `auth_time`/AMR claims on the server), and AAL2 where MFA is enrolled. Otherwise the server answers 401 with a re-authenticate prompt. `secure_password_change` stays on.
3. **S3 — Server persistence.** `/api/profile` GET/PUT/DELETE, the remote store, the one-time browser-session choice, and account deletion.
   - **Rules:**
     - The user's identity comes **only** from the authenticated server session (`getClaims().sub`), never from a body, query or header.
     - The server validates the **complete** document (`appStateSchema`, the sensitive scan, the provider-fact refusal) **before** calling the privileged `save_financial_profile`. The RPC is never called with unvalidated input.
     - **#77 is resolved before profile persistence is exposed:** a profile generation (or equivalent), a delete-and-recreate regression test, and a real two-session concurrent-write test.
   - *Accept:*
     - The milestone journey passes end to end in Playwright.
     - User B's session cannot read or overwrite A's profile (API and database).
     - Engine outputs are identical before and after a save/load round trip (golden scenarios).
     - Forged provider facts are refused with a notice.
     - No financial data is in `localStorage` while signed in.
     - #77's tests pass.
     - **Active-session verification (mandatory, from the S2 review).** Sensitive financial operations (profile read/write/delete, account deletion, and every S5 provider route) must not rely only on a locally validated, unexpired JWT where immediate revocation matters: the server confirms the session is still active with Supabase Auth (for example `getUser()` or a session lookup) before acting. Tests replay a revoked session's cookies **without forcing access-token expiry** and expect refusal.
     - The S2 interim tab-only storage and the legacy-notes choice are replaced by the server profile and the one-time migration choice; the two-account shared-browser test keeps passing.
4. **S4 — Request provenance (#74).** The advisor and intake routes require a session. A single provenance validator covers `state.facts` and `advisor`, and trusted provenance is assigned server-side only.
   - Identity comes only from the authenticated session here too. Server-authoritative provenance applies to **every** advisor request path (`/api/advisor`, `/api/intake`, `/api/conversation`, and any added later): client-supplied values are always 'stated', and only server records can carry `provider_import`/`provider_verified`.
   - *Accept:* negative tests for relabelled imports on each route, plus a test that a newly added route can't skip the shared validator.
5. **S5 — Provider vault and Sandbox linking (#75).** Separate approval needed. Covers the §3 provider tables, §6 vault, MFA-gated routes, review UI, import confirmations and the freshness/revocation resolver. Sandbox only.
   - **Removal jobs** keep an **immutable decryption context**: the AES-GCM AAD stays bound to the original `user_id|connection_id` and `key_version`, which are stored in the job row and never rewritten, even when the user is later deleted (`user_id` set null on the foreign key, but the AAD copy is kept). They also keep the **removal reference** `/item/remove` needs (the encrypted access token, environment and item reference). Key rotation must keep old key versions until every job using them is finished.
   - *Accept:*
     - A test where **remote removal fails, then the account is deleted, then a retry succeeds**. The token decrypts with the preserved context, the Item is removed, and the job and ciphertext are deleted.
     - Read paths refuse the revoked connection throughout.
     - #73–#75 remain release blockers until independently verified.

Each slice is its own PR with docs and an independent review. The existing provider-import guards stay unchanged until S4/S5 are implemented and independently verified.

## 9. Release blockers

- **#77, profile reset race.** Mandatory before S3 exposes persistence (see S1 status above).
- **Active-session verification (S3, mandatory).** Before any sensitive financial operation, confirm the session is still active with Supabase Auth instead of trusting a locally validated JWT alone; proven by replaying a revoked session without forcing token expiry (S3 acceptance above).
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
- **No promises before verification:** no customer-facing privacy or deletion promise (in `/privacy`, the UI or marketing) is made until the actual retention and deletion behaviour has been verified end to end. That covers the profile delete, account deletion cascade, removal jobs, platform backups and logs.
- **Inactivity:** a free project pauses after inactivity. That's acceptable for the milestone and is a known limitation before any beta.

## Founder decisions needed

1. Create the free project `wealth-advisor-dev` (us-east-1) in the **Wealth Advisor** organization, not Homepilot.ai, after verifying availability and a $0 cost. Synthetic data only.
2. ~~Signed-out experience on production.~~ **Decided (F-25):** sign-in is required everywhere except the public authentication pages and `/privacy`, as S2 implements.
3. **Deployment after S2 merges:** `main` auto-deploys to `wealth-advisor-alpha`. Until `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `APP_ORIGIN` are set there and the cloud auth settings are configured, every protected page on that deployment answers 503 (fail closed). The frozen YC deployment is an immutable build and is unaffected.
3. A custom SMTP sender before inviting anyone outside the Supabase team (later; not needed for the founder milestone).
