# S3.2b — Secure financial profile API: technical specification

**Status:** proposal for ChatGPT review and founder approval. **No application code exists for it yet**; nothing here is implemented until this document is approved. Baseline: `main` at `59d4903` (S2 and S2 hardening merged; S3.1 and S3.2a database foundations merged, not applied to any hosted project).

**Scope.**
- In: server-side `GET`, `PUT` and `DELETE /api/profile` over the existing S3.2a RPCs; the authentication and database deadlines they need; tests.
- Out: client persistence (the remote `StateStore`, unsaved-change handling and conflict UI are S3.3); the legacy browser-notes import; hosted migrations; Vercel or Supabase settings; `release/alpha`; live providers.
- Issues #77 and #84 stay open.

Sources: [AUTH_PERSISTENCE_PLAN.md](../AUTH_PERSISTENCE_PLAN.md) ("S3.2a as built", "S3.2b API acceptance requirements" 1–7, "S2 hardening"), the three migrations in `supabase/migrations`, `src/lib/supabase/*`, `src/proxy.ts`, `src/lib/state/*`, `src/app/api/intake/route.ts`.

---

## 0. Facts this design rests on (measured, not assumed)

Probed on the local stack (Supabase CLI 3.5.0: PostgREST v16.6, Auth v2.199.0, Postgres 17.12) on December 16, 2026, using temporary objects that were removed afterwards:

| Fact | Evidence |
|---|---|
| An RPC called through the Data API with the secret key runs as `service_role`, under the **login role's** `statement_timeout = 8s` (`authenticator`); `service_role` has no setting of its own. | A 9 s `pg_sleep` RPC was cancelled after 8.0 s with `57014`. |
| PostgREST applies the **impersonated role's** settings per request. `alter role service_role set statement_timeout = …` bounds every RPC call made with the secret key. | Set to 700 ms: a 1.5 s call was cancelled at 0.70 s (`57014`, HTTP 500); a 0.1 s call answered 200 and reported `statement_timeout = 700ms`. |
| A function-level `set statement_timeout` does **not** bound the running call. | Recorded in S3.2a ("Duration of a call"). |
| The RPCs set `lock_timeout = 2s` themselves. | Migration `20261211000000`. |
| Auth retries a same-session refresh for up to 5 s while the session row is locked, then answers 409 `conflict`. | Recorded in S3.2a limitations (reproduced with a held 7 s transaction). |
| auth-js retries network and 5xx failures for up to 30 s, and sets no per-attempt timeout. | S2 hardening ("Retry and total duration of a refresh"). |
| Refresh-token rotation is on, with `refresh_token_reuse_interval = 10` s. | `supabase/config.jsonc`. |
| Locally, access tokens are ES256 (JWKS). `getClaims()` verifies them against a cached key set, without calling Auth each time. The hosted project's signing algorithm is unverified: with a legacy HS256 secret, every `getClaims()` calls `GET /auth/v1/user`. | `/.well-known/jwks.json` lists `ES256/EC`. |
| PostgREST's pool settings are the defaults (10 connections; a request waits up to **10 s** for a connection before its transaction starts). | No `PGRST_DB_POOL*` variables in the container; the hosted values are unverified. |
| Postgres's stored text form of JSON is larger than compact JSON: a space follows every `:` and `,`. | 33 → 41 bytes on a small sample. The table constraint is `octet_length(state::text) < 262144`. |
| The Vercel project runs Node `26.x` (`AbortSignal.any` and `AbortSignal.timeout` are available). Main builds behind Vercel SSO. | `get_project`. |
| The app does not use the secret key anywhere yet. | `grep SUPABASE_SECRET_KEY src` finds nothing. |

**No existing architectural issue prevents implementation.**
- Two small prerequisites are needed, both within the current architecture: a role-level database deadline (one migration line), and Auth request timeouts (an S2 follow-up). See §3.
- Three hosted values must be verified before any hosted exposure (§6, H1–H3).

---

## 1. Architecture and request lifecycle

No new service, queue, cache, database connection or dependency is added. The server reaches the database only through the three S3.2a RPCs, over the Supabase Data API, with the secret key, from a Node route handler.

```
browser ──HTTPS──▶ proxy.ts (S2: typed outcome, refresh, 401/503)
                      │ signed_in
                      ▼
              app/api/profile/route.ts  (runtime nodejs, maxDuration 30)
   1. method + same-origin + content-type guards      (no I/O)
   2. currentAuth() under the auth budget             (typed outcome)
   3. read body ≤ cap, parse, validate document       (pure; before any DB work)
   4. one RPC via profile-rpc.server.ts               (one transaction, deadline-bound)
   5. classify → status, outcome, no-store response   (cookies cleared only on session_inactive)
```

Per request:

