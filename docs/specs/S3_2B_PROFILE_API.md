# S3.2b — Secure financial profile API: technical specification

**Status:**
- **Revision 3** (December 16, 2026). It incorporates the founder's decisions on D1–D7 (§9), the corrections from ChatGPT's review of revision 1, and the final contract corrections from its review of revision 2 (both listed in §11). The architecture, D1–D7 and the two-PR split are approved.
- **Implementation:** S3.2b-1 is merged (PR #87). S3.2b-2 is implemented on its PR branch (PR #88). **D3 was revised on December 17, 2026** (§9): the first measurement showed that the heavy realistic profile did not fit 120 KiB. The limits are now 512 KiB per document, 576 KiB per request body and 1 MiB of `jsonb`, and T-V9 passes with them.
- Implementation is split into two PRs (§10):
  - **S3.2b-1:** authentication response budgets and database execution deadlines;
  - **S3.2b-2:** the profile API, validation, outcome classification and acceptance tests.

**Baseline:** `main` at `59d4903`. S2 and S2 hardening are merged. S3.1 and S3.2a database foundations are merged, not applied to any hosted project.

**Scope.**
- In: server-side `GET`, `PUT` and `DELETE /api/profile` over the existing S3.2a RPCs; the authentication and database deadlines they need; tests.
- Out:
  - client persistence (the remote `StateStore`, unsaved-change handling and conflict UI are S3.3);
  - the legacy browser-notes import;
  - hosted migrations;
  - Vercel or Supabase settings;
  - `release/alpha`;
  - live providers.
- Issues #77 and #84 stay open.

**Sources:** [AUTH_PERSISTENCE_PLAN.md](../AUTH_PERSISTENCE_PLAN.md) ("S3.2a as built", "S3.2b API acceptance requirements" 1–7, "S2 hardening"), the three migrations in `supabase/migrations`, `src/lib/supabase/*`, `src/proxy.ts`, `src/lib/state/*`, `src/app/api/intake/route.ts`.

**Vocabulary used throughout:**
- **Operation outcome:** whether *this request* committed. The values are `committed`, `not_committed` and `unknown`.
- **Saved state:** what the profile holds now, as read by `GET`.

A matching saved state does **not** prove that a particular operation committed (§5).

---

## 0. Facts this design rests on (measured, not assumed)

Probed on the local stack (Supabase CLI 3.5.0: PostgREST v16.6, Auth v2.199.0, Postgres 17.12) on December 16, 2026, using temporary objects that were removed afterwards:

| Fact | Evidence |
|---|---|
| An RPC called through the Data API with the secret key runs as `service_role`, under the **login role's** `statement_timeout = 8s` (`authenticator`); `service_role` has no setting of its own. | A 9 s `pg_sleep` RPC was cancelled after 8.0 s with `57014`. |
| PostgREST applies the **impersonated role's** settings per request. `alter role service_role set statement_timeout = …` bounds every RPC call made with the secret key. | Set to 700 ms: a 1.5 s call was cancelled at 0.70 s (`57014`, HTTP 500); a 0.1 s call answered 200 and reported `statement_timeout = 700ms`. |
| A function-level `set statement_timeout` does **not** bound the running call. | Recorded in S3.2a ("Duration of a call"). |
| The RPCs set `lock_timeout = 2s` themselves. | Migration `20261211000000`. |
| Auth retries a same-session refresh for up to 5 s while the session row is locked, then answers 409 `conflict`. | Recorded in S3.2a limitations. |
| auth-js retries network and 5xx failures for up to 30 s, and sets no per-attempt timeout. The S2 `withRefreshRetry` retries only `refresh_conflict` (409), once, after 300 ms. | S2 hardening; `auth-outcome.ts`. |
| Refresh-token rotation is on, with `refresh_token_reuse_interval = 10` s (local configuration). How Auth treats a reused refresh token also depends on rules other than elapsed time, so this design never infers a session's state from time alone (§3.1). | `supabase/config.jsonc`. |
| Locally, access tokens are ES256 (JWKS). `getClaims()` verifies them locally; with a legacy HS256 secret it calls `GET /auth/v1/user` instead. | `/.well-known/jwks.json` lists `ES256/EC`. The hosted algorithm is unverified (H1). |
| PostgREST's pool settings are the defaults: 10 connections, and a request waits up to 10 s for a connection. | No `PGRST_DB_POOL*` variables locally. Hosted values are unverified (H2). |
| `jsonb` normalizes documents: key order, whitespace and duplicate keys are not preserved. Its text form is larger than compact JSON. | 33 → 41 bytes on a small sample. The table constraint is `octet_length(state::text) < 262144`. |
| The Vercel project runs Node `26.x`, which provides `AbortSignal.any` and `AbortSignal.timeout`. Main builds behind Vercel SSO. | `get_project`. |
| The app does not use the secret key anywhere yet. | `grep SUPABASE_SECRET_KEY src` finds nothing. |

**No existing architectural issue prevents implementation.**
- Two prerequisites fit the current architecture and form S3.2b-1:
  - Auth request budgets;
  - a role-level database deadline, one migration line.
- Hosted values must be verified before any hosted exposure (§6, H1–H5).

---

## 1. Architecture and request lifecycle

No new service, queue, cache, database connection or dependency is added. The server reaches the database only through the three S3.2a RPCs, over the Supabase Data API, with the secret key, from a Node route handler.

```
browser ──HTTPS──▶ proxy.ts (S2 typed outcome + S3.2b-1 budget; 401/503 never reach the route)
                      │ signed_in
                      ▼
              app/api/profile/route.ts  (runtime nodejs, maxDuration 30)
   1. method + same-origin + content-type + declared-length guards  (no I/O)
   2. currentAuth() under the auth budget                            (typed outcome)
   3. bounded body read, parse, validate document                    (pure; before any DB work)
   4. exactly one RPC via profile-rpc.server.ts                      (one transaction, deadline-bound)
   5. classify → status, code, outcome; no-store response            (cookies cleared only on session_inactive)
```

1. **Proxy.** It refreshes the session if needed, under the auth budget (§3.1).
   - `signed_out` gives 401.
   - `unavailable` gives 503 `auth_unavailable`, with cookies untouched. **The route handler never runs.**
   - For `PUT` and `DELETE`, proxy answers carry `outcome: "not_committed"`: the request never reached the handler.
2. **Guards** for `PUT` and `DELETE`:
   - `isSameOriginRequest`: the `Origin` must exactly equal the trusted origin, otherwise 403;
   - `Content-Type: application/json`, otherwise 415;
   - a declared `Content-Length` over the method's body cap (576 KiB for `PUT`, 1 KiB for `DELETE`) gives 413; a streamed body over the cap is refused the same way;
   - a missing or invalid `SUPABASE_SECRET_KEY` gives 503 `profile_unconfigured` before any network or database call (`not_committed` for writes).

   `GET` has no body and no side effect other than first-read initialization. Its response is never cacheable.
3. **Identity.**
   - `currentAuth()` runs under the handler's own auth phase. Only `signed_in` continues.
   - `p_user_id = claims.sub` and `p_session_id = claims.session_id`, **only** from the verified token. A token without a UUID `session_id` gives 401 `sign_in_required`.
   - Nothing in the body or URL is ever used as identity.
4. **Body and validation** (§4) happen before the RPC, with no network or database call during validation.
5. **One RPC call:** `get_financial_profile`, `save_financial_profile` or `reset_financial_profile`. Each is one Data API request, therefore one transaction, which PostgREST commits before answering. It is bound by the database deadline and the client request timeout (§3.2).
6. **Classification** (§2.5).
   - Only `session_inactive` clears session cookies (`clearSessionCookies()`, S2).
   - Every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

**Logging.** Logs record only the method, status, `code`, `outcome` and a random request id: never the document, tokens, user id or email. Nothing runs while a transaction is open. The server never retries a write.

---

## 2. API contracts

### 2.1 Common rules

- **Bodies** are JSON, `application/json; charset=utf-8`.
- **Every error body** has exactly the fields `{ "error": string, "code": string, "outcome"?: Outcome, "basedOn"?: BasedOn, "recheckAfterMs"?: number }`, the shape the S2 proxy already uses (`{ error, code }`).
  - `error` is fixed, app-authored text from the table in §2.6. Nothing the person sent or a provider returned is ever echoed.
  - `Outcome = "committed" | "not_committed" | "unknown"`. **It is present on every `PUT` and `DELETE` response, success or error, including proxy answers, and never on `GET`.**
  - `BasedOn = { "generation": uuid, "revision": int }` (for a reset, `revision` is omitted). It is present only with `outcome: "unknown"`.
- **Headers on every response:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. `Retry-After: 2` is sent only where §2.6 says so.
- **Route options:** `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `maxDuration = 30`.
- **Other methods:**
  - `POST`, `PATCH` and other unsupported methods get 405 `method_not_allowed` with `Allow: GET, PUT, DELETE`.
  - `HEAD` is handled by Next.js from `GET` and returns no body.
  - CORS is not enabled.
- **Unexpected exceptions** inside the handler:
  - for `GET`, 503 `profile_unavailable`;
  - for `PUT` and `DELETE`, thrown **before** the RPC request was sent, 503 `request_failed` with `not_committed`;
  - thrown **after** it was sent, 503 `outcome_unknown`. The handler records whether the RPC was sent.
- `revision` is a JSON number. The server refuses any database value that is not a safe integer, as `profile_unavailable` on `GET` or `outcome_unknown` on writes.

### 2.2 `GET /api/profile`

Reads the signed-in person's profile, creating the empty profile on first read (`get_financial_profile`).

**200:** `{ "generation": uuid, "revision": int ≥ 1, "state": AppState }`. `state` is the stored document after `parseProfileDocument` (§4).

### 2.3 `PUT /api/profile`

Saves a complete document against the generation and revision it was based on (`save_financial_profile`, compare-and-set).

**Request** (strict object; any extra key gives 400):

```json
{ "generation": "<uuid>", "revision": <safe int ≥ 1>, "state": <AppState> }
```

**200:** `{ "outcome": "committed", "generation": uuid, "revision": int }`. `revision` is the new revision, which is always the request's `revision + 1`. The generation is unchanged.

### 2.4 `DELETE /api/profile`

Resets the profile to the empty document and rotates the generation (`reset_financial_profile`). This is the S3.1 "start fresh" operation. It is never a hard delete; account deletion is a separate later feature.

**Request:** `{ "generation": "<uuid>" }` (strict). This is the generation the person chose to reset. A reset against any other generation is a conflict and never resets newer data.

**Recent authentication (D7):** `recentlyAuthenticated(claims, now)` with `RECENT_AUTH_SECONDS` (10 minutes), the same rule as password change. Otherwise 403 `reauthenticate`, before any RPC.

**200:** `{ "outcome": "committed", "generation": uuid (new), "revision": int }`. The saved state is `emptyAppState()`.

### 2.5 Write outcome classification (conservative)

Only **positive evidence** gives `committed` or `not_committed`. Everything else is `unknown`.

| Operation outcome | Exactly when |
|---|---|
| `committed` | HTTP 2xx from the Data API with exactly one well-formed row whose `status = 'ok'` and whose fields pass the response schema, and that is consistent with the request: a save's revision is the base revision + 1, and a reset's generation differs from the requested generation |
| `not_committed`: **conflict** | well-formed row, `status = 'conflict'` (generation or revision not current, or no profile) |
| `not_committed`: **session inactive** | well-formed row, `status = 'session_inactive'` |
| `not_committed`: **never sent** | any guard, auth, validation, recent-auth or configuration failure, or an exception, before the RPC request was handed to `fetch` |
| `not_committed`: **confirmed rollback** | **all** of the following hold: (a) the Data API answered; (b) with `Content-Type: application/json` and the HTTP status PostgREST uses for that code; (c) a body with exactly PostgREST's error fields (`code`, `message`, `details`, `hint`); (d) `code` is in the **evidence-backed allow-list** below |
| `unknown` | everything else. This includes: the client timeout or another abort; network error or reset; any redirect (3xx), which is never followed; any non-JSON or gateway answer (502, 503, 504 HTML or text); every `PGRST…` code (including `PGRST003`, conservatively); SQLSTATE classes `08`, `53`, `57P0x`, `58`, `XX`; any other or unexpected SQLSTATE; 2xx with zero, several or malformed rows; an unknown `status` value |

**Evidence-backed allow-list.** A correctly shaped error is not, by itself, proof of rollback. A SQLSTATE is in the allow-list only when both of these hold:

1. **Mechanism.** The RPCs can raise it only inside their own statement, before any `COMMIT` is issued. PostgREST does not commit a transaction whose statement failed.
2. **Evidence.** Test T-O6 reproduces it against the real local stack, through the Data API, exactly as the route calls it. It then shows, from a separate connection, that the profile row (generation, revision and state) is unchanged.

The candidates are: `55P03` (lock timeout), `57014` (statement timeout), `23514` (check constraint), `22023` and `22P02` (invalid argument), and `42501` (raised by the RPCs' own guards).
- A candidate that T-O6 cannot reproduce is **removed** from the allow-list in S3.2b-2, and then classifies as `unknown`.
- `40001`, `40P01`, `P0001` and all other codes are **not** in the allow-list.

**Configuration dependence.** The evidence holds only for the configuration it was taken on. In particular, with synchronous replication a cancellation during the replication wait can follow a local commit.
- Until H3 records that the hosted database matches the evidence (no synchronous replication; PostgREST's single-transaction mode), the hosted classification is not established.
- Where it isn't established, every database error on a write is `unknown`. `rollbackEvidence` is a configuration switch that defaults to `off` and is turned on only for a configuration where H3 is recorded; locally, the tests run with it on.
- Classifying as `unknown` is preferred to falsely telling a customer that their financial information wasn't saved.

Notes:
- A read (`GET`) failure of any kind is 503 `profile_unavailable` with no data. Reads have no outcome.
- The server never retries a write, and never turns `unknown` into another outcome, with or without a later read.
- **Redirects** (PR #88 review): every RPC request is sent with `redirect: 'error'`, so a 3xx answer is never followed. That keeps one request per operation and keeps the secret key from being sent to the redirect's destination. A redirect is a transport failure: `unknown` for a write (it was already sent) and `profile_unavailable` for a read.
- **Cookies:** only `session_inactive` clears them. Authorization rejection (401) stays distinct from unavailability (503).

### 2.6 Complete response table

"Cookies cleared" means session cookies are removed, and happens only where stated. "Origin" says whether the proxy (P) or the handler (H) answers.

| Status | `code` | `outcome` (writes) | Retry-After | Cookies cleared | Methods | Origin | `error` text |
|---|---|---|---|---|---|---|---|
| 200 | none | `committed` (writes) | – | no | all | H | none (success body) |
| 400 | `invalid_request` | `not_committed` | – | no | PUT, DELETE | H | "The request could not be read. Nothing was saved." |
| 401 | `sign_in_required` | `not_committed` | – | when the proxy found the session ended | all | P, H | "Sign in required." (proxy text, unchanged) |
| 401 | `session_inactive` | `not_committed` | – | **yes** | all | H | "This session has ended. Sign in again; nothing was saved." |
| 403 | `origin_refused` | `not_committed` | – | no | PUT, DELETE | H | "Same-origin requests required." |
| 403 | `reauthenticate` | `not_committed` | – | no | DELETE | H | "Confirm your password to start fresh. Nothing was changed." |
| 405 | `method_not_allowed` | – | – | no | others | H | "Method not allowed." |
| 409 | `conflict` | `not_committed` | – | no | PUT, DELETE | H | "Your profile changed since this version was loaded. Nothing was saved." |
| 413 | `too_large` | `not_committed` | – | no | PUT, DELETE | H | "This request is too large. Nothing was saved." |
| 415 | `json_required` | `not_committed` | – | no | PUT, DELETE | H | "JSON required." |
| 422 | `unsupported_schema` | `not_committed` | – | no | PUT | H | "This profile version can't be saved." |
| 422 | `invalid_document` | `not_committed` | – | no | PUT | H | "This profile isn't valid, so it wasn't saved." |
| 422 | `provider_facts` | `not_committed` | – | no | PUT | H | "Imported or verified account data can't be saved here." |
| 422 | `sensitive_content` | `not_committed` | – | no | PUT | H | "Something here looks like an account number or credential, so it wasn't saved." |
| 422 | `engine_rejected` | `not_committed` | – | no | PUT | H | "This profile couldn't be checked, so it wasn't saved." |
| 503 | `auth_unavailable` | `not_committed` | 2 | no | all | P, H | `SIGN_IN_UNCHECKED` (proxy) or the S2 `auth_unavailable` message |
| 503 | `profile_unavailable` | – | 2 | no | GET | H | "Your profile can't be loaded right now. Try again in a moment." |
| 503 | `profile_unreadable` | – | – | no | GET | H | "Your saved profile can't be opened by this version of the app." |
| 503 | `write_rolled_back` | `not_committed` | 2 | no | PUT, DELETE | H | "The save didn't go through, and nothing was changed. Try again in a moment." |
| 503 | `request_failed` | `not_committed` | 2 | no | PUT, DELETE | H | "Something went wrong before saving. Nothing was changed." |
| 503 | `profile_unconfigured` | `not_committed` (writes) | – | no | all | H | "Saving profiles isn't available on this server. Nothing was changed." |
| 503 | `outcome_unknown` | `unknown` | – | no | PUT, DELETE | H | "We can't tell whether this was saved. Your changes are still on this page." |

**`outcome_unknown` bodies** also carry:
- `basedOn`: the request's generation, and revision for a save;
- `recheckAfterMs: 15000`: the **earliest** time at which a re-read is meaningful (§3.2). It is not proof of anything (D1).

**Missing or invalid database configuration** (`SUPABASE_SECRET_KEY` absent, or not matching `^sb_secret_`) gives exactly `503 { "error": "Saving profiles isn't available on this server. Nothing was changed.", "code": "profile_unconfigured", "outcome": "not_committed" }` for `PUT` and `DELETE`, and the same without `outcome` for `GET`, with no `Retry-After`. It is checked after the request guards and before authentication, body reading or any database call. It fails closed and never logs the key.

---

## 3. Authentication and database integration

### 3.1 Authentication budget (requirement 7, D1 approved), S3.2b-1

| Constant | Value | Why |
|---|---|---|
| `AUTH_TOKEN_ATTEMPT_MS` (per `POST /auth/v1/token` attempt) | **6,000 ms** | Exceeds Auth's own 5 s same-session retry window, so Auth normally answers (409 or a rotated session) before the app aborts. |
| `AUTH_REQUEST_ATTEMPT_MS` (per attempt: `GET /user`, JWKS, `/logout`, `/verify`) | **3,000 ms** | These calls don't wait on session locks. |
| `AUTH_DEADLINE_MS` (per authentication phase: the proxy's, or the handler's `currentAuth()`) | **8,000 ms** | One full token attempt plus at most one more within the phase (below), and it cuts off auth-js's 30 s backoff. |

**Mechanism** (no new dependency):
- `budgetedFetch` is passed as `global.fetch` to every server Supabase client:
  - `createServerClient` in `proxy.ts`, `currentAuth()` and `stageSession`;
  - `createDetachedAuthClient`.
- Each attempt uses `AbortSignal.any([AbortSignal.timeout(perAttempt), phaseSignal])`.
- `withAuthDeadline(phase)` races the phase against `AUTH_DEADLINE_MS`. On expiry:
  - it aborts `phaseSignal`, so remaining library retries fail at once without network I/O;
  - it returns `{ kind: 'unavailable', reason: 'auth_deadline' }`;
  - it discards held cookie writes, as S2 already does until the outcome is known.
- **One retry budget for the SDK and the app together.** `budgetedFetch` counts `POST /auth/v1/token` requests per phase, and allows at most **two** per phase. This counts auth-js's own retries (an aborted attempt surfaces as `AuthRetryableFetchError`, which auth-js retries) and the S2 409 retry. A third attempt fails immediately without network I/O. The app adds no retry of its own for interrupted refreshes. Recovery after an aborted attempt is the single remaining SDK attempt, if the phase still has time.
- New `TransientReason` values: `auth_deadline` and `auth_attempt_timeout`.

**Interrupted authentication and refresh uncertainty.** A refresh attempt that is aborted, or whose answer is lost, is an **unknown refresh**: Auth may or may not have rotated the refresh token. The contract guarantees only the following.

1. **Unavailable unless invalidation is authoritative.** The outcome is `signed_out` only when Auth answers with an authoritative session-ending response: S2's `AuthSessionMissingError`, `AuthInvalidJwtError`, or an `AuthApiError` whose code is in `SESSION_ENDING_CODES`. Every other result is `unavailable` (`auth_attempt_timeout`, `auth_deadline`, `auth_unreachable`, `refresh_conflict` or `unexpected`), with:
   - 503;
   - cookies untouched;
   - `not_committed` on writes.

   Elapsed time, including time inside or outside the provider's reuse interval, is never used to decide whether a session ended.
2. **Bounded by the approved budget.** Every attempt, and the phase as a whole, stays within D1: 6 s per token attempt, 8 s per phase, and at most two token requests per phase across SDK and app.
3. **No uncontrolled retry sequences.** There is one shared retry budget (above). After the phase ends, no further Auth request is made for that request. The browser's next request starts a new phase with a new budget.
4. **Recovery is best-effort, not guaranteed.** A later attempt with the same refresh token may return the current session, may be refused authoritatively (then `signed_out`), or may fail again (then `unavailable`). The design does not promise which. Stored data is unaffected in every case, and S3.3 keeps unsaved edits in memory across any sign-in prompt.
5. **No profile operation without successful authorization.** The RPC starts only after the handler's auth phase returned `signed_in` with a verified `sub` and `session_id`. The RPC then re-checks the session in the database. An interrupted authentication therefore never starts a write, so it can never leave one in an unknown state.

**Acceptance tests verify the provider rather than assume it** (T-B4, T-B5). They record the real local Auth server's answers to:
- an interrupted, rotated refresh retried by the SDK within the phase;
- the same old token presented again on a later request.

They assert only the contract above:
- `signed_out` occurs only with an authoritative code;
- there are never more than two token requests per phase;
- the phase finishes within 8.5 s;
- no RPC starts.

The observed provider outcomes are written into the test output and the plan, not into this contract.

**Cost:** normally zero extra Auth calls per request, because ES256 verification is local after the proxy refresh. With HS256 on hosted, each phase costs one `GET /user` (H1).

### 3.2 Database deadline (requirement 1, D1 and D2 approved), S3.2b-1

| Setting | Value | Where | Why |
|---|---|---|---|
| `lock_timeout` per lock wait | **2 s** (existing) | each RPC | unchanged |
| `statement_timeout` for the whole call | **2.5 s** | migration: `alter role service_role set statement_timeout = '2500ms';` | Server-side and confirmed: `57014` rolls the transaction back. Below Auth's 5 s same-session window (requirement 4). Above `lock_timeout`, so a lock wait reports `55P03` first. |
| Client request timeout per RPC | **4,000 ms** | `profile-rpc.server.ts` | Longer than the server deadline plus a round trip, so a server-side cancellation normally arrives as a confirmed rollback before the client gives up. |
| `recheckAfterMs` | **15,000 ms** | returned with `outcome_unknown` | 10 s default pool wait + 2.5 s deadline + 2.5 s margin. It is the earliest time at which a re-read is **meaningful**. **It is never treated as proof that an unanswered write rolled back (D1)**: an unchanged profile after it still leaves the outcome `unknown` (§5). |

Why the role setting:
- Function-level settings don't bound the running call.
- PostgREST has no per-request timeout header.
- A dedicated role would add infrastructure and grants.

The setting applies only to Data API requests that PostgREST makes as `service_role`. **Risk R2:** any future `service_role` caller inherits 2.5 s, and the migration comment says so. Applying it to a hosted project is a hosted migration and needs separate founder approval (H3).

### 3.3 Response-time bound and hosting fit

| Phase | Worst case |
|---|---|
| Proxy auth phase | 8.0 s |
| Handler auth phase | 8.0 s (normally ≈ 0) |
| Body read (`readText`, called with 3 s) + validation (measured: about 5 ms for a 512 KiB document) | ≈ 3.1 s |
| One RPC (client timeout) | 4.0 s |
| Response | < 0.5 s |
| **Total** | **≈ 23.6 s** under `maxDuration = 30`, a margin of ≈ 6 s |

The Vercel documentation index available to this review did not return the per-plan limits table, so the plan ceiling is **unverified**. Thirty seconds is below every Hobby limit Vercel has published to my knowledge (60 s without Fluid compute, 300 s with it). Setting it explicitly removes dependence on the default. The deployed value is confirmed with `vercel inspect --json` (H4).

### 3.4 How the seven acceptance requirements are met

| # | Requirement | How |
|---|---|---|
| 1 | Bounded database duration | `service_role` 2.5 s, `lock_timeout` 2 s, 4 s client timeout. A read timeout gives 503 with no data. A confirmed rollback gives `write_rolled_back`. A client timeout gives `outcome_unknown`. |
| 2 | Short transactions | Exactly one RPC per request; all validation happens first. |
| 3 | No application-managed transactions | `profile-rpc.server.ts` is the only database client and calls `.rpc()` with three fixed names. Static test T-A9. |
| 4 | Same-session refresh contention | Calls hold the session row for ≤ 2.5 s, below Auth's 5 s window. A 409 that still happens is retried once by S2 and never signs anyone out. Real-database tests T-R1 and T-R2. |
| 5 | Fail-closed authorization | Only `ok` returns data. `session_inactive` gives 401 and clears cookies. `conflict` gives 409. Everything else gives 503 with no data and cookies kept. Identity comes only from verified claims. |
| 6 | Write outcome classification and reconciliation | §2.5 (conservative) and §5 (saved state versus attribution; `unknown` preserved). |
| 7 | Authentication response budget | §3.1, including interrupted refreshes; §3.3 fit. |

---

## 4. Financial document validation (D3, D4 and D5 approved), S3.2b-2

The server performs **no financial calculation and no AI call**. `derive()` is used only as a pass/fail load check, and its results are discarded.

**What is stored.** The server stores the **schema-parsed document** (`appStateSchema` output), never a normalized, redacted or recomputed variant. `jsonb` then normalizes key order and whitespace, so byte equality is meaningless. All comparisons use **semantic document equality**:

> `sameDocument(a, b)`: both pass `appStateSchema`, and their parsed values are deep-equal. Objects compare by key set and values regardless of key order; arrays compare in order; numbers by value; strings exactly. An absent optional key and a key Zod fills with its default compare equal, because both are compared after parsing.

`parseProfileDocument(raw: unknown)` is a new pure function in `src/lib/state/profile-document.ts`. It reuses existing code and checks, in order:

1. **Request size** (before parsing): the body is read with `readText(stream, cap, 3000)` (`src/lib/intake/http.ts`), with a cap of **576 KiB** for `PUT` and 1 KiB for `DELETE`. A declared `Content-Length` over the cap is refused before reading. Otherwise 413 `too_large`.
2. **Version:** `schemaVersion === 1`, otherwise 422 `unsupported_schema`.
3. **Schema:** `appStateSchema.safeParse` (strict), otherwise 422 `invalid_document`.
3a. **Document size (revised D3):** the UTF-8 length of `JSON.stringify(parsedState)`, the schema-parsed document that would be stored (with defaults applied), must be **≤ 512 KiB**, otherwise 413 `too_large`.
   - `jsonb`'s text form adds at most one space per `:` or `,`, so it stays under twice the compact size: under the table's **1 MiB** `state_size` constraint (migration `20261217000000_profile_document_size.sql`).
   - That constraint remains defense in depth; a violation is `23514`, a confirmed rollback.
4. **Provider facts (#73):** one shared predicate, extracted from `advisorStateSchema` and `parseStored` with no behavior change and mirroring the table's `no_provider_facts` check. Otherwise 422 `provider_facts`.
5. **Sensitive content:** `holdsSensitive(state)` (`persistence.ts`), otherwise 422 `sensitive_content`. The server refuses and never redacts. Refused content is never logged.
6. **Turns:** already bounded by the schema (≤ 12 turns, ≤ 1,800 characters each). The client minimizes them before sending.
7. **Engine load check (D4):** `derive(state)` must return without throwing, otherwise 422 `engine_rejected`. `derive` uses no clock and no randomness.

**Reading.** `GET` runs steps 2–5 and 7, without 3a, on the stored document. A failure gives 503 `profile_unreadable` with no data (D5, fail-closed). The stored row is left untouched for a later version or for support.

**Representative document testing (D3 condition), test T-V9.** S3.2b-2 adds fixtures built only from fictional data:
- (a) the existing demo journeys' final documents;
- (b) a "heavy realistic" document: 150 facts, 20 goals, 10 scenarios, 40 actions, 150 progress entries, 12 full turns, 1,000 events;
- (c) a document at every schema maximum.

The test records each one's compact and `jsonb` sizes. Pass criteria:
- (a) and (b) are accepted with at least 2× headroom, both under 512 KiB compact and under 1 MiB `jsonb`;
- (c), if over 512 KiB, is refused with 413 and never reaches the database;
- no accepted document violates the 1 MiB constraint.

If (b) does not fit with that headroom, implementation stops and the cap is brought back to the founder. It is not silently raised.

**Measured** (T-V9, local stack, bytes):

| Document | Compact | `jsonb` | Result |
|---|---|---|---|
| Demo journeys | 4,886–7,166 | 5,294–7,754 | accepted |
| (b) Heavy realistic | 232,133 | 248,182 | accepted: 2.26× compact headroom, 4.2× `jsonb` headroom |
| (c) Schema maximum | 492,796 | 529,038 | accepted (under the limit; no headroom required) |
| Exactly 512 KiB parsed | 524,288 | 540,335 | accepted; one byte more gives 413 |

Real round trips through the route and database (save, then read back as the same document) take ≤ 74 ms for each of the last three documents, well inside the 2.5 s database deadline and the 4 s client timeout. The first measurement, against the original 120 KiB cap, refused (b); that led to the revised D3.

---

## 5. Reconciliation: saved state versus operation attribution

The server supplies facts. The behavior belongs to the S3.3 client and is specified here so the API contract supports it.

**Two different questions:**
- **Saved-state confirmation:** "Does the saved profile now hold the content I intended?" A `GET` can establish this with `sameDocument(saved.state, intended)` in the expected generation.
- **Operation attribution:** "Did *my* request commit?" Only a `committed` or `not_committed` response establishes this. A later read can't, because:
  - another tab or session may have saved the same content;
  - a write may have committed and then been overwritten or reset.

**After `outcome_unknown`, the operation outcome stays `unknown` permanently** unless a later response for the same operation arrives, which never happens because the server doesn't retry. The client may at most report the **saved state**:

| What a re-read (`GET`) shows | What the client may say | What it may do |
|---|---|---|
| Same generation, and `sameDocument(saved.state, intended)` | "Your changes are in your saved profile." This is a saved-state statement, **not** "your save succeeded"; attribution stays unknown. | Treat the in-memory edits as saved, because nothing is lost; continue from `saved.revision`. |
| Same generation, `saved.revision == basedOn.revision`, content differs from intended | "We can't tell yet whether your last change was saved." **Not** "it wasn't saved", even after `recheckAfterMs` (D1). | Keep the edits in memory. Offer **Save again**: the customer's explicit choice, re-sent at the same base. Compare-and-set guarantees at most one of the two requests commits, so this cannot duplicate or overwrite. Its own response is a new, separately classified operation. |
| Same generation, `saved.revision > basedOn.revision`, content differs | "Your profile was changed elsewhere." Whether this request committed first is unknown. | Show the conflict; the customer chooses to keep the saved version or reapply their edits on top of it (a new save at `saved.revision`). |
| Different generation | "Your profile was reset." Whether this request committed before the reset is unknown. | Show the current, reset profile. Edits stay in memory, and are reapplied **only** by explicit customer action (no automatic restoration of reset data). |
| Re-read fails | "We can't check right now." | Keep everything; retry the read later. Never retry the write automatically. |

**Resets after `outcome_unknown`:**
- **Never repeated automatically.** A reset request always names the generation the customer chose, so a repeat could only ever reset that generation.
- A **new generation holding the empty document** means *a* reset happened (a saved-state statement). Attribution stays unknown.
- **Otherwise** the reset outcome stays unknown, and the customer is asked whether to start fresh again.

**General rules:**
- Unsaved changes stay in memory and are never written to browser storage while signed in.
- Aborting a fetch is never presented as cancelling a write.
- A save based on a generation from before a reset is always a conflict, so reset data can't be restored by a stale or delayed request.

---

## 6. Components to reuse, and hosted checks

**Reuse unchanged:**

| Component | Used for |
|---|---|
| `currentAuth()`, `classifyAuthError`, `withRefreshRetry` (S2; retry set extended in S3.2b-1) | identity and typed outcomes |
| `recentlyAuthenticated`, `RECENT_AUTH_SECONDS` | the reset gate |
| `isSameOriginRequest`, `trustedOrigin` | the Origin check |
| `clearSessionCookies` | on `session_inactive` |
| `readText` | bounded body reads |
| `appStateSchema`, `holdsSensitive`, `emptyAppState` | document validation |
| `derive` | the engine load check |
| the provider-fact predicate | extracted once and shared |
| the three RPCs and their pgTAP, concurrency and integration suites | database access and its tests |
| the Playwright fixtures and fault proxy | browser tests |

**Hosted checks** (to record in [HOSTED_AUTH_CHECKLIST.md](../HOSTED_AUTH_CHECKLIST.md) before any hosted exposure; none is done now):
- **H1:** the JWT signing algorithm (ES256 or HS256).
- **H2:** the PostgREST pool acquisition timeout. If it isn't 10 s, update `recheckAfterMs`.
- **H3:**
  - `alter role service_role set statement_timeout` is permitted and takes effect through the hosted Data API;
  - no other hosted service relies on `service_role` without a deadline;
  - the hosted database does not use synchronous replication (§2.5).
- **H4:** the deployed `maxDuration` (`vercel inspect --json`).
- **H5:** `SUPABASE_SECRET_KEY` as a **server-only** Vercel variable. This is an infrastructure change, entered by the founder with approval.

---

## 7. Files to create or modify

| PR | File | Change |
|---|---|---|
| 1 | `supabase/migrations/2026121X000000_profile_api_deadline.sql` | **new**: `alter role service_role set statement_timeout = '2500ms';` with a comment on R2 |
| 1 | `supabase/tests/database/*.sql` | pgTAP: the setting is present and equals 2.5 s |
| 1 | `supabase/tests/auth-integration.mjs` | a Data API RPC exceeding 2.5 s is cancelled with `57014` |
| 1 | `src/lib/supabase/auth-budget.ts` + test | **new**: constants, `budgetedFetch`, `withAuthDeadline` |
| 1 | `src/lib/supabase/auth-outcome.ts` + test | `auth_deadline` and `auth_attempt_timeout` reasons (`isRetryableOutcome` unchanged; the shared per-phase token-request cap lives in `budgetedFetch`) |
| 1 | `src/proxy.ts`, `src/lib/supabase/server.ts` + tests | pass `global.fetch`; wrap phases in the deadline (S2 behavior otherwise unchanged) |
| 1 | `tests/support/auth-fault-proxy.mjs`, `tests/auth.spec.ts` | "hold" fault (refresh never answers) and a "delay then answer" fault; T-B1–T-B5 |
| 2 | `src/proxy.ts` + test | API 401 gains `code: 'sign_in_required'`; `PUT` and `DELETE` proxy answers gain `outcome: 'not_committed'` |
| 2 | `src/lib/supabase/config.ts` + test | `profileApiConfig()`: `SUPABASE_SECRET_KEY` must match `^sb_secret_`, server-only; missing or invalid gives `profile_unconfigured`; `rollbackEvidence` switch (default `off`) |
| 2 | `src/lib/supabase/profile-rpc.server.ts` + test | **new**: the only database client; three typed functions, 4 s timeout, the §2.5 classifier; `import 'server-only'` |
| 2 | `src/lib/state/profile-document.ts` + test | **new**: `parseProfileDocument`, `sameDocument`, the shared provider-fact predicate |
| 2 | `src/lib/advisor/state-wire.ts`, `src/lib/state/persistence.ts` | use the shared predicate (no behavior change) |
| 2 | `src/app/api/profile/route.ts` + `messages.ts` | **new**: `GET`, `PUT`, `DELETE` per §2; fixed texts from §2.6 |
| 2 | `src/test/profile-access-boundary.test.ts` | **new**: T-A9 |
| 2 | `src/lib/state/fixtures/representative-*.ts` | **new**: fictional D3 fixtures (T-V9) |
| 2 | `tests/profile-api.spec.ts`, `tests/fixtures/profile.ts` | **new**: Playwright API tests (two fictional users) and `docker exec psql` lock helpers |
| 2 | `playwright.config.ts` | pass the **local** secret key to the local web server only |
| 1, 2 | `docs/AUTH_PERSISTENCE_PLAN.md`, `HOSTED_AUTH_CHECKLIST.md`, `README.md` | status, H1–H5, how to run |

No client or UI file changes in either PR.

---

## 8. Acceptance-test matrix

**Layers:** "U" = Vitest (pure, network-guarded); "I" = Playwright against the local stack and the real route; "D" = database suites (pgTAP, `concurrency.sh`, `auth-integration.mjs`). All tests use fictional users only. **PR** = the PR that adds the test.

| ID | PR | Area | Scenario | Expected | Layer |
|---|---|---|---|---|---|
| T-B1 | 1 | Auth budget | Fault proxy holds `/token` forever | 503 `auth_unavailable` within ≤ 8.5 s; cookies unchanged; no RPC; page routes unaffected | I |
| T-B2 | 1 | Auth budget | Same-session 409, then success | signed in within the budget | I, U |
| T-B3 | 1 | Auth budget | After the deadline, no further fetch from auth-js retries | asserted with a stubbed fetch and fake timers | U |
| T-B4 | 1 | Interrupted refresh | Fault proxy forwards the first token request to the real Auth server, then withholds its answer past 6 s; the SDK's single remaining attempt proceeds | either `signed_in` or 503 `auth_unavailable` (the observed one is recorded); never `signed_out` without an authoritative code; ≤ 2 token requests in the phase (counted at the fault proxy); ≤ 8.5 s; no RPC | I |
| T-B5 | 1 | Interrupted refresh | After T-B4's interruption, the browser's next request presents the old refresh token (immediately, and again after 12 s) | the outcome follows Auth's actual answer (recorded): `signed_out` only with an authoritative code, else `signed_in` or `unavailable`; budget limits hold; profile untouched | I |
| T-B6 | 1 | Retry budget | Stubbed fetch: every token attempt times out, or answers 409, or 5xx | exactly ≤ 2 token requests per phase, combining SDK and app retries; none after the phase | U |
| T-D1 | 1 | DB deadline | Role setting present (2.5 s) | pgTAP | D |
| T-D1b | 1 | DB deadline | A 3 s Data API call as `service_role` | `57014` at ≈ 2.5 s | D |
| T-X1 | 1, 2 | S2 regression | Full existing suite: Vitest, Playwright (auth, isolation, journeys), pgTAP, `concurrency.sh`, `auth-integration.mjs` | all pass unchanged | all |
| T-A1 | 2 | AuthN | No cookie: `GET`, `PUT`, `DELETE` | 401 `sign_in_required`; writes `not_committed`; no RPC | I |
| T-A2 | 2 | AuthN | Revoked refresh token and expired access token | 401, cookies cleared, no RPC | I |
| T-A3 | 2 | AuthN | Unrecognized Auth 4xx on refresh | 503 `auth_unavailable`, cookies unchanged, no RPC | I |
| T-A4 | 2 | AuthZ | `PUT` or `DELETE` with a missing or foreign `Origin` | 403 `origin_refused` | I, U |
| T-A5 | 2 | AuthZ | Body carries `user_id` or `session_id` | 400 (strict envelope); identity unaffected | I |
| T-A6 | 2 | AuthZ | Reset with sign-in older than 10 min (stubbed claims and clock) | 403 `reauthenticate`, no RPC | U |
| T-A7 | 2 | Isolation | Users A and B each `GET` and `PUT`; A's generation used with B's session | each sees only their own; cross-generation gives 409 | I |
| T-A8 | 2 | Isolation | Direct table access with publishable, user or secret key | denied (existing) | D |
| T-A9 | 2 | Boundary | Secret key, `.from(`, `pg` or `postgres` drivers, `begin` or `commit` outside `profile-rpc.server.ts`; RPC names limited to the three | fails on violation | U |
| T-P1 | 2 | Retrieval | First `GET` for a new user | 200, `emptyAppState()`, revision 1 | I |
| T-P2 | 2 | Save | `PUT` at the current base | 200 `committed`, revision + 1; `GET` gives `sameDocument` | I |
| T-P3 | 2 | Reset | `DELETE` at the current generation | 200; new generation; empty; revision increases | I |
| T-C1 | 2 | Conflict | Two `PUT`s at the same base | one `committed`, one 409; saved state is the winner's | I |
| T-C2 | 2 | Conflict | `PUT` based on a pre-reset generation | 409; no resurrection | I |
| T-C3 | 2 | Conflict | `DELETE` with a stale generation | 409; nothing reset | I |
| T-C4 | 2 | Conflict | Re-send an identical committed `PUT` | 409; still one commit | I |
| T-S1 | 2 | Revocation | Session revoked between requests | 401 `session_inactive`, cookies cleared | I |
| T-S2 | 2 | Revocation | Revocation racing a held save | ordering guarantee holds (existing) | D |
| T-R1 | 2 | Refresh contention (real) | `psql` holds the profile row, so `PUT` waits holding the session row; the same session refreshes meanwhile | refresh succeeds in < 5 s; `PUT` 503 `write_rolled_back` (`55P03`); still signed in; profile unchanged | I |
| T-R2 | 2 | Refresh contention (deadline) | As T-R1, with the row held 3 s | no 409 from Auth; `PUT` `write_rolled_back` | I |
| T-D2 | 2 | DB deadline | `GET` while the user row is held `FOR UPDATE` for 3 s | 503 `profile_unavailable` in ≤ 4 s, no data | I |
| T-D3 | 2 | DB deadline | `PUT` confirmed rollback | `write_rolled_back`; profile unchanged after release | I |
| T-O1 | 2 | Classification | Unit table over every §2.5 row: well-formed `ok`, `conflict`, `session_inactive`; each allow-listed SQLSTATE with `rollbackEvidence` on and off; a well-formed error with a mismatched HTTP status; `40001`; `40P01`; `P0001`; `PGRST003`; `08006`; `57P01`; `XX000`; HTML 502; text 504; empty body; two rows; unknown status; abort | exactly the §2.5 outcome for each; with evidence off, every database error on a write is `unknown` | U |
| T-O6 | 2 | Rollback evidence | For each allow-list candidate: trigger it through the real local Data API exactly as the route calls it (held locks for `55P03`; the 2.5 s deadline for `57014`; constraint, argument and guard violations for the rest), then read the row from a separate connection | the row's generation, revision and state are unchanged. A candidate that can't be reproduced is removed from the allow-list | I, D |
| T-O2 | 2 | Unknown outcome | Client timeout (stub never answers; and a local variant with the deadline raised in the test database) | `outcome_unknown` with `basedOn` and `recheckAfterMs` | U, I |
| T-O3 | 2 | Unknown outcome | Response lost after commit (stub commits, then aborts) | `outcome_unknown`; a later `GET` shows `sameDocument` at revision + 1. The test asserts that the API exposes no attribution | U, I |
| T-O4 | 2 | Unknown outcome | Exception after the RPC was sent; and before it was sent | `outcome_unknown`; and `request_failed` with `not_committed` | U |
| T-O5 | 2 | Unknown outcome | Unknown reset | never repeated by the server; the response carries `basedOn.generation` | U |
| T-V1 | 2 | Validation | Malformed JSON; extra key; non-UUID generation; revision 0, 1.5 or unsafe | 400 | U, I |
| T-V2 | 2 | Validation | `schemaVersion: 2` | 422 `unsupported_schema` | U |
| T-V3 | 2 | Validation | Unknown key in `state` | 422 `invalid_document` | U |
| T-V4 | 2 | Validation | Provider-imported fact; provider-verified progress | 422 `provider_facts` (DB check as backstop) | U, D |
| T-V5 | 2 | Validation | SSN-, card- or key-shaped string anywhere | 422 `sensitive_content`; never stored or logged | U |
| T-V6 | 2 | Validation | `PUT`: declared or streamed body > 576 KiB, and parsed state > 512 KiB (one byte over; exactly 512 KiB is accepted). `DELETE`: declared or streamed body > 1 KiB | 413 `too_large` with `not_committed`, before the RPC | U, I |
| T-V7 | 2 | Validation | Document `derive()` throws on | 422 `engine_rejected` | U |
| T-V8 | 2 | Validation | Wrong content type | 415 | U |
| T-V9 | 2 | Validation (D3) | Representative fixtures (§4) | sizes recorded; pass criteria met | U, D |
| T-V10 | 2 | Unreadable stored document | Row written by `psql` with a future-invalid document | `GET` 503 `profile_unreadable`, no data, row untouched | I |
| T-E1 | 2 | Semantic equality | Same document with different key order, and with optional defaults omitted versus present, round-tripped through `jsonb` | `sameDocument` is true; a one-cent change is false | U, I |
| T-H1 | 2 | Contract | Every §2.6 row | status, `code`, `outcome`, `Retry-After`, cookies and headers exactly as the table | U, I |
| T-H2 | 2 | Configuration | `SUPABASE_SECRET_KEY` missing, and set to a non-`sb_secret_` value: `GET`, `PUT`, `DELETE` | 503 `profile_unconfigured`; writes `not_committed`; no Auth or database call; key never logged | U |
| T-L1 | 2 | Logging | Logs for T-P2, T-V5, T-O2 | no document content, email, user id or token | I |

---

## 9. Decisions (founder, December 16, 2026)

| # | Decision | Recorded condition |
|---|---|---|
| D1 | **Approved:** numeric budgets (Auth 6 s per token attempt, 3 s for other calls, 8 s per phase; database 2.5 s server-side, 4 s client; `maxDuration` 30 s; re-check interval 15 s) | The 15 s interval is **not** proof that an unanswered write rolled back. It is only the earliest meaningful re-check (§3.2, §5). |
| D2 | **Approved:** role-level `statement_timeout` on `service_role` | Hosted application needs its own approval (H3). |
| D3 | **Revised December 17, 2026:** 512 KiB per schema-parsed document, 576 KiB per request body, 1 MiB of `jsonb` per stored document; the 1,000-entry audit history limit is kept. (Originally approved December 16 at 120 KiB, subject to T-V9, which the heavy realistic profile failed at 232,133 bytes.) | Audit history is not truncated to fit a limit. The database constraint is raised by a narrowly scoped migration, applied locally only; hosted needs separate approval. |
| D4 | **Approved:** deterministic engine load validation | `derive()` pass or fail only; no stored computations. |
| D5 | **Approved:** fail-closed handling of unreadable stored profiles | 503 `profile_unreadable`, no data, row untouched. |
| D6 | **Deferred:** distributed rate limiting | Required before any external user access. |
| D7 | **Approved:** 10-minute recent authentication for resets | `RECENT_AUTH_SECONDS`. |

**Risks and limitations:**
- **R1. Hosted values are unverified** (H1–H5). Nothing hosted is enabled until they are recorded.
- **R2.** The `service_role` deadline applies to every Data API caller using that role.
- **R3.** Under pool exhaustion, unknown outcomes take at least 15 s to re-check meaningfully, and may stay unknown.
- **R4.** Abandoned auth-js retries make no network calls after the deadline, but may hold timers in a warm instance for up to 30 s. This is harmless.
- **R5.** HS256 on hosted adds one Auth round trip per phase. It fits within the budget.
- **R6 (D6).** There is no server-side write rate limit until before external users.
- **R7.** The size bound relies on `jsonb` text expansion being under 2×, backed by the 1 MiB constraint and T-V9 (measured expansion: about 1.03–1.08×).
- **R8.** After an interrupted refresh, session recovery is best-effort. Auth may refuse the old token, which ends the session; the person signs in again and loses no stored data.
- **R9.** Until H3 is recorded for a configuration, every database error on a write there is `unknown` (§2.5). The customer is asked to re-check more often than strictly necessary; this is accepted.

**Not decided here and not needed for S3.2b:**
- the client conflict UI and the legacy browser-notes import (S3.3);
- account deletion;
- session time-box and inactivity limits.

---

## 10. Implementation sequence: two PRs

Each PR is reviewed independently (ChatGPT, Codex) and merged only with founder authorization. Neither changes hosted infrastructure or `release/alpha`.

**S3.2b-1: Authentication response budgets and database execution deadlines**
1. `auth-budget.ts` (including the shared per-phase token-request cap), the new reasons, and wiring in the proxy and server clients.
2. Fault-proxy hold, delay and forward-then-withhold faults; T-B1–T-B6; full S2 regression (T-X1).
3. Database deadline migration (local only); T-D1 and T-D1b.
4. Docs: plan status; H1–H4 in the hosted checklist.

This PR has user-visible effect only on failure paths: slow Auth now gives a prompt 503 instead of a long wait.

**S3.2b-2: Financial profile API, validation, outcome classification and acceptance tests.** It starts after S3.2b-1 is merged.
1. `profile-document.ts`: validation, `sameDocument`, the shared provider-fact predicate; representative fixtures (T-V*, T-E1).
2. `profile-rpc.server.ts`, `profileApiConfig`, the §2.5 classifier and rollback-evidence tests (T-O*, T-A9, T-H2).
3. The route and messages; proxy response fields (T-A*, T-P*, T-C*, T-H1, T-L1).
4. Real-database scenarios: T-R1, T-R2, T-D2, T-D3, T-S1, T-V10.
5. Docs: plan status, H5, README.

The route is not called by any UI until S3.3.

---

## 11. Changes from revision 1 (ChatGPT review corrections)

1. **Saved state versus operation attribution.** Revision 1 treated a matching re-read as "committed". Now a re-read only confirms saved state; attribution comes only from a definitive response (§5, T-O3).
2. **Unknown outcomes preserved.** "Unchanged after 15 s means not committed" is removed. `recheckAfterMs` replaces `settleAfterMs` and proves nothing (D1). A reset or a later write never retroactively resolves attribution (§5).
3. **Interrupted authentication and refresh uncertainty.** An unknown refresh never signs anyone out. There is one bounded retry with the same token inside the reuse window. Lost rotations and their fail-closed consequence are documented (R8), and auth and profile work never overlap (§3.1, T-B4, T-B5).
4. **Semantic document equality.** The byte-for-byte storage requirement and input-equals-parse check are removed. The parsed document is stored, and comparisons use `sameDocument` (§4, T-E1).
5. **Complete contracts and conservative rollback classification:**
   - a full response table with codes, outcomes, `Retry-After`, cookies and messages;
   - 405 handling, and exceptions split into before-send and after-send;
   - proxy answers carry outcomes;
   - a confirmed rollback requires a well-formed PostgREST error with an allow-listed SQLSTATE; everything else, including `PGRST003`, is `unknown` (§2, T-O1, T-H1).

**Revision 3, final contract corrections (review of revision 2 at `3874382`):**

6. **Interrupted authentication.**
   - Recovery is best-effort and never inferred from elapsed time or the reuse interval.
   - `signed_out` requires an authoritative Auth answer.
   - SDK and application retries share one cap of two token requests per phase within the D1 budget, and the app-level retry for interrupted refreshes is removed.
   - No RPC starts without successful authorization.
   - Tests record the actual provider behavior (§3.1, T-B4–T-B6).
7. **Confirmed rollback.**
   - The allow-list now requires mechanism and per-code evidence against the real local stack (T-O6).
   - `40001`, `40P01` and `P0001` are dropped.
   - Configurations without recorded evidence (H3) classify every database error on a write as `unknown`.
   - No infrastructure or idempotency ledger is added (§2.5, R9).
8. **Contract consistency.**
   - `DELETE` has a 1 KiB body cap and 413 `too_large`.
   - Missing or invalid database configuration has an exact response, `profile_unconfigured`, with `outcome: "not_committed"` on writes.
   - Covered by T-V6 and T-H2 (§2.6).
