# Supabase authentication and secure persistence — plan

Baseline: main `4324467` (§1 describes the code at that baseline). Status (December 16, 2026):
- **S1** merged (`de00fa1`, #76) and applied to the free `wealth-advisor-dev` project. The hosted database is still on S1 only.
- **S2 (authentication)** merged into `main` (PR #78, `27b3f57`, December 16, 2026). **Not on alpha:** Vercel's Production branch is `release/alpha` (still at `86f2470`, pre-S2), and `main` builds only protected Previews ([HOSTED_AUTH_ROLLOUT_PLAN.md](HOSTED_AUTH_ROLLOUT_PLAN.md) §7). Phase A hosted settings were applied to the dev project; Phase B is blocked.
- **S2 hardening complete** (PR #85, approved head `c389fec`, merged into `main` on December 16, 2026): typed authentication outcomes, transient refresh handling, and defined, session-bound password account switching (below). Also on `main` only, not on alpha.
- **S3.1** (profile generation, #79, `d812f40`) and **S3.2a** (session-bound server-only RPCs, #80, `8902c13`) merged, database only; neither migration is applied to a hosted project.
- **S3.2b-1** (#87, `341293b`) and **S3.2b-2**, the profile API (#88, approved head `1441137`, merged December 20, 2026 as `2a93994`), are on `main`. Not enabled on any hosted project.
- **S3.3** (client persistence; below, "S3.3 as built"; PR #89, approved head `8c76abb`, merged December 22, 2026 as `3ba42aa`) is on `main`. Not enabled on any hosted project.
- **S3.4 local acceptance: complete** (below, "S3.4 acceptance"; PR #90, approved head `b30363e`, merged December 22, 2026 as `03519c9`). Every §8 S3 criterion is met against the local stack, except the deferred legacy-notes choice (S3.3-A).
- **S3.5, hosted acceptance:** not started; it needs founder approvals (below, "S3.5 hosted acceptance"). Account deletion is tracked separately (#91) and must be resolved before external beta access. S4–S5 not started. Issues #77 and #84 stay open.

**S1 as built:**
- Supabase CLI `3.5.0` (pinned dev dependency) and `supabase/config.jsonc`.
- Local auth settings: confirmations required, 12-character minimum passwords, reauthentication for password changes, TOTP MFA enabled, redirects limited to `/auth/confirm` on localhost.
- Studio's OpenAI key is removed; realtime, storage and the edge runtime are off.
- Migration `20261206000000_financial_profiles.sql`: the table, check constraints, and a bookkeeping trigger (immutable `user_id`, server-advanced `revision`). RLS gave signed-in users an owner-only **read** (removed in S3.2a: profiles are now server-only), and nothing for `anon`. All writes go through `save_financial_profile`, a compare-and-set function only the server can call (see §4).
- The schema version must be present, numeric and explicitly supported (`schema_version in (1)`, and the document's `schemaVersion` equal to it). Missing, null, string, malformed, fractional, structured and unsupported values are refused as constraint violations, without casting client text. The application still validates the complete AppState first.
- 38 pgTAP tests in `supabase/tests/database`. Removing the owner-only read condition, dropping the provider-fact constraint, re-opening direct writes to signed-in users, or dropping the version constraints each makes them fail.
- **S3 blocker #77 (profile reset race):** `revision` alone can't tell one profile's life from the next, so a stale save or delayed create after "Delete my data" could restore deleted data. Database part addressed in S3.1 and S3.2a (below), both merged. The API and client acceptance tests (two real authenticated sessions) come with S3.2–S3.4.

**S3.1 as built** (database only; merged in #79 as `d812f40`; no API or client uses it yet):
- Migration `20261210000000_profile_generation.sql` adds `generation uuid` (random, chosen by the database on insert). A save must match the user, the generation **and** the revision in the same `UPDATE` that writes, so the check and the write are atomic.
- `ensure_financial_profile(user_id)` → `(generation, revision, state)`: returns the profile, creating the empty one first. It is the only way a profile is created; concurrent calls create one row and all return it.
- `save_financial_profile(user_id, generation, expected_revision, state)` → the new revision, or `null` on a mismatch or a missing profile. There is no create path any more (`expected_revision` must be ≥ 1); the old `(uuid, jsonb, bigint)` signature is dropped.
- `reset_financial_profile(user_id, generation)` → `(generation, revision)`, or no row when the generation is stale: "Delete my data" replaces the document with the empty one and rotates the generation, **in place**. The row is never deleted, so the revision keeps rising and the row is its own tombstone: a stale save, a stale reset or a delayed create can't bring old data back. A reset needs the current generation but not the latest revision, so it succeeds even if the person's tab hasn't seen their last save.
- The empty document is `financial_profiles_empty_state()` (internal, nobody may execute it directly); `src/lib/state/empty-state-alignment.test.ts` checks it equals `emptyAppState()`.
- `service_role` loses `delete`: only deleting the account removes a profile (`on delete cascade`). All three functions are `security definer` with an empty `search_path`, executable only by `service_role`.
- Tests: 81 pgTAP tests (generation mismatch, cross-account generation, sequential races, stale and repeated resets, delayed creates and saves before and after reset and account deletion, privileges, #73, versions, isolation, cascade), and `supabase/tests/concurrency.sh`, which races two real database sessions (ensure/ensure, save/save, reset/stale save, reset/reset) and shows the second one really waited. CI runs both.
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
- **Browser-state containment (interim, superseded by S3.3).** Since S3.3 a signed-in plan is saved to the account and kept in page memory only; page loads remove any leftover tab copies, and the account announcement below is unchanged. The S2 interim behavior was: plans are not yet saved to the account. While signed in, a plan is kept in **this tab's `sessionStorage` under a key derived from an opaque account marker** (SHA-256 of the user id, never the id itself): it survives a reload but not another account, a new tab or signing out. Signing out (or any page load while signed out) clears the tab's copies; a different account remounts the page so nothing in memory carries over; and every page load announces the current account to other tabs, so a stale tab clears its copy and reloads instead of displaying or saving another account's plan. The **pre-account `localStorage` notes are never loaded into an account and never deleted**: the app says they were kept on the device, for the S3 migration choice.
- **Tests:** unit tests for config, cookie policy, trusted origin, route access, recent authentication and the proxy; Playwright against the real `@supabase/ssr` and the local Auth server and mail catcher:
  - `tests/auth.spec.ts`: signed-out redirects and 401s; malformed, query-string and forged links; register → unconfirmed sign-in refused → link opened (nothing consumed) → explicit confirm → signed in; cookie attributes on every chunk and no session in `document.cookie`; single-use links; **refresh** (the stored session is marked expired so `proxy.ts` refreshes it with the refresh token, rather than shortening `jwt_expiry`); sign-out clearing every chunk; replayed cookies refused after sign-out; global sign-out; recovery (no enumeration, explicit continue, new password works, old one refused, other sessions refused on refresh); a superseded recovery link refused; and with **two accounts**: opening or cancelling a link for another account changes nothing, a forged link leaves the signed-in account in place, and an explicit switch signs in the new account and revokes the old session.
  - **Two-tab session binding:** a stale sign-out form (both scopes), a stale password form, and a confirmation page opened signed out or as another account are each refused after another tab changes the session, leaving the current account untouched and the link unused (it then works when reopened). A confirmation replayed outside the browser with no, `null` or a foreign Origin is refused and the token stays usable. Disabling the binding and Origin checks makes all five tests fail.
  - **Provider failures** through a test-only fault proxy between the app and local Supabase (`tests/support/auth-fault-proxy.mjs`, armed per fictional user and scope): failed local sign-out, failed global sign-out and a failed sign-out of others after a password change, each checking the message, the cookie state and what still authenticates afterwards; and during account switching, a failed validation of the new session (the old session's cookies are unchanged and it still refreshes; the email stays confirmed and the person signs in with their password), the same for a signed-out recovery link, and a failed retirement of the previous session (reported, and that session indeed still refreshes).
  - `tests/account-isolation.spec.ts` (updated in S3.3): two accounts sharing a browser (each sees only its own saved plan, nothing financial in browser storage, legacy notes kept and never loaded, the account's plan restored after signing back in), a stale tab resetting when another tab switches accounts, and a same-account tab left alone.
  - The existing journeys run signed in as fictional confirmed users. Since S3.3 each test gets its own user (`tests/fixtures/test.ts`), because a saved plan is shared by every session of an account. CI starts a local stack for them; no cloud credentials are used.
- **CI flake under investigation:** one CI run (`47735599231`) needed a retry of the registration test: "No email arrived" after the sign-up itself succeeded. Locally it did not reproduce (61/61 over 6 repeats on 2 workers); local mail rate limits are effectively off (`GOTRUE_RATE_LIMIT_EMAIL_SENT=360000`) and the first email after an Auth cold start uses the right template, so both are ruled out. Retries, timeouts and assertions are unchanged. The helper now reports what the mail catcher held when it gives up, and CI keeps traces plus the Auth and mail-catcher logs for every run, so the next occurrence identifies the cause.

**S2 hardening (typed authentication outcomes and password account switching; complete: PR #85, approved by ChatGPT and Codex at `c389fec`, merged into `main` December 16, 2026; not on alpha).** The two deferred S2 review requirements, implemented before S3.2b exposes persistence and before any external-user release:

- **Typed outcomes** (`src/lib/supabase/auth-outcome.ts`). Every session read answers one of three outcomes instead of "claims or null":
  - `signed_in` (verified claims);
  - `signed_out`, **only for explicitly recognized invalidation**: no session; an ended session (Auth's `session_not_found`, which auth-js turns into `AuthSessionMissingError`); an `AuthApiError` whose code is in `SESSION_ENDING_CODES` (`refresh_token_not_found`, `refresh_token_already_used`, `session_expired`, `session_not_found`, `user_not_found`, `user_banned`, `bad_jwt`, and `validation_failed` for a malformed refresh token); or an access token that fails local verification (`AuthInvalidJwtError`: malformed, expired, or signed with a key Auth did not publish; a JWKS fetch failure is a fetch error, not this). The codes were probed against local Auth: a revoked or deleted user's refresh token gives `refresh_token_not_found`, an ended session gives `AuthSessionMissingError`, a deleted user's access token gives `user_not_found` and a malformed refresh token gives `validation_failed`. auth-js reads the code from the body's `error_code` (or `code` with the API-version header). `validation_failed` is included because it is deterministic for that token; otherwise a corrupted cookie would lock the person out, since sign-in and sign-out both refuse while the state is unknown;
  - `unavailable` for **everything else**: Auth unreachable or 5xx, same-session refresh contention `409`/`conflict` (including auth-js's discarded concurrent refresh), `429`, and any 4xx without a recognized code. Tradeoff: an unrecognized but permanent refusal shows the 503 until the code is added here or the cookies expire, rather than risk signing anyone out on a guess.
    Only `signed_in` grants access; `unavailable` fails closed but is **never** a sign-out.
- **Proxy** (`src/proxy.ts`). Cookie writes from a refresh are held until the outcome is known. `unavailable` on a protected route answers **503** (`Cache-Control: no-store`, `Retry-After: 2`; APIs add `code: "auth_unavailable"`) and leaves every session cookie exactly as the browser sent it; public pages pass through, also without cookie changes. Only `signed_out` removes cookies and redirects to `/login` (pages) or answers **401** (APIs), so authorization rejection (401) and unavailability (503) stay distinct.
- **Retry and total duration of a refresh** (one request; the proxy refreshes, and server code then reads the refreshed cookies, so it does not normally refresh again):
  - **App retry:** only a same-session collision is retried, once after 300 ms (`REFRESH_ATTEMPTS = 2`), on a fresh client from the original cookies, in the proxy and in `currentAuth()`.
  - **Library retry (auth-js 2.120, unchanged):** network failures and 5xx on `/token` are retried inside one call with backoff 200, 400, 800 … 12 800 ms: up to 8 attempts, about 25.4 s of waiting. No attempt starts once it would end past 30 s from the first. `409` and other 4xx are not retried by the library.
  - **Worst cases:**
    - same-session contention: Auth itself waits up to 5 s on the session lock before answering `409`, so two attempts plus the pause take about 10.3 s plus network time;
    - Auth down or answering 5xx: about 25–30 s;
    - `409` then an outage: about 30.3 s.
  - **No per-attempt timeout.** The app sets no timeout on Auth requests, so one hung attempt is bounded only by Node's fetch defaults (10 s to connect, 300 s for response headers) and by the hosting platform's function time limit. Every one of these ends in a 503 with the session kept; none grants access.
  - **This is an S2 limitation, separate from S3.2b's deadlines.** It concerns only the Auth HTTP refresh before a request is authorized, and it is not relied on for data correctness. S3.2b's mandatory bounded database duration (API acceptance requirement 1: a per-request `statement_timeout` or equivalent, plus `lock_timeout` on every lock wait) applies to each profile RPC call and is not met or relaxed by anything here. S3.2b acceptance requirement 7 turns this into a mandatory authentication response budget; this slice does not add it.
- **Server code** uses `currentAuth()`; `currentClaims()` now throws `AuthUnavailableError` rather than returning null on a transient failure, so no caller can mistake an outage for a sign-out. Pages show the fixed `auth_unavailable` message. Session-changing actions (sign-out, password change, email-link confirmation, password sign-in) refuse before touching any token, session or link. The root layout passes an _unknown_ account state, and the browser-state containment then clears, announces and loads nothing, showing "We couldn’t check your sign-in just now. Your session on this device was not cleared and nothing in this tab was deleted." The transient messages say only what the app knows, that it did not clear the session. They never say the person is still signed in, because that is exactly what could not be checked.
- **Stored plan versus in-memory edits.** "Kept" on a transient failure means two things only: the session cookies, and the plan copy already written to this tab's `sessionStorage`. The app writes that copy after every change it applies to the plan. Anything not yet written is not guaranteed:
  - text typed into a field but not yet applied;
  - an advisor request that answered 503;
  - the in-memory state of a page that a full navigation replaced with the 503 page.
  After recovery the page reloads the stored copy, so only changes applied before the failure come back. The browser tests check the stored copy and the same Auth session (`session_id`) after recovery, not unsaved input. Server-saved profiles (S3.2b) follow their own rule (requirement 6): unsaved changes stay in memory and are never written to browser storage until a save's outcome is established.
- **Password sign-in while signed in (defined account switching).** `/login` stays reachable while signed in and says who is signed in and that signing in again signs that session out on this device first.
  0. The sign-in form is bound to the session (or signed-out state) `/login` was rendered for (form binding, purpose `sign-in`, as for the other session-changing forms). A form left open while another tab signed in, switched or signed out is refused with `session_changed` before the credentials are read, so it can neither replace nor retire the session now present.
  1. Credentials are checked on a detached client, so a failed sign-in (wrong password, unconfirmed address, rate limit, outage) changes nothing on this device.
  2. The new session is staged and validated (`stageSession`) before any cookie changes; if that fails, the unused new session is retired and nothing changes here.
  3. Its cookies are committed (`commitStagedSession`), replacing the previous ones.
  4. The previous session (another account, or an earlier session of the same account) is retired server-side (`retireSession`). On failure the person lands on `/account?previous=unconfirmed_password` with an honest message.
     If Auth cannot say whether a session is present, sign-in is refused with `auth_unavailable` rather than risk orphaning it. An Auth outage during sign-in is reported as `auth_unavailable`, no longer as "wrong password". The per-account browser state follows the account marker as before, so the previous account's plan copy is cleared from the tab.
- **Tests.**
  - Unit: the classifier against auth-js 2.120 error shapes (recognized refusals → signed out; transient and **unrecognized 4xx** → unavailable), `isServiceFailure` (a wrong password is never reported as an outage), bounded retry, the transient wording, and the proxy driving the real `@supabase/ssr` refresh path with stubbed Auth answers: 409 then success → 200 with refreshed cookies; persistent 409 → 503 with no cookie writes (page and API); 500, bodiless 503 and network failure → 503 with no cookie writes (through auth-js's own backoff); transient failure on a public page → passes with no cookie writes; 400 without a code or 403 with an unrecognized code → 503 with cookies kept; revoked refresh token (local Auth's body) → redirect / 401 with cookies cleared.
  - Playwright: the fault proxy can now fail one session's refresh with Auth's `409 conflict` (keyed by refresh token, disarmed only by that token so parallel tests cannot clear it). One test shows the page answering 503 with `Retry-After`, the API answering 503 `auth_unavailable` rather than 401, the cookies and this tab's plan copy unchanged, and the same session continuing once refresh works. Three two-tab stale-form tests show a refused sign-in leaves the intervening state untouched (the same cookies, and the session still refreshes): a form rendered signed out then sent after another tab signed in, one rendered as A then sent after another tab switched to B, and one rendered as A then sent after another tab signed out. The refresh-failure test runs for both `409` and an unrecognized 4xx, and checks the same `session_id` after recovery. Three switching tests cover: signing in as B while signed in as A (A's session is ended server-side); a failed sign-in as B (cookies and account unchanged); and a failed retirement of A (reported, and A still refreshes).
  - **Not covered:** a real held profile RPC colliding with refresh (S3.2b, requirement 4's own acceptance test) and hosted behavior.
- **Hosted preview:** follow [HOSTED_AUTH_CHECKLIST.md](HOSTED_AUTH_CHECKLIST.md); nothing there is done yet.
- **Not done in S2:** cloud auth settings for `wealth-advisor-dev` (templates, Site URL, redirect allow list, password policy, MFA) are not pushed; deployments are not configured (see Founder decisions). Account deletion, email change and MFA enrollment UI come later.

**S3.2a as built** (database only; merged in #80 as `8902c13`; no API route or client uses it yet). Migration `20261211000000_profile_session_authorization.sql`. Founder decisions: server-only access, stronger user-row locking, lock order user → session → profile, one-hour JWT expiry kept, S3.1 internalized, recent authentication required for resets in the API slice.

- **Server-only profile access.** `anon`, `authenticated` and `service_role` have **no** privilege on `public.financial_profiles` (not even `select`), and the owner-read policy is dropped. RLS stays enabled with no policy, so the table is default-deny even if a privilege is granted by mistake. The Data API answers 403/401 `42501` for every application role; the table owner (database administration) keeps full access.
- **RPC contracts** (the only functions any application role can execute; `service_role` only; `security definer`, `search_path = ''`, `lock_timeout = 2s`):

  | RPC | Returns | Status values |
  |---|---|---|
  | `get_financial_profile(p_user_id uuid, p_session_id uuid)` | `(status, generation, revision, state)` | `ok` (initializes the empty profile if missing), `session_inactive` |
  | `save_financial_profile(p_user_id uuid, p_session_id uuid, p_generation uuid, p_expected_revision bigint, p_state jsonb)` | `(status, revision)` | `ok` (new revision), `conflict` (generation or revision not current, or no profile; never creates), `session_inactive` |
  | `reset_financial_profile(p_user_id uuid, p_session_id uuid, p_generation uuid)` | `(status, generation, revision)` | `ok` (emptied, generation rotated), `conflict` (stale generation or no profile), `session_inactive` |

  `p_user_id` and `p_session_id` must come from the verified access token (`sub`, `session_id` from `getClaims()`), never from the request body. Invalid input (a null argument, `p_expected_revision < 1`) raises `22023`; a malformed UUID is refused by the Data API (`22P02`) before the call.
- **Internal functions** (no application role may execute them; no PUBLIC grant): `financial_profile_authorize`, and the S3.1 functions renamed with their bodies unchanged — `financial_profile_ensure`, `financial_profile_save_cas`, `financial_profile_reset_cas` — plus `financial_profiles_empty_state` and the bookkeeping trigger function (whose stray `service_role` execute grant from S1 is removed). The S1 and S3.1 public signatures no longer exist.
- **Session authorization** (`financial_profile_authorize`, run first by every RPC, in the same transaction as the profile work). It locks the `auth.users` row `FOR SHARE`, then the `auth.sessions` row `FOR KEY SHARE`, and then, reading the clock with `clock_timestamp()` after both locks are held, accepts only when:
  - the user exists, `deleted_at` is null, `is_anonymous` is false and `banned_until` is null or past;
  - the session exists, belongs to that user (`sessions.user_id = p_user_id`) and `not_after` is null or in the future.

  Anything else is `session_inactive`. A session of another account, a revoked (deleted) session, an expired, banned, deleted or anonymous account all give `session_inactive`, with no profile created or changed.
- **Expiry semantics.** Expiry (`not_after`, and the time-box or inactivity limits if enabled later) is evaluated **once per call, at the authorization instant**: after the locks are held, with `clock_timestamp()`. A call authorized before the limit completes even if it commits just after it; that window is the remainder of the call's own transaction. Its length is not bounded by the database migration (see "Duration of a call" below); S3.2b must bound it. Passing a time limit is not a revocation event, takes no lock and is not ordered against in-flight calls; the next call is refused. `not_after` is not protected by the session lock (`FOR KEY SHARE` does not block non-key updates), and does not need to be: Supabase Auth v2.199.0 sets it only when a session is created (SAML assertions) and never updates it afterwards (verified in its source: `ApplyGrantParams` in `createRefreshToken`; the cleanup job only deletes sessions past `not_after` + 72 h, with `SKIP LOCKED`). A direct SQL change to `not_after` during a call is outside the contract.
- **Lock order:** user row, then session row, then profile row, in every RPC; no RPC touches an auth row after the profile. The Auth server's observed statements lock users before sessions and child rows (deletion cascades), or touch only one of them.
- **Failure semantics:** `session_inactive` (the API answers 401 and clears the session cookies) is distinct from infrastructure failures, which **raise** and roll the whole call back: lock timeout `55P03` (the function's own `lock_timeout` bounds every wait inside the call, even when the caller's session allows unlimited waits), privilege errors `42501`, constraint violations `23514`, invalid input `22023`. The API answers 503 (400 for invalid documents) and never falls back to cached or browser-stored data. Nothing is partially applied.
- **Revocation ordering guarantee.** For a profile operation O authorized by session S of user U, and a revocation V of S or U (local, global or "others" sign-out, administrative session revocation, a password change that ends S, a ban, account deletion), the commit order is either: O commits first and V waits for it; or V commits before O takes its locks and O is refused with no change. A profile write is never committed after a committed revocation of its session or account.
- **Limitations:**
  - Revocation does not cancel an operation that committed first, and it does not retract data already returned; a response produced just before a revocation may reach the browser after it.
  - Access tokens stay valid until `exp` (3,600 s) for anything that does not go through these RPCs. Every future table with personal data must follow the same server-only pattern.
  - Same-account sign-in and token refresh wait for an in-flight profile RPC (user-row lock) until it commits or rolls back; other accounts are never affected. A refresh of the **same** session does not wait in the database: Auth locks the session `FOR UPDATE SKIP LOCKED`, skips the row the call holds `FOR KEY SHARE`, and retries in Auth for up to 5 s. It succeeds once the call commits (tested); a transaction holding the session longer than 5 s makes it fail with HTTP 409 `conflict` while the session stays valid (reproduced locally with a deliberately held 7 s transaction).
  - **Duration of a call.** `lock_timeout = 2s` limits **each individual lock wait** inside an RPC (user row, session row, profile row). It does not limit the RPC's total execution time, and it does not limit how long locks already acquired are held: they are held until the enclosing transaction ends. The migration therefore does **not** guarantee that a call holds the user or session lock for at most 2 s. A function-level `statement_timeout` cannot provide that bound either: PostgreSQL ignores it for the statement already running (verified locally: a function with `set statement_timeout = '100ms'` completed a 0.5 s sleep). Locally, the Data API's `authenticator` login role has `statement_timeout = 8s` and `lock_timeout = 8s` and `service_role` has none of its own; the values effective for the RPC path on hosted are unverified. The bound is an S3.2b requirement (below).
  - Deadlock freedom rests on the lock-order argument and on the Auth server's current statement order; the stress and race tests are evidence, not proof. PostgreSQL would still detect a deadlock and abort one side, and the RPC side fails closed.
  - **Dependency on Supabase Auth internals:** `auth.users(id, deleted_at, banned_until, is_anonymous)` and `auth.sessions(id, user_id, not_after)`, and the row-lock privilege of the function owner (`postgres` needs UPDATE on both tables; confirmed locally; the hosted preflight reported by the founder on 2026-12-11 found the privileges and columns present, PostgreSQL 17.12, JWT expiry 3,600 s, and the hosted database still on S1). A Supabase upgrade that changes these is caught by the CI tests against the CLI's Auth version, and must be rechecked on hosted before each release gate.
- **Session lifetime settings.** Today neither a maximum session lifetime (time-box) nor an inactivity timeout is configured, and the JWT expiry stays 3,600 s. Supabase does not delete `auth.sessions` rows when those limits are reached, so enabling either later **requires** a migration that adds the matching conditions to `financial_profile_authorize` (`created_at + timebox` and the last-refresh time `+ inactivity`, with `refreshed_at` read as UTC), kept equal to the project setting, before the setting is enabled.
- **Tests:**
  - pgTAP (125): privileges including inherited and PUBLIC grants, the exact set of executable functions, no policies, every authorization refusal, clock time after locking, all S3.1 behaviour through the RPCs, #73/shape/version/size, rollback with no partial change, cascade.
  - `supabase/tests/concurrency.sh` (69 checks): the S3.1 races through the RPCs; operation-first and revocation-first for initialization, read, save and reset against sign-out, global sign-out, ban, password change and account deletion; lock timeout with rollback; rollback releasing a waiting revocation; two accounts never blocking each other. Each case proves the blocking relationship with `pg_blocking_pids`.
  - `supabase/tests/auth-integration.mjs` (65 checks, real Auth server and Data API): direct access denied for every role; RPC and helper permissions; every revocation path; operation-first races where the Auth server's own statement waits for the RPC; refreshes of another and of the same session delayed but successful. On failure or interruption it ends held transactions before deleting its fictional users, and removes any left by an earlier interrupted run.
  - CI's `database` job starts the local Auth and Data API and runs all three.
- **S3.2b API acceptance requirements** (from the S3.2a review; the profile API must meet all of them before it is exposed):
  - *Design:* [specs/S3_2B_PROFILE_API.md](specs/S3_2B_PROFILE_API.md) (revision 3, approved and merged in PR #86). Founder decisions, December 16, 2026: D1 budgets approved (the 15 s re-check interval is never proof that an unanswered write rolled back); D2 role-level `service_role` deadline approved; D3 120 KiB cap approved subject to representative document testing; D4 deterministic engine load check approved; D5 fail-closed unreadable profiles approved; D6 distributed rate limiting deferred until before external user access; D7 10-minute recent authentication for resets approved. Implementation is split into S3.2b-1 (auth budgets and database deadlines) and S3.2b-2 (profile API, validation, outcome classification, acceptance tests).
  - **S3.2b-1 as built** (requirement 7 and the deadline half of requirement 1; local only):
    - `src/lib/supabase/auth-budget.ts`: every server Supabase client (proxy, `currentAuth()`, server-action, staging and detached clients) uses a budgeted fetch:
      - 6 s per `/token` attempt, 3 s per other Auth call, 8 s per phase;
      - at most two refresh requests per phase, counting auth-js's own retries and the S2 409 retry together.
    - A spent budget answers with a synthetic, non-retryable 408 budget code. auth-js stops on it, and the classifier maps it to `unavailable` (`auth_attempt_timeout` or `auth_deadline`), never `signed_out`.
    - **Every server action's Auth work enforces the phase deadline** (PR #87 review):
      - **`withSessionClient`** (sign-up, password reset, password change, sign-out, reading the current session) buffers cookie writes. It applies them only if:
        - the work finished in time;
        - the budget was not exhausted (the overall deadline did not pass and no request was answered by the budget). An earlier attempt that merely timed out does not count: when a retry within the deadline gets Auth's rotated session, that session is stored;
        - the final state holds a session written in that phase.

        So budget exhaustion never clears cookies, and late work never publishes any. A sign-out clears this device's cookies explicitly, whatever the provider answered.
      - **`withDetachedAuth`** (password sign-in, email-link verification, retiring a session) and **`stageSession`** discard a late result, so it can never reach a session commit.
      - **Uncertain outcomes are reported as uncertain:**
        - an email-link check that timed out or hit an Auth failure shows `link_unconfirmed`, never `link_invalid`;
        - a password change without a definite answer shows `password_unconfirmed`.
    - Migration `20261216000000_profile_api_deadline.sql`: `service_role` `statement_timeout = 2500ms`. It is not applied to any hosted project (H3).
    - Tests:
      - unit: the budget, the retry cap, and the proxy on the real auth-js refresh path with a hung Auth server;
      - pgTAP: the role setting and the RPCs' 2 s lock_timeout;
      - integration: a 3 s Data API call as `service_role` is cancelled with `57014` at about 2.5 s;
      - Playwright with new fault-proxy `hold` and `withhold-once` faults (T-B1, T-B4, T-B5).
    - **Observed local provider behavior** (Auth v2.199.0, recorded rather than assumed): when the first refresh reached Auth and its answer was lost, the SDK's second attempt in the same phase recovered the session (≈ 6.3 s). The old refresh token was still accepted immediately and 12 s later. The design does not rely on either behavior.
    - Known noise: auth-js logs unrecognized Auth API errors from a server client's initial session load with `console.error`, including the budget answers (fixed message, status and code only; no tokens).
  - **S3.2b-2 as built** (requirements 1–6; local only; the route is not called by any UI until S3.3):
    - **Files:**
      - `src/app/api/profile/route.ts`: `GET`, `PUT` and `DELETE` per spec §2. `POST` and `PATCH` get 405.
      - `messages.ts`: the fixed §2.6 texts.
      - `src/lib/supabase/profile-rpc.server.ts`: the only database client. It makes one request to one of the three RPCs, with a 4 s client timeout, and classifies the result per §2.5.
      - `src/lib/state/profile-document.ts`: `parseProfileDocument`, `sameDocument` and the shared provider-fact predicate.
      - `profileApiConfig()` in `config.ts`.
    - **Rollback allow-list:**
      - `22023`, `22P02`, `23514`, `55P03` and `57014`, each with its measured PostgREST HTTP status, in `src/lib/supabase/rollback-evidence.json`.
      - Every code is reproduced through the real Data API with the row unchanged (T-O6, `auth-integration.mjs`).
      - `42501` was removed: the route's calls cannot reach it.
      - It applies only with `PROFILE_ROLLBACK_EVIDENCE=on`. That is set for the local test server only; hosted stays off until H3.
    - **Proxy answers:**
      - API 401s carry `code: "sign_in_required"`;
      - `PUT` and `DELETE` proxy answers carry `outcome: "not_committed"`;
      - every proxy JSON answer sends `nosniff`.
    - **Tests:**
      - unit: the document refusal matrix; semantic equality; every §2.5 classifier row with rollback evidence on and off; every §2.6 contract row for each method; configuration (T-H2); the static access boundary (T-A9);
      - integration: T-O6;
      - Playwright: lifecycle, conflicts, two-account isolation, revocation, held-lock reads and writes with a concurrent same-session refresh, an unreadable stored document, and sizes. These are T-A1, T-A5, T-A7, T-P1–T-P3, T-C1–T-C4, T-S1, T-D2, T-D3, T-R1, T-R2, T-V6, T-V9, T-V10 and T-E1.
    - **Revised D3** (founder decision, December 17, 2026):
      - **Limits:** 512 KiB per schema-parsed document (measured on what would be stored), 576 KiB per request body, and 1 MiB of `jsonb` per stored document. The last is set by migration `20261217000000_profile_document_size.sql`, applied locally only.
      - **Audit history:** the 1,000-entry limit is kept, and history is never truncated to fit.
      - **Why:** the first T-V9 run refused the heavy realistic profile (232,133 bytes compact, 248,182 `jsonb`) under the original 120 KiB cap. About 100 KB of it was the 1,000 audit events.
      - **Now:** it is accepted with 2.26× compact and 4.2× `jsonb` headroom. A document of exactly 512 KiB is accepted (540,335 bytes `jsonb`), and one byte more gives 413.
      - **Performance:** validation takes about 5 ms at 512 KiB. Real save and read round trips take ≤ 74 ms.
      - Measurements are in spec §4.
    - **PR #88 review corrections:**
      - **Redirects:** RPC requests refuse redirects (`redirect: 'error'`). A redirected write is `outcome_unknown`, and a redirected read is `profile_unavailable`. Exactly one request is made, and nothing reaches the redirect's destination. This is checked with the real Node `fetch` against two fictional local servers (`tests/profile-rpc-redirect.spec.ts`; the unit suite has no network), with a control proving the rig would detect a follow.
      - **Reset consistency:** a committed reset must name a generation different from the requested one; otherwise the answer is `outcome_unknown`, like a save whose revision isn't base + 1.
    - **Nonblocking, for later:**
      - A missing-configuration integration test: today `profile_unconfigured` (503) is covered at the unit layer for every method (T-H2). Exercising it through the real stack needs a second app server started without `SUPABASE_SECRET_KEY`, which Playwright's single web server does not provide.
      - `parseStored` (browser storage) still checks only progress provenance. Switching it to the shared predicate would also refuse provider ledger facts on load: a stricter behavior change, deferred.
      - T-L1 is asserted at the unit layer only: browser tests can't read the test server's logs.
      - T-O2 and T-O3 local database variants are covered by unit stubs, not by raising the deadline in the test database.
  - **S3.3 as built** (client persistence; the first UI use of the profile API):
    - **Files:**
      - `src/lib/state/profile-sync.ts`: `ProfileSync`, the only client of `/api/profile`. Pure logic with injected `fetch` and timers.
      - `src/lib/state/use-app-store.ts`: signed in, the plan is loaded from and saved to the account; signed out, it stays in page memory only (as before).
      - `src/components/advisor/save-status.tsx`: the save state and the person's choices. Every text is fixed (`SYNC_TEXT`).
      - `session-scope.tsx` no longer keeps per-tab plan copies and removes any left by S2. The account, privacy and landing texts now describe saving to the account.
    - **Loading:** `GET` on page load. The plan is shown only after a successful read. A failed read shows no plan and no fallback data, with "Try again" where retrying can help. An unreadable stored plan is reported, not opened or changed. `profile_unconfigured` (no profile storage on this server, e.g. a Preview without the secret key) keeps the plan on the page only, with a notice.
    - **Saving:** edits are saved 800 ms after the last change, as a compare-and-set `PUT` at the generation and revision the page holds. One request at a time; edits made during a save become a new save on the committed revision. What is sent and compared is the stored form (last 12 turns, redacted), so nothing is re-sent for an unchanged plan. A `200` is trusted only when its revision is the base + 1.
    - **No automatic write retries:** after any write that did not commit, or whose outcome is unknown, autosave pauses until the person chooses. Reads may repeat; writes never do.
      - **Confirmed refusal or rollback** (`not_committed`): the server's fixed text, changes kept on the page, "Try again".
      - **Unknown** (`outcome_unknown`, a lost response, a timeout, any non-JSON or unclassifiable answer): "We can't tell whether your last change was saved." One automatic re-read after `recheckAfterMs` (15 s by default), and "Check now". The re-read applies spec §5 exactly: same generation and the intended content gives the saved-state statement "Your changes are in your saved profile." (never "your save succeeded"); same revision with other content stays undetermined and offers "Save again" (same base, so at most one commits); a newer revision is a conflict; a new generation means the plan was reset elsewhere; a failed re-read keeps everything.
    - **Other tabs and devices:** a tab with nothing unsaved re-reads on focus and shows a newer save with a notice. A `409` loads the saved version and first offers only **Show the saved version** (or **Show the reset plan**). That puts the saved version on the page and holds the page's own plan separately, in memory. Only then does the person choose **Keep this saved version** (edits they made while reviewing are saved as usual) or **Use my version instead** (the held plan returns to the page and is saved on top of the version they saw). So nothing replaces a saved version the person has not seen, and reset data is never restored without that explicit choice. There is no field-level merge.
    - **Start fresh (reset):** signed in, "Clear everything" becomes **Start fresh** with an inline confirmation. It sends `DELETE` for the generation the page shows, only when nothing is in flight or unresolved. `403 reauthenticate` links to sign-in. A `409` resets nothing and shows the changed plan. An unknown reset is never repeated: a re-read showing a new generation holding the empty plan says "Your saved profile was reset."; otherwise the saved plan is shown and the person may start fresh again.
    - **Session end:** a `401` stops saving and keeps the changes on the page, saying that signing in again will discard them (approved decision S3.3-B below). Infrastructure failures never sign the person out.
    - **Edits during a read:** an edit made while a focus re-read is in flight shows as unsaved at once; it is sent only when the read answers, against the base the page holds, so a newer save elsewhere becomes a conflict. It is never replaced, and never shown as saved.
    - **A change before the choice is confirmed:** if another save or a reset lands while the person is reviewing, "Use my version instead" is refused by the server (`409`) and the page asks for a new review of the newer version; nothing is resent automatically.
    - **Leaving the page** with unsaved or unconfirmed changes asks first (`beforeunload`).
    - **PR #89 review corrections** (Codex, two P1s on `2a3fc4d`): the review step before "Use my version instead", and saving edits made during a focus re-read. Regression tests: seven unit tests across the two findings, each failing without its fix; the browser conflict tests assert that the replace choice is absent until the saved version is shown. Follow-up (after the founder's review of the same findings): the unsaved status during a focus re-read is shown immediately, and unit and browser regressions cover a newer save and a reset arriving before "Use my version instead" is confirmed, and an edit during a held focus re-read.
    - **Tests:**
      - unit: `profile-sync.test.ts` covers every §5 row, conflicts, resets, refusals, session end, and asserts the number of writes in each case;
      - Playwright, real local stack: `tests/profile-persistence.spec.ts` covers restore after reload and on another device; another tab's save shown on return; both conflict choices with a held write; a lost response after commit (re-read confirms, one `PUT`); a save lost before the server (undetermined, one explicit resend, one commit); a confirmed rollback from a held row lock (no retry, even after a new edit); a session revoked mid-edit; start fresh with a stale tab unable to restore data; a lost reset answer (one `DELETE`); and a reset needing a recent sign-in (the server's `403`, injected at the browser). `tests/account-isolation.spec.ts` was updated (above). The journeys now wait for "All changes saved" before each reload, so their reload steps exercise the server restore.
    - **Decisions (founder-approved, December 21, 2026):**
      - **S3.3-A, legacy pre-account notes:** the one-time "bring these notes into my account / start fresh" choice (§5) is **deferred** to its own slice. The notes stay on the device, untouched and never loaded, exactly as in S2.
      - **S3.3-B, session ended mid-edit:** no in-page sign-in. The page keeps the changes and says that signing in again discards them. Spec §3.1 item 4 said S3.3 keeps unsaved edits "across any sign-in prompt"; doing so needs a same-account in-page re-authentication flow (new auth surface), which is not built. Infrastructure failures (`503`) never end the session, so this only follows an authoritative session end (sign-out elsewhere, password change, revocation). This amends spec §3.1 item 4 for S3.3.
      - **S3.3-C, conflicts are whole-document:** the person keeps one version or the other; there is no field-level merge.
    - **Not in S3.3:** the legacy-notes import (S3.3-A), account deletion, and any hosted enablement.
  - **S3.4 acceptance** (the §8 S3 criteria, each against the real local stack; local only, no hosted run):

    | §8 S3 criterion | Status | Evidence |
    | --- | --- | --- |
    | Milestone journey end to end | Met | `tests/s3-acceptance.spec.ts`: real registration and email confirmation → conversation with the person's numbers and the engine's finding → saved → sign out (nothing left on the page) → sign back in → same plan, same finding, and the identical stored generation, revision and document. The golden journeys (`golden-journey`, `emergency-journey`, `retirement-journey`) also run signed in and restore from the server on reload. |
    | B cannot read or overwrite A | Met | `profile-api.spec.ts` T-A5/T-A7; `account-isolation.spec.ts`; pgTAP isolation tests. |
    | Engine outputs identical after a save and load round trip | Met | `s3-acceptance.spec.ts`: each guided journey's **final** document (accepted steps and reported progress, ended as the browser journey ends it) and the heavy realistic document go through the API and database and come back semantically equal, with `derive()` output deeply equal. `src/test/final-journey-documents.test.ts` pins those documents to the browser journeys' figures (home runway 2.8 with five steps accepted; emergency runway 2.7; retirement $108,000 invested, 0.5 funded), so they can't drift back to earlier checkpoints. |
    | Forged provider facts refused with a notice | Met | `s3-acceptance.spec.ts`: a well-formed provider-verified record gets `422 provider_facts` with its fixed text, `not_committed`, and the saved profile is unchanged; also `route.test.ts` (T-V4) and pgTAP. |
    | No financial data in `localStorage` while signed in | Met | `account-isolation.spec.ts` checks `localStorage` and `sessionStorage` for two accounts. |
    | #77 tests pass | Met | pgTAP generation tests, `concurrency.sh` (reset vs stale save, reset vs reset), `profile-api.spec.ts` T-C1–T-C4, `profile-persistence.spec.ts` (start fresh with a stale tab, lost reset). |
    | Active-session verification | Met | `profile-api.spec.ts` T-S1 replays a revoked session without forcing token expiry (`401 session_inactive`); `profile-persistence.spec.ts` (session revoked mid-edit). |
    | S2 tab-only storage and legacy-notes choice replaced | **Partly met** | Tab-only storage is replaced by the server profile; the two-account shared-browser test passes. The one-time legacy-notes choice is **deferred** (founder decision S3.3-A): legacy notes stay on the device, untouched and never loaded. |

    - **Account deletion:** named in the §8 S3 scope line but tested by no criterion, and not built. Founder decision (December 22, 2026): tracked separately as #91, required before any external beta access; not part of S3.4. Hosted acceptance ("Hosted deployment acceptance" above) is also not run: no hosted project has the S3 migrations or the profile API enabled.
  1. **Bounded database duration.** Every profile RPC call runs under an explicit overall deadline enforced outside the function: a per-request `statement_timeout` (or equivalent server-side setting for the role and connection the API uses) and a client-side request timeout, both shorter than Auth's 5 s same-session refresh retry window (target ≤ 3 s total). Two different things must not be confused:
     - **Database atomicity.** A transaction the database confirms as rolled back, including one cancelled by the server-side `statement_timeout` (`57014`), leaves no committed change and no partial write.
     - **Transport uncertainty.** A client-side request timeout, network failure or lost response says nothing about the transaction: it may have been rolled back, may never have started, or may have **fully committed**.

     A timed-out **read** is a 503 with no fallback data. A save or reset with a confirmed rollback is a confirmed failure. A save or reset whose response timed out or was lost is an **unknown outcome**, handled by requirement 6, and is never reported as a confirmed failure. Tests: a deliberately blocked RPC is cancelled by the server-side deadline, reported as a confirmed rollback, and leaves the profile unchanged; the effective setting is verified on the hosted project as part of the hosted acceptance checks.
  2. **Short transactions.** Each API request makes exactly one profile RPC call, in its own transaction, as a single Data API request (PostgREST commits it on return). Document validation, the sensitive scan and any other slow work happen **before** the call; nothing (network calls, model calls, retries, logging to external services) happens while a transaction is open.
  3. **No application-managed transactions.** The server never wraps a profile RPC in `begin … commit`, a direct database connection holding a transaction, or a multi-statement batch. Enforced by code review and a test or lint rule that profile access goes only through the three RPCs via the Data API client.
  4. **Same-session refresh contention.** A refresh that fails during a profile call with HTTP 409 `conflict` (Auth's "Too many concurrent token refresh requests on the same session") is **transient**, not a revocation: the server and client must not clear the session, sign the person out or treat it as `session_inactive`. They retry the refresh with a bounded backoff (for example up to 3 attempts within a few seconds), and only an authoritative refusal (invalid or revoked refresh token, or `session_inactive` from the RPC) ends the session. Test: a refresh forced to collide with a held profile call is retried and the person stays signed in.
  5. **Fail-closed authorization preserved.** Only `ok` grants data; `session_inactive` → 401 and session cookies cleared; `conflict` → 409; any error, timeout or unexpected result (including `55P03` lock timeout, `57014` statement timeout, `42501`, network errors) → 503 with no data and no fallback to cached or browser-stored financial data, and the session is **not** cleared for these. `p_user_id` and `p_session_id` come only from the verified token, never from the request. For a save or reset, a 503 states whether the rollback is confirmed or the outcome is unknown (requirement 6).
  6. **Write outcome classification and reconciliation.**
     - **Three outcomes.** Every save and reset result is classified as exactly one of:
       1. **confirmed commit**: the RPC returned `ok`;
       2. **confirmed rejection or rollback**: the RPC returned `conflict` or `session_inactive`, or the database reported an error that rolled the transaction back (for example `55P03`, `57014`, `42501`, `23514`, `22023`), or the request is known never to have been sent;
       3. **unknown outcome**: a transport failure, connection interruption or response timeout after the request may have reached the database.

       A network or response timeout is **never** classified as a failed database transaction. The API answers an unknown outcome with a distinct result (for example 503 with an `outcome: "unknown"` indicator) that the client cannot mistake for success or for a confirmed failure.
     - **Reconciliation of an unknown outcome:**
       - Do not blindly retry the save or reset.
       - Retrieve the latest authorized profile with `get_financial_profile` and examine its generation, revision and document state.
       - Generation and revision alone cannot always establish which operation committed, particularly when several sessions are active: a revision one higher than expected may be this save or another session's save; a new generation may be this reset or another session's.
       - The customer's unsaved changes stay in memory (never written to browser storage) and remain available until the outcome is established or the customer resolves it.
       - No later write may overwrite newer data: every save keeps naming the generation and revision it was based on, and a mismatch is a conflict, not an overwrite.
       - When the outcome cannot be safely established, the customer resolves it explicitly (for example: keep the saved version, or reapply the unsaved changes on top of it). The system never silently picks one.
       - A reset is never repeated automatically, and never sent against a generation newer than the one the customer asked to reset.
     - **Error handling:**
       - Infrastructure failures (database unavailable, timeouts, transport errors, unknown outcomes) never clear otherwise valid authentication cookies.
       - Authorization rejection (`session_inactive`, 401) is distinct from database unavailability (503).
       - An uncertain outcome is never presented as a confirmed success or a confirmed failure.
       - The API and its documentation never promise that aborting an HTTP request (client timeout, navigation, `AbortController`) cancels the database transaction: the request may already be running, or still queued, and may commit afterwards.
     - **To evaluate in the S3.2b specification (no decision yet):** whether the existing generation and revision protections are sufficient for safe reconciliation. Relevant facts from S3.1/S3.2a:
       - A save commits only at the exact generation and expected revision and increments the revision by one. A reset rotates the generation in place and still increments the revision, so revisions never repeat.
       - So a save resent with the **same** generation and expected revision can commit at most once in total with the original. It can never overwrite a newer revision or resurrect data from before a reset.
       - A read does not wait for an in-flight write, so "unchanged" is conclusive only once the original request can no longer commit. The specification must establish that bound (the server-side deadline from requirement 1 plus any connection-pool or queue wait before the statement starts) or treat "unchanged" as not yet established.
       - Comparing the stored document with the one sent distinguishes "this save committed" from "another session saved" only when the contents differ.
  7. **Authentication response budget.** Authorizing a request is part of its response time, and today it has no deadline (S2 hardening, "Retry and total duration of a refresh": up to about 30 s of library backoff, and no timeout on a single Auth attempt). Before the profile API is exposed:
     - Every server-side Auth request (proxy refresh, `currentAuth()`, staging and retiring sessions) runs with a **per-attempt timeout**, and authorizing one request has an **overall authentication deadline** covering auth-js's own retries and the app's one same-session `409` retry. The values are set in the S3.2b specification (no decision yet).
     - When the authentication budget runs out, the answer is 503 `auth_unavailable`: the session is not cleared, it is never a 401, and **no profile RPC is started**.
     - The authentication budget, the database deadline of requirement 1 and the response itself together fit inside the hosting platform's function time limit with a margin, so the API always answers before the platform cuts the request off. An unanswered request would be an unknown outcome for a write (requirement 6).
     - Tests: an Auth refresh that never answers (held by the fault proxy) gives 503 within the budget with cookies kept and no RPC call; a same-session `409` followed by success stays within the budget.

       An idempotency ledger, request IDs stored in the database or any other new architecture requires separate founder approval.
     - **Acceptance tests** (with fault injection between the API and the Data API, or equivalent):
       - successful commit followed by a lost response: classified as unknown, with no second write. It is reconciled as committed **only** when the evidence establishes that outcome: the original request can no longer commit, and the stored document matches the one sent, and no other session could have produced the same state. Otherwise the outcome stays unknown and the customer resolves it explicitly. A variant test has another session write identical content, and the outcome must stay unknown;
       - confirmed database rollback: classified as a confirmed failure, the profile unchanged, unsaved changes kept;
       - timeout before the mutation reaches the database: unknown until reconciled, and no duplicate write if the original arrives late;
       - timeout with an unknown transaction outcome: never reported as success or failure until reconciled;
       - another session saving before reconciliation: detected, no overwrite, explicit resolution offered;
       - another session resetting before reconciliation: detected, no write into the new generation, no automatic reset;
       - reset succeeds but its response is lost: no second reset. It is reconciled as committed only under the same evidence rule as a save; a new generation alone is not enough, because another session may have reset. Otherwise the outcome stays unknown and the customer resolves it explicitly;
       - reconciliation itself fails (read times out or errors): the outcome stays unknown, unsaved changes kept, the session not cleared;
       - unsaved changes stay available to the customer in every case above.
- **S3.5 hosted acceptance** (not started; nothing on a hosted project changes without founder approval). Actionable plan, split into read-only checks, approved infrastructure changes and the acceptance run: [specs/S3_5_HOSTED_ACCEPTANCE.md](specs/S3_5_HOSTED_ACCEPTANCE.md). It brings the S3 work to the protected preview on `wealth-advisor-dev`. Production, `release/alpha` and the YC demos stay unchanged.
  - **Founder decisions and approvals needed first:**
    1. **Migrations:** approve applying each S3 migration to `wealth-advisor-dev`. The hosted database is on S1 only. In order: `20261210000000_profile_generation.sql` (S3.1), `20261211000000_profile_session_authorization.sql` (S3.2a), `20261216000000_profile_api_deadline.sql` (S3.2b-1, H3; sets a 2.5 s `statement_timeout` for every `service_role` caller on the project), `20261217000000_profile_document_size.sql`. The checklist asks for separate approval of the last two.
    2. **Preview scope:** which Git branch's protected Preview runs S3.5. Today's Phase A variables are scoped to `feat/s2-authentication`, and nothing is set for all Preview branches. A dedicated branch scope keeps every other deployment unchanged.
    3. **Secret key (H5):** the founder enters `SUPABASE_SECRET_KEY` as a server-only variable in that scope only.
    4. **Rollback evidence:** whether to set `PROFILE_ROLLBACK_EVIDENCE=on` there once H3 is recorded. Until then every database error on a hosted write is reported as `unknown`, which is safe but less precise.
    5. **Who runs the read-only checks:** H1 (JWT algorithm), H2 (PostgREST pool timeout) and H4 (`maxDuration`) are read-only. Vercel access is with ChatGPT; Supabase settings are with the founder.
  - **Checks to record** in [HOSTED_AUTH_CHECKLIST.md](HOSTED_AUTH_CHECKLIST.md) §4a: H1–H5, then the "Hosted deployment acceptance" rows below (#77 hosted compatibility), then the first milestone journey, a save and reload, and a conflict between two tabs on the protected preview, with fictional accounts only. The local suites stay the regression evidence; their database-level fault injection (held locks, direct SQL) is not repeated on hosted.
  - **Not in S3.5:** advancing `release/alpha` (Phase B, blocked by the Resend sending domain), account deletion (#91), the legacy-notes choice (S3.3-A), and any external user.
- **Hosted deployment acceptance (before any profile API is exposed):** apply the S3.1 and S3.2a migrations only with founder approval; confirm the function owner can still lock `auth.users`/`auth.sessions` and the columns above exist; confirm the time-box/inactivity settings are still off (or the migration above exists); run the revocation rows (local and global sign-out, password change, ban, deletion) and the Data API denial checks against the hosted project with fictional accounts.

First milestone: register → sign in → financial conversation → save → sign out → sign back in → resume the plan.

## 1. Existing infrastructure

Snapshot at the plan's baseline (`4324467`), kept for context; the status at the top of this document supersedes it.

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
- `financial_profiles` (S1, S3.1, S3.2a):
  - **Server-only, reads included (S3.2a).** No application role (`anon`, `authenticated`, `service_role`) has any table privilege and there is no policy; RLS stays on as default deny. Earlier designs let signed-in users read their own row with RLS, but an access token stays valid for up to an hour after sign-out (S3.2 discovery), so direct reads would expose profiles to revoked sessions. The owner-read policy is gone.
  - The server takes `sub` and `session_id` from the verified access token and calls `get_financial_profile`, `save_financial_profile` or `reset_financial_profile` with the secret key. Each first authorizes the session in the database (above, "S3.2a as built") and then runs the S3.1 logic: atomic compare-and-set on generation and revision, creation only by the get/ensure path, reset in place with generation rotation. Results: `ok`, `conflict` (409), `session_inactive` (401).
  - The server still validates the whole document first; the database constraints (#73, shape, size, version) apply to every write.
  - **Deletes:** "Delete my data" is `reset_financial_profile` (empties the document and rotates the generation in place; the API will require recent authentication); account deletion removes the row by cascade.
- `provider_connections`, `provider_accounts`, `imported_fact_confirmations`: owner **select** only. All writes go through server routes after consent and ownership checks.
- `provider_secrets`: RLS on, **no policies at all**, and all grants revoked from `anon`/`authenticated`. Only server code holding the secret key can touch it, and it only ever sees ciphertext.
- **Tests:** pgTAP (`supabase test db`) for user A versus user B (select, update, delete, insert-as-other) and for anonymous access. The check constraint rejects forged provider facts. Route-level tests use two real local users.

## 5. Browser-to-server persistence migration

- **Signed in:** the profile loads from `GET /api/profile` (`get_financial_profile`). Saves are debounced `PUT /api/profile {generation, revision, state}`. The server re-validates with `appStateSchema`, the sensitive scan and the provider-fact refusal, then saves through `save_financial_profile`. A generation or revision mismatch returns 409; an inactive session returns 401; any database or authorization failure returns 503. `localStorage` is **not** used for financial data while signed in (shared-device safety). `StateStore` gets an async remote implementation.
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
| `PROFILE_ROLLBACK_EVIDENCE` | server only | S3.2b-2 | `on` only where H3 is recorded (locally: the test server). Otherwise every database error on a profile write is `unknown`. Not set on any hosted project. |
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
     - **S3.2b meets the "S3.2b API acceptance requirements"** listed under "S3.2a as built": bounded database duration, one short RPC transaction per request, no application-managed transactions, same-session refresh `409` treated as transient, fail-closed handling of every non-`ok` result, write outcome classification with reconciliation (unknown outcomes never blindly retried or reported as confirmed), and an end-to-end authentication response budget (requirement 7).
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

- **#77, profile reset race.** Mandatory before S3 exposes persistence. The database part is merged (S3.1, S3.2a); the API and client acceptance tests (S3.2b onward) remain.
- **Active-session verification (S3, mandatory).** Before any sensitive financial operation, confirm the session is still active with Supabase Auth instead of trusting a locally validated JWT alone; proven by replaying a revoked session without forcing token expiry (S3 acceptance above). The database side is merged in S3.2a (every profile RPC checks the session in `auth.sessions`); the API replay test belongs to S3.2b.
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

- **#77, hosted compatibility of session authorization (S3.2a).** Mandatory before any profile API is exposed on a hosted project: the "Hosted deployment acceptance" checks in "S3.2a as built" pass on that project (migrations applied only with founder approval; function owner can lock `auth.users`/`auth.sessions`; required columns present; time-box and inactivity limits off or matched in `financial_profile_authorize`; Data API denial and every revocation path verified with fictional accounts). Repeat after any Supabase Auth or Postgres upgrade.

## Standing constraints (unchanged by this plan)

- **Frozen YC demos:** the YC link redirects to Demo 3 (`release/yc-demo-3`, `d3a7369`); Demo 2 (`release/yc-demo-2`, `9868ce2`) is kept for rollback. Their deployments, domains, protection exceptions and the redirect rule are untouched, and no env vars are added to them. They are immutable builds, so auth on `main` can't change them.
- **Hosted OpenAI stays disabled:** `OPENAI_HOSTED_ACCESS_CONFIRMED` stays unset on deployments.
- **No real Plaid connectivity:** only `sandbox.plaid.com`, and no Production, Development or Trial connections.
- **Existing guards stay:** the provider-import guard in `state-wire.ts` and every release blocker (#68–#71, #73–#75) remain open until fixed and independently verified. Auth doesn't relax them.
- **S5 (provider vault and linking) needs separate founder approval.**

## Retention and deletion

- **Profile:** deleted with the account (`on delete cascade`) and erasable via "Delete my data" (`DELETE /api/profile`), which empties the stored document in place; the row keeps only the user id, generation, revision and timestamps. Conversation turns stay capped at the last 12, as today.
- **Provider data:** on revocation, accounts and balances are deleted immediately and the connection stops counting. The encrypted token is kept only in a removal job until Plaid confirms the Item is removed (or it's escalated), then deleted. Audit events record that a revocation happened, without amounts.
- **Backups:** the free tier's backup and log retention must be confirmed and stated in `/privacy` before outside users. A deleted row can persist in platform backups until they expire.
- **No promises before verification:** no customer-facing privacy or deletion promise (in `/privacy`, the UI or marketing) is made until the actual retention and deletion behaviour has been verified end to end. That covers the profile delete, account deletion cascade, removal jobs, platform backups and logs.
- **Inactivity:** a free project pauses after inactivity. That's acceptable for the milestone and is a known limitation before any beta.

## Founder decisions needed

1. Create the free project `wealth-advisor-dev` (us-east-1) in the **Wealth Advisor** organization, not Homepilot.ai, after verifying availability and a $0 cost. Synthetic data only.
2. ~~Signed-out experience on production.~~ **Decided (F-25):** sign-in is required everywhere except the public authentication pages and `/privacy`, as S2 implements.
3. **Deployment after S2 merges (superseded December 15–16, 2026):** alpha now deploys from `release/alpha`, not `main`, so merging S2 did not change alpha. When `release/alpha` is advanced to include S2: until `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `APP_ORIGIN` are set there and the cloud auth settings are configured, every protected page on that deployment answers 503 (fail closed). The frozen YC deployment is an immutable build and is unaffected.
3. A custom SMTP sender before inviting anyone outside the Supabase team (later; not needed for the founder milestone).