1. **Proxy (unchanged behavior, S2).** It refreshes the session if needed, under the new auth budget (§3.1). `signed_out` gives 401 JSON. `unavailable` gives 503 `auth_unavailable`, cookies untouched, **and the route handler never runs**.
2. **Guards.** For `PUT` and `DELETE`:
   - `isSameOriginRequest`: the `Origin` must exactly equal the trusted origin, otherwise 403;
   - `Content-Type: application/json`, otherwise 415;
   - a declared `Content-Length` over the cap gives 413 before the body is read.

   `GET` takes no body and needs no Origin check (it is a same-origin `fetch`, and `SameSite=Lax` cookies are not sent on cross-site subresource requests). Its response is never cacheable.
3. **Identity.**
   - `currentAuth()` (S2) under the auth budget. Only `signed_in` continues; `unavailable` gives 503 `auth_unavailable`; `signed_out` gives 401 `sign_in_required`.
   - `p_user_id = claims.sub` and `p_session_id = claims.session_id`, **only** from the verified token. A token without a UUID `session_id` gives 401 `sign_in_required`.
   - Nothing in the request body or URL is ever used as identity.
4. **Body and validation** (§4). All of it happens before the RPC: bounded read, JSON parse, envelope schema, document validation, provider-fact refusal, sensitive-content scan, engine load check. No network or database call happens during validation.
5. **One RPC call** (§3.2): `get_financial_profile`, `save_financial_profile` or `reset_financial_profile`. Each is one Data API request, therefore one transaction, which PostgREST commits on return. It is bound by the database deadline and the client request timeout.
6. **Classification** (§2.4) into a status code and an `outcome` field. Only `session_inactive` clears the session cookies (`clearSessionCookies()`, S2). Every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

Nothing runs while a transaction is open: no logging to external services, no model calls, no retries. **Logs** record the method, status code, outcome code and a request id only, never the document, the tokens or the account email.

---

## 2. API contracts

All bodies are JSON (`application/json; charset=utf-8`).

**Error body:** `{ "error": string, "code": string, "outcome"?: Outcome, ... }`. This is the shape the S2 proxy already uses for API answers (`{ error, code }`).
- `error` is fixed, app-authored text. Nothing the person sent or the provider returned is echoed back.
- `Outcome` is `"committed" | "not_committed" | "unknown"`. It is present on every `PUT` and `DELETE` response, and never on `GET`.

**Common headers:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Retry-After: 2` where stated.

### 2.1 `GET /api/profile`

Reads the signed-in person's profile, creating the empty profile on first read (`get_financial_profile`).

| Status | Body | When |
|---|---|---|
| 200 | `{ "generation": uuid, "revision": int, "state": AppState }` | RPC `ok`, and the stored document passes `parseProfileDocument` (§4) |
| 401 | `code = "sign_in_required"` | the proxy or handler found no valid session (cookies handled by the proxy). The proxy's API 401 gains this `code` (today it sends `{ error }` only) |
| 401 | `code = "session_inactive"` | RPC `session_inactive`; **session cookies cleared** |
| 503 + `Retry-After` | `code = "auth_unavailable"` | auth budget exhausted or Auth unavailable; cookies untouched; no RPC started |
| 503 + `Retry-After` | `code = "profile_unavailable"` | any RPC error, timeout, transport failure or unexpected result; **no data and no fallback** |
| 503 | `code = "profile_unreadable"` | the stored document fails today's validation (for example a future schema); no data returned (decision D5) |

`revision` is a JSON number. It is a `bigint` in the database; the server refuses (as `profile_unavailable`) any value that isn't a safe integer, which in practice cannot happen.

### 2.2 `PUT /api/profile`

Saves a complete document against the generation and revision it was based on (`save_financial_profile`, compare-and-set).

**Request** (strict object; any extra key gives 400):

```json
{ "generation": "<uuid>", "revision": <int ≥ 1, the revision the document was based on>, "state": <AppState> }
```

| Status | `outcome` | Body | When |
|---|---|---|---|
| 200 | `committed` | `{ "generation", "revision": <new> }` | RPC `ok` |
| 400 | `not_committed` | `invalid_request` | malformed JSON, or the envelope fails its schema (missing or extra key, non-UUID generation, revision < 1 or not an integer) |
| 403 | `not_committed` | `origin_refused` | `Origin` is not exactly the trusted origin |
| 409 | `not_committed` | `conflict` | RPC `conflict`: generation or revision not current, or no profile. The client must `GET` and reconcile; the server never merges |
| 413 | `not_committed` | `too_large` | body over 132 KiB, or serialized `state` over 120 KiB (§4) |
| 415 | `not_committed` | `json_required` | wrong content type |
| 422 | `not_committed` | `unsupported_schema` · `invalid_document` · `provider_facts` · `sensitive_content` · `engine_rejected` | document validation, in that order (§4) |
| 401 | `not_committed` | `sign_in_required` or `session_inactive` | as for GET; `session_inactive` clears cookies |
| 503 + `Retry-After` | `not_committed` | `auth_unavailable` | auth budget exhausted; **no RPC started** |
| 503 + `Retry-After` | `not_committed` | `write_rolled_back` | the database reported an error, so the transaction is confirmed not committed (§2.4) |
| 503 | `unknown` | `outcome_unknown`, plus `"basedOn": { "generation", "revision" }` and `"settleAfterMs": 15000` | the request may have reached the database and its result is not known (§2.4, §5) |

### 2.3 `DELETE /api/profile`

Resets the profile to the empty document and rotates the generation (`reset_financial_profile`). This is the S3.1 "start fresh" operation. It is never a hard delete, and account deletion is a separate later feature.

**Request:** `{ "generation": "<uuid>" }` (strict). This is the generation the person chose to reset. A reset against any other generation is a conflict and never resets newer data.

**Recent authentication (founder decision, S3.2a):** the session must have signed in within 10 minutes (`recentlyAuthenticated(claims, now)` with `RECENT_AUTH_SECONDS`, the same rule as password change). Otherwise the answer is 403 `reauthenticate` with `outcome: "not_committed"`, before any RPC.

| Status | `outcome` | Body | When |
|---|---|---|---|
| 200 | `committed` | `{ "generation": <new>, "revision": <new> }` | RPC `ok` |
| 403 | `not_committed` | `reauthenticate` · `origin_refused` | as above |
| 409 | `not_committed` | `conflict` | stale generation or no profile |
| 400, 415, 401, 503 | as for PUT | | same rules (413 and 422 do not apply) |

### 2.4 Write outcome classification (saves and resets)

The classification uses the Data API response. A `PostgrestError.code` is either a Postgres SQLSTATE or a `PGRST…` code.

| Outcome | Exactly when | Answer |
|---|---|---|
| **Confirmed commit** | RPC row `status = 'ok'` | 200 `committed` |
| **Revision or generation conflict** (a kind of confirmed rejection) | RPC row `status = 'conflict'` | 409 `not_committed` |
| **Confirmed rejection: authorization** | RPC row `status = 'session_inactive'` | 401 `not_committed`, cookies cleared |
| **Confirmed rejection: before sending** | guard, auth, validation or recent-auth failure; the RPC was never called | 4xx or 503 `not_committed` |
| **Confirmed rollback** (temporary infrastructure failure) | the Data API answered with a Postgres SQLSTATE outside class `08` (connection exception) and outside `57P01`–`57P03` (shutdown or crash): for example `55P03` lock timeout, `57014` statement timeout, `40001`, `40P01`, `42501`, `23514`, `22023`, `22P02`. Also `PGRST003` (no pool connection was acquired, so the transaction never began). | 503 `write_rolled_back`, `Retry-After` |
| **Unknown outcome** | anything else on a write: the client request timeout fired; network failure; connection reset; HTTP 502 or 504 from the gateway; SQLSTATE class `08` or `57P01`–`57P03`; `PGRST000`–`PGRST002`; an unparseable or unexpected response or row | 503 `outcome_unknown` |

Rules:
- An unknown outcome is **never** reported as a failure or as a success, and the server never retries a write.
- A read (`GET`) failure of any kind is 503 `profile_unavailable` with no data.
- "Temporary infrastructure failure" covers `auth_unavailable`, `write_rolled_back`, `profile_unavailable` and `outcome_unknown`. None of them clears cookies. Authorization rejection (401) stays distinct from unavailability (503).

### 2.5 Cache, method and transport policy

- `export const dynamic = 'force-dynamic'`, `runtime = 'nodejs'`, `maxDuration = 30`.
- Other methods get 405 with `Allow: GET, PUT, DELETE`.
- Every response is `no-store`. The proxy's refresh cache headers are kept as they are.
- `HEAD` and `OPTIONS` are not handled specially. CORS is not enabled, so there are no cross-origin readers.

---

## 3. Authentication and database integration

### 3.1 Authentication budget (S3.2b requirement 7)

These values are proposed for approval. They are constants in one module, `src/lib/supabase/auth-budget.ts`, so the tests and the docs reference one source.

| Constant | Value | Why this value |
|---|---|---|
| `AUTH_TOKEN_ATTEMPT_MS` (per attempt, `POST /auth/v1/token`) | **6,000 ms** | Must exceed Auth's own 5 s same-session retry window, so Auth always answers (`409` or a rotated session) before the app aborts. Aborting earlier risks the worst case: a refresh that Auth **committed** (token rotated) but whose answer is lost. The rotated pair is then unknown to the browser. Retrying the old refresh token within the 10 s reuse interval returns the current session, but outside it reuse detection may revoke the session. |
| `AUTH_REQUEST_ATTEMPT_MS` (per attempt, any other Auth call: `GET /user`, JWKS, `/logout`, `/verify`) | **3,000 ms** | These calls don't wait on session locks. Normal latency is well under 500 ms; 3 s tolerates a cold start. |
| `AUTH_DEADLINE_MS` (overall, per authentication phase: the proxy's, or the handler's `currentAuth()`) | **8,000 ms** | Fits one full token attempt (≤ 6 s), the app's single 300 ms `409` retry and a fast second attempt. It cuts off auth-js's 30 s backoff. On expiry the answer is 503 `auth_unavailable`, cookies are untouched, and no RPC starts. |

Mechanism:
- **No new dependency.** A `budgetedFetch` passed as `global.fetch` to every server Supabase client:
  - `createServerClient` in `proxy.ts`, `currentAuth()` and `stageSession`;
  - `createDetachedAuthClient`;
  - the profile RPC client, with its own value (§3.2).
- Each attempt gets `AbortSignal.any([AbortSignal.timeout(perAttempt), phaseSignal])`.
- `withAuthDeadline(phase)` races the `getClaims()` call against the phase deadline. It aborts `phaseSignal`, so later library retries fail immediately without network I/O, and it returns `{ kind: 'unavailable', reason: 'auth_deadline' }`.
- Held cookie writes from that phase are discarded. S2 already holds them until the outcome is known.
- A new `TransientReason` value, `auth_deadline`, is added to the classifier. Abort errors already surface as `AuthRetryableFetchError`, so they are classified `unavailable`.

Expected cost per request:
- **Normal case:** zero extra Auth calls. The handler's `getClaims()` verifies locally (ES256) because the proxy has just refreshed.
- **If the hosted project still signs with HS256:** each phase calls `GET /user`, within the 3 s attempt timeout (hosted check H1).

### 3.2 Database deadline (S3.2b requirement 1)

| Setting | Value | Where | Why |
|---|---|---|---|
| `lock_timeout` per lock wait | **2 s** (existing) | each RPC (`set lock_timeout = '2s'`) | unchanged |
| `statement_timeout` for the whole call | **2.5 s** | new migration: `alter role service_role set statement_timeout = '2500ms';` | Server-side and **confirmed**: cancellation (`57014`) rolls the whole transaction back. Below Auth's 5 s same-session window, so a profile call never holds the session row long enough to make a same-session refresh fail with 409 (requirement 4). Above `lock_timeout`, so a lock wait reports `55P03` first. Meets the "≤ 3 s total" target. |
| Client request timeout for one RPC call | **4,000 ms** | `profile-rpc.server.ts` (`AbortSignal.timeout`) | Longer than the server deadline plus a round trip, so a server-side cancellation normally arrives as a **confirmed rollback** before the client gives up. Still below 5 s. |
| Settle bound (when an unanswered write can no longer commit) | **15,000 ms** after the request was sent | returned as `settleAfterMs` | 10 s PostgREST pool wait (default; hosted check H2) + 2.5 s statement deadline + 2.5 s for clock and network margin. Until then an unchanged profile is **not** proof of "not committed" (§5). |

Why the role setting, rather than alternatives:
- Function-level settings don't work (§0).
- PostgREST has no per-request timeout header.
- A dedicated database role would add new infrastructure and grants.
- `service_role` is used by nothing else in this app (§0). The setting applies only to Data API requests that PostgREST makes as `service_role`. Auth uses its own role. Whether any other Supabase service on the hosted project calls the Data API as `service_role` is checked at H3.
- Risk: the migration must be checked on the hosted project (H3), because Supabase manages its roles. It is a hosted migration and needs separate founder approval, like every other one.

### 3.3 Response-time bound and hosting fit

| Phase | Worst case |
|---|---|
| Proxy auth phase (S2 proxy) | 8.0 s |
| Handler auth phase | 8.0 s (normally ≈ 0) |
| Body read (existing `readText`, called with a 3 s timeout; its default is 5 s) + validation (pure; measured in tests, expected < 100 ms at the 120 KiB cap) | ≈ 3.1 s |
| One RPC (client timeout) | 4.0 s |
| Response | < 0.5 s |
| **Total** | **≈ 23.6 s** |

The route declares `maxDuration = 30`, so the API always answers before the platform cuts it off: about 6 s of margin even if every phase hit its worst case at once. A platform cut-off would turn a write into an unknown outcome that nobody reports.

The Vercel documentation index available to this review did not return the per-plan limits table, so the plan ceiling is recorded as **unverified** here. Thirty seconds is below every Hobby limit Vercel has published to my knowledge (60 s without Fluid compute, 300 s with it), and setting it explicitly removes the dependence on the plan default. The founder confirms the deployed value with `vercel inspect --json` on the first preview (H4).

### 3.4 How the seven acceptance requirements are met

| # | Requirement | How |
|---|---|---|
| 1 | Bounded database duration | `service_role` `statement_timeout = 2.5s` (server-side, confirmed rollback `57014`), `lock_timeout = 2s` per wait, 4 s client timeout. A timed-out read gives 503 with no data. A confirmed rollback gives `write_rolled_back`. A client timeout gives `outcome_unknown`. Tested (T-D1–T-D4). The hosted setting is verified at the hosted gate (H3). |
| 2 | Short transactions | Exactly one RPC per request, one Data API request each. All validation happens first; nothing runs while a transaction is open. |
| 3 | No application-managed transactions | The only database access is `profile-rpc.server.ts`, which calls `.rpc()` with one of three fixed names. A test parses `src/` and fails on any other use of the secret key, `.from(`, a direct Postgres driver, or `begin`/`commit` (T-A9). |
| 4 | Same-session refresh contention | Calls hold the session row for at most 2.5 s, below Auth's 5 s window. A 409 that still happens (for example from Auth's own work) is retried once by S2 and never signs anyone out. Tested against a real held profile call on the local database (T-R1, T-R2). |
| 5 | Fail-closed authorization | Only RPC `ok` returns data. `session_inactive` gives 401 and cookies cleared. `conflict` gives 409. Everything else gives 503 with no data and no fallback; cookies untouched. Identity comes only from verified claims. |
| 6 | Write outcome classification and reconciliation | §2.4 and §5. The three outcomes are distinct in both `outcome` and `code`. The server never retries writes. `basedOn` and `settleAfterMs` are returned for unknown outcomes. |
| 7 | Authentication response budget | §3.1: per-attempt timeouts, an 8 s phase deadline, 503 `auth_unavailable` with cookies kept and no RPC started, and the §3.3 fit within `maxDuration`. |

---

## 4. Financial document validation

The API **stores the document the client sent, byte-for-byte, or refuses it**: no normalization, trimming, redaction or recomputation. That way the stored document can be compared with the sent one during reconciliation (§5). The server performs **no financial calculation and no AI call**. `derive()` is used only as a pass/fail load check, and its results are not stored.

`parseProfileDocument(raw: unknown)` is a new pure function in `src/lib/state/profile-document.ts`. It reuses the existing schemas and checks, in this order:

1. **Size:**
   - the body is read with the existing `readText(stream, 132 KiB, 3 s)` (`src/lib/intake/http.ts`);
   - then `Buffer.byteLength(JSON.stringify(state)) ≤ 120 KiB`, otherwise 413 `too_large`.

   The limit is 120 KiB because Postgres's stored text adds at most one byte per `:` or `,`, so it is less than twice the compact size. That keeps every accepted document under the table's 256 KiB `state_size` constraint, which remains defense in depth. Decision D3 confirms 120 KiB against real documents.
2. **Version:** `state.schemaVersion === 1`, otherwise 422 `unsupported_schema`. The table also checks this.
3. **Schema:** `appStateSchema.safeParse` (strict, the same as browser storage), otherwise 422 `invalid_document`.
   - The parsed value must equal the input (`isDeepStrictEqual`). Zod defaults such as `goalRevisions: []` must already be present, so the stored document is exactly the sent one.
   - The client always sends a fully parsed `AppState`.
4. **Provider facts (#73):** the same predicate as `advisorStateSchema` and the table's `no_provider_facts` check, otherwise 422 `provider_facts`. Any `ledger[*]` with `source.kind = 'provider_import'`, `proposedBy = 'provider'` or `provenance = 'provider_verified'`, and any `progress[*]` with `provenance = 'provider_verified'`, is refused.
5. **Sensitive content:** `holdsSensitive(state)` (`persistence.ts`, which applies `containsSensitive` to every string), otherwise 422 `sensitive_content`. The server refuses and never redacts.
6. **Turns:** `turns.length ≤ MAX_STORED_TURNS` and each text ≤ 1,800 characters, already enforced by the schema. The client minimizes turns before sending; the server doesn't.
7. **Engine load check:** `derive(state)` must return without throwing, otherwise 422 `engine_rejected` (decision D4). This guarantees that every stored profile can be opened by the deterministic engine. `derive` uses no clock and no randomness, and its output is discarded.

`GET` runs steps 2–5 and 7 on the stored document. A failure gives 503 `profile_unreadable` with no data (D5).

---

## 5. Reconciliation rules (requirement 6, answering its open question)

The server provides the facts. The behavior belongs to the client (S3.3) and is specified here so the API contract supports it.

**Are the generation and revision protections sufficient? Yes, for safety (no lost update, no resurrection). Not always for attribution**, and when attribution fails the customer decides.

- **Saves.**
  - A save commits only at the exact `(generation, revision)` it names, and revisions never repeat, even across resets. So re-sending the **identical** request (same `basedOn`, same document) commits at most once in total with the original. This is a safe, explicit retry, not a blind one. The client may offer it only after reconciling.
  - Reconciliation after `outcome_unknown`:
    1. `GET` the profile. If the generation differs from `basedOn.generation`, a reset happened (this request didn't commit, or a later reset superseded it). The customer is shown the current profile, and their unsaved changes stay in memory.
    2. If `revision == basedOn.revision + 1` and the stored document is deep-equal to the one sent, treat it as committed. Either it was this save or an identical one, and the results can't be told apart.
    3. If the revision is greater and the documents differ, another session saved: this is a conflict, and the customer resolves it (keep the saved version, or reapply the unsaved changes on top).
    4. If the revision equals `basedOn.revision`, it is **not established** until `settleAfterMs` (15 s) after the original request was sent. Before then, poll with `GET`. After it, "unchanged" means not committed, and the identical request may be re-sent once.
- **Resets** are never repeated automatically, and are never sent against a generation newer than the one the customer chose (the request names it). After `outcome_unknown` for a reset:
  - a new generation with an empty document means a reset happened;
  - otherwise the customer is asked again after `settleAfterMs`.
- **No restoration of reset data.** A save based on a generation from before a reset is a conflict. Unsaved edits made before a reset are never auto-applied to the new generation, only reapplied by explicit customer action.
- Unsaved changes stay in memory and are never written to browser storage while signed in (plan §3 / requirement 6). Aborting a fetch is never presented as cancelling a write.

---

## 6. Components to reuse, and hosted checks

**Reuse unchanged:**

| Component | Used for |
|---|---|
| `currentAuth()`, `classifyAuthError`, `withRefreshRetry` (S2) | identity and typed outcomes |
| `recentlyAuthenticated` | the reset gate |
| `isSameOriginRequest`, `trustedOrigin` | the Origin check |
| `clearSessionCookies` | on `session_inactive` |
| `readText` (`src/lib/intake/http.ts`) | bounded body reads |
| `appStateSchema`, `holdsSensitive` | document validation |
| `derive` | the engine load check |
| the provider-fact predicate | already written twice; S3.2b extracts it to one exported function and points both existing call sites at it, with no behavior change |
| the three RPCs, lock order, revocation ordering, pgTAP / concurrency / integration suites | database access and its tests |
| the Playwright fixtures and fault proxy | browser tests |

**Hosted checks** (to record in [HOSTED_AUTH_CHECKLIST.md](../HOSTED_AUTH_CHECKLIST.md) before any hosted exposure; none is done now):
- **H1:** the hosted JWT signing algorithm (ES256 or HS256), which determines the per-request `GET /user` cost.
- **H2:** the hosted PostgREST pool acquisition timeout. If it isn't 10 s, `settleAfterMs` must change.
- **H3:** that `alter role service_role set statement_timeout` is permitted and takes effect through the hosted Data API (the same probe as §0).
- **H4:** the deployed `maxDuration`, using `vercel inspect --json`.
- **H5:** `SUPABASE_SECRET_KEY` as a **server-only** Vercel variable, scoped like the Phase A and B variables. This is an infrastructure change needing founder approval, entered by the founder.

---

## 7. Files to create or modify

| File | Change |
|---|---|
| `supabase/migrations/2026121X000000_profile_api_deadline.sql` | **new**: `alter role service_role set statement_timeout = '2500ms';` with a comment linking here |
| `supabase/tests/database/*.sql` | pgTAP: the `service_role` setting is present and equals 2.5 s |
| `src/lib/supabase/auth-budget.ts` + test | **new**: constants, `budgetedFetch`, `withAuthDeadline` |
| `src/lib/supabase/auth-outcome.ts` | add the `auth_deadline` reason |
| `src/proxy.ts`, `src/lib/supabase/server.ts` | pass `global.fetch`; wrap `getClaims()` phases in the deadline; add `code: 'sign_in_required'` to the proxy's API 401 (S2 behavior otherwise unchanged) |
| `src/lib/supabase/config.ts` + test | `profileApiConfig()`: reads `SUPABASE_SECRET_KEY` (must match `^sb_secret_`, server-only); missing → profile routes answer 503 `profile_unavailable` (fail closed) |
| `src/lib/supabase/profile-rpc.server.ts` + test | **new**: the only database client: three typed functions, 4 s timeout, the §2.4 classifier; `import 'server-only'` |
| `src/lib/state/profile-document.ts` + test | **new**: `parseProfileDocument` (§4) and the shared provider-fact predicate |
| `src/lib/advisor/state-wire.ts`, `src/lib/state/persistence.ts` | use the shared predicate (no behavior change) |
| `src/app/api/profile/route.ts` | **new**: `GET`, `PUT`, `DELETE` per §2 |
| `src/test/profile-access-boundary.test.ts` | **new**: T-A9 static rule |
| `tests/profile-api.spec.ts`, `tests/fixtures/profile.ts` | **new**: Playwright API tests (request context, two fictional users) and `psql` lock helpers (the same `docker exec psql` approach as `concurrency.sh`) |
| `tests/support/auth-fault-proxy.mjs` | add a "hold" fault (an Auth refresh that never answers) for T-B1 |
| `playwright.config.ts` | pass the **local** secret key to the local web server only (already read from `supabase status`; `localOrigin` keeps it local) |
| `docs/AUTH_PERSISTENCE_PLAN.md`, `HOSTED_AUTH_CHECKLIST.md`, `README.md` | status, H1–H5, how to run |

No client or UI file changes in S3.2b.

---

## 8. Acceptance-test matrix

"U" = Vitest (pure, network-guarded); "I" = Playwright against the local stack and the real route; "D" = database suites (pgTAP / `concurrency.sh` / `auth-integration.mjs`). All tests use fictional users only.

| ID | Area | Scenario | Expected | Layer |
|---|---|---|---|---|
| T-A1 | AuthN | No cookie: `GET`/`PUT`/`DELETE` | 401 `sign_in_required`, no RPC | I |
| T-A2 | AuthN | Revoked refresh token (signed out elsewhere), expired access token | 401, cookies cleared, no RPC | I |
| T-A3 | AuthN | Auth answers an unrecognized 4xx on refresh (fault proxy) | 503 `auth_unavailable`, cookies unchanged, no RPC | I |
| T-A4 | AuthZ | `PUT`/`DELETE` with a missing or foreign `Origin` | 403 `origin_refused`, no RPC | I, U |
| T-A5 | AuthZ | Body carries `user_id` or `session_id` fields | 400 `invalid_request` (strict envelope); identity unaffected | I |
| T-A6 | AuthZ | Reset with sign-in older than 10 min (route handler with stubbed claims and clock; a real token's `amr` cannot be backdated) | 403 `reauthenticate`, no RPC | U |
| T-A7 | Isolation | A and B each `GET`/`PUT`; A's cookies never see B's profile; A's stale generation can't touch B's | each sees only their own; cross-generation → 409 | I |
| T-A8 | Isolation | Direct Data API access to `financial_profiles` with publishable, user or secret key | denied (existing S3.2a tests) | D |
| T-A9 | Boundary | Static: secret key, `.from(`, `pg`/`postgres` drivers, `begin`/`commit` anywhere outside `profile-rpc.server.ts`; RPC names limited to the three | test fails on violation | U |
| T-P1 | Retrieval | First `GET` for a new user | 200, empty document, revision 1, a generation UUID | I |
| T-P2 | Save | `PUT` at the current generation and revision | 200 `committed`, revision + 1; `GET` returns the identical document (deep-equal) | I |
| T-P3 | Reset | `DELETE` at the current generation | 200; new generation; empty document; revision increases | I |
| T-C1 | Conflict | Two `PUT`s at the same base | one 200, one 409 `not_committed`; the stored document is the winner's | I |
| T-C2 | Conflict | `PUT` based on a pre-reset generation | 409; the reset document is not overwritten (no resurrection) | I |
| T-C3 | Conflict | `DELETE` with a stale generation | 409; nothing reset | I |
| T-C4 | Conflict | Re-send the identical committed `PUT` | 409, and there is still one commit in total | I |
| T-S1 | Revocation | Session revoked (sign-out in another context) between two requests | next request 401 `session_inactive`, cookies cleared, no change | I |
| T-S2 | Revocation | Revocation racing a held save (operation-first and revocation-first) | the commit order guarantee holds (existing) | D |
| T-R1 | Refresh contention (real) | `psql` holds the profile row → `PUT` waits (it holds the session row `FOR KEY SHARE`) → a second context refreshes the **same** session during the wait | the refresh is delayed but succeeds (< 5 s); `PUT` gets 503 `write_rolled_back` (`55P03`); the session stays signed in; the profile is unchanged | I |
| T-R2 | Refresh contention (budget) | Same as T-R1 at the 2.5 s statement deadline (row held for 3 s) | no 409 from Auth; `PUT` 503 `write_rolled_back` (`57014` or `55P03`) | I |
| T-D1 | DB deadline | Role setting present (2.5 s) | pgTAP passes | D |
| T-D2 | DB deadline | `GET` while the user row is held `FOR UPDATE` for 3 s | 503 `profile_unavailable` within ≤ 4 s, no data | I |
| T-D3 | DB deadline | `PUT` confirmed rollback (lock held) | 503 `write_rolled_back`; profile unchanged after release | I |
| T-D4 | Client timeout | Data API stubbed to never answer (unit); and a local variant with the role timeout temporarily raised in the test DB so the 4 s client timeout fires first | 503 `outcome_unknown` with `basedOn` and `settleAfterMs`; never reported as failure | U, I |
| T-B1 | Auth budget | Fault proxy holds `/token` forever | 503 `auth_unavailable` within ≤ 8.5 s, cookies unchanged, no RPC | I |
| T-B2 | Auth budget | Same-session `409` then success | 200 within the budget | I, U |
| T-B3 | Auth budget | `withAuthDeadline` stops auth-js retries (no fetch after the deadline) | asserted with a stubbed fetch | U |
| T-U1 | Unknown outcome | Response lost after commit (unit: stub commits, then throws) | `outcome_unknown`; a later `GET` shows revision + 1 and an identical document → reconciliation rule 2 | U, I |
| T-U2 | Unknown outcome | Unknown reset | never auto-repeated; the `DELETE` contract requires the explicit generation | U |
| T-V1 | Validation | Malformed JSON; extra envelope key; non-UUID generation; revision 0 or 1.5 | 400 | U, I |
| T-V2 | Validation | `schemaVersion: 2` | 422 `unsupported_schema` | U |
| T-V3 | Validation | Unknown key in `state` (strict); an omitted default key | 422 `invalid_document` | U |
| T-V4 | Validation | `provider_import` fact; `provider_verified` progress | 422 `provider_facts` (and the DB check as a backstop) | U, D |
| T-V5 | Validation | SSN-, card- or key-shaped string anywhere | 422 `sensitive_content`; never stored or logged | U |
| T-V6 | Validation | Body > 132 KiB (declared and streamed); state > 120 KiB | 413 before parsing or before the RPC | U, I |
| T-V7 | Validation | Document `derive()` throws on | 422 `engine_rejected` | U |
| T-V8 | Validation | Wrong content type | 415 | U |
| T-H1 | Headers | Every response | `no-store`, `nosniff`; 503s carry `Retry-After` except `outcome_unknown` and `profile_unreadable` | U, I |
| T-L1 | Logging | Server logs for T-P2 and T-V5 | no document content, email or token | I |
| T-X1 | S2 regression | Full existing suite: Vitest, Playwright (auth, isolation, journeys), pgTAP, `concurrency.sh`, `auth-integration.mjs` | all pass unchanged | all |

---

## 9. Risks, limitations and open decisions

**Risks and limitations:**
- **R1. Hosted values are unverified** (H1–H4). The design names each value and how to check it, and nothing hosted is enabled until they are recorded.
- **R2. The `service_role` statement timeout is project-wide** for Data API calls made as `service_role`. Today only this API uses it. Any future `service_role` caller inherits 2.5 s, which must be documented in the migration.
- **R3. The settle bound depends on the PostgREST pool wait.** Under pool exhaustion, unknown outcomes resolve slowly (15 s); this is correct but slow.
- **R4. Background auth-js retries after the deadline make no network calls,** but they keep timers alive for up to 30 s in a warm instance. This is harmless and recorded.
- **R5. HS256 on hosted** would add one Auth round trip per auth phase. It fits within the budget.
- **R6. No server-side rate limit on writes in S3.2b.** The existing intake limiter is per instance and in memory. A real limit needs shared state (new infrastructure) and is deferred, with the client debouncing saves. This is acceptable for a founder-only alpha and must be revisited before external users (see D6).
- **R7. The ≤ 2× stored-text expansion bound is an argument about JSON syntax,** backed by the 256 KiB table constraint (a violation is a confirmed rollback, `23514`). T-V6 includes a worst-case document.

**Decisions needed (founder):**
- **D1.** Approve the numeric budgets: Auth 6 s per token attempt, 3 s for other calls, 8 s per phase; database 2.5 s server-side, 4 s client; 15 s settle; `maxDuration` 30 s.
- **D2.** Approve the role-level `statement_timeout` migration on `service_role` (recommended) over a dedicated role.
- **D3.** Confirm the 120 KiB document cap. I'll measure the largest realistic demo document during implementation; it is expected to be far smaller.
- **D4.** Approve the `derive()` load check (recommended: it guarantees stored profiles always open).
- **D5.** On a stored document that fails today's validation, answer 503 `profile_unreadable` with no data (recommended) rather than returning it unvalidated.
- **D6.** Defer server-side write rate limiting to before external users (recommended).
- **D7.** Reset needs recent authentication (already decided in S3.2a). Confirm 10 minutes, the same as password change.

**Not decided here and not needed for S3.2b:** the client's conflict UI and the legacy browser-notes import (S3.3); account deletion; session time-box and inactivity limits (these need the S3.2a authorization migration first).

---

## 10. Implementation sequence

Each step is a small, reviewable commit on one branch (or two PRs if review prefers: steps 1–2, then 3–7). Each one keeps the full suite green.

1. **Auth budget (S2 follow-up):** `auth-budget.ts`, wiring in the proxy and server clients, `auth_deadline`; tests T-B1–T-B3 and the existing S2 suite.
2. **Database deadline:** migration and pgTAP T-D1; local probe test; README note. No hosted application.
3. **Document validation:** `profile-document.ts`, the shared provider-fact predicate (refactor with existing tests unchanged); T-V*.
4. **RPC client and classifier:** `profile-rpc.server.ts`, `profileApiConfig`; unit tests for every §2.4 row (T-D4, T-U1, T-U2); boundary test T-A9.
5. **Route:** `app/api/profile/route.ts`; T-A*, T-P*, T-C*, T-H1, T-L1.
6. **Real-database scenarios:** psql lock fixtures; T-R1, T-R2, T-D2, T-D3, T-S1.
7. **Docs and checklist:** H1–H5 added to the hosted checklist, plan status updated. Then independent review (ChatGPT, Codex) and a founder merge decision. Hosted application stays behind the existing gates.
