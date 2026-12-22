# Hosted authentication: protected-preview checklist (S2)

Status: **Phase A run on the protected preview alias (December 7, 2026); the email-tracking item failed and is a Phase B release blocker ([HOSTED_AUTH_ROLLOUT_PLAN.md](HOSTED_AUTH_ROLLOUT_PLAN.md) §3a).** Everything below stays required for each later phase. No cloud configuration changes and no deployment until the S2 remediation is independently approved and the founder authorizes each step. Use the free `wealth-advisor-dev` Supabase project and fictional `@example.test`-style data only. The frozen YC deployments (Demo 3 `release/yc-demo-3` @ `d3a7369`, which the YC link redirects to, and Demo 2 `release/yc-demo-2` @ `9868ce2`, kept for rollback), their domains, protection exceptions and redirect rule are never touched.

Record evidence (screenshots or command output, with secret values redacted) next to each item in the PR or a follow-up issue. Never paste key values.

## 1. Environment (Vercel Preview scope only, never Production first)

- [ ] `APP_ORIGIN` = the **exact** HTTPS origin of the protected preview, with no path or trailing slash. Without it the app answers 503 (fail closed).
- [ ] `SUPABASE_URL` = `https://<dev-project-ref>.supabase.co` (HTTPS; plain HTTP is refused).
- [ ] `SUPABASE_PUBLISHABLE_KEY` = the `sb_publishable_…` key. Confirm that a `sb_secret_…` value is refused (sign-in pages answer 503 / unconfigured).
- [ ] No `NEXT_PUBLIC_SUPABASE_*` variables exist. No secret key is set (S3 introduces it, server-only).
- [ ] `OPENAI_HOSTED_ACCESS_CONFIRMED` stays unset; no Plaid or SnapTrade credentials are added.

## 2. Supabase Auth settings (`wealth-advisor-dev`)

- [ ] **Site URL** = `APP_ORIGIN`.
- [ ] **Redirect allow list** contains exactly `<APP_ORIGIN>/auth/confirm` (plus the local `http://127.0.0.1:3000/auth/confirm` if wanted). No wildcards.
- [ ] **Confirm email** is on; **secure password change** is on.
- [ ] **Password policy:** minimum 12 characters (matches the app's own check).
- [ ] **Email templates** for *Confirm signup* and *Reset password* match `supabase/templates/confirmation.html` and `recovery.html`: links are `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&type=email` / `…&type=recovery`, with the token in the **fragment**. The default templates (`{{ .ConfirmationURL }}`) must not remain, because the app does not accept them.
- [ ] **Password-changed notification** is enabled.
- [ ] Rate limits stay at their defaults. Built-in email delivers only to organization members: test with founder-controlled addresses, which is fine for the founder milestone. A custom SMTP sender is a separate decision.
- [ ] MFA (TOTP) stays enabled, with optional enrollment. There is no enrollment UI in S2.

## 3. Preview access protection

Product rule (F-25, approved): sign-in is required throughout the app except `/login`, `/register`, `/forgot-password`, `/check-email`, `/auth/confirm` and `/privacy`. Vercel protection is an extra layer on the preview, not a substitute.


- [ ] The preview is behind Vercel deployment protection (no public access). Only the founder and reviewers can reach it.
- [ ] Confirm that an unauthenticated visitor gets Vercel's protection page, not the app.

## 4. Hosted verification (on the protected preview)

- [ ] **Secure cookies:** after sign-in, every `sb-<ref>-auth-token` cookie and `.N` chunk is `HttpOnly; Secure; SameSite=Lax; Path=/` (browser devtools → Application → Cookies, and the `Set-Cookie` response header). `document.cookie` shows no session.
- [ ] **Refresh:** after the access token expires (≤ 1 hour, or by forcing it), the next request refreshes it and the attributes are unchanged.
- [ ] **Sign-out:** local and global both clear every chunk, and the messages match the outcome.
- [ ] **Authenticated response cache isolation:** protected pages and `/api/*` responses carry `Cache-Control: private, no-store` (or `no-store`) and are never served from the Vercel edge cache to another session. Check with two accounts in two browsers that neither sees the other's page or account email. Check the `x-vercel-cache` header is not `HIT` on authenticated responses.
- [ ] **No email tracking (release blocker):** in a real delivered email, the HTML link is exactly `https://<host>/auth/confirm#token_hash=…&type=…` with no click-tracking redirect host, and there is no open-tracking image. Click and open tracking must both be off on the sending domain. The shared `onboarding@resend.dev` sender fails this check (see HOSTED_AUTH_ROLLOUT_PLAN.md §3a) and is for founder-only testing only.
- [ ] **Email links:** registration and recovery emails arrive. Opening the link shows the confirmation screen without signing in. Continuing works once; reuse is refused. While signed in as another account, the switch warning names that account.
- [ ] **Token exposure:** the confirmation request in Vercel logs shows `/auth/confirm` with no token (the fragment is never sent). The page loads no third-party resources (devtools → Network). The response has `Referrer-Policy: no-referrer`.
- [ ] **Request bodies and tokens are not logged, traced or sent to analytics.** The continue POST to `/auth/confirm` carries the one-time token in its body, and sign-in, registration and password forms carry passwords. Confirm, and record the evidence:
  - Vercel runtime and request logs show method, path and status for these POSTs, never request bodies, form fields, `Cookie` or `Authorization` headers, or `sb-…-auth-token` values (search the logs for a test token hash and a test password after a run).
  - No log drain, OpenTelemetry/tracing integration, Speed Insights or Web Analytics is enabled on the project; if one is ever added, it must be shown to exclude bodies, cookies and auth headers before it is turned on.
  - The app adds no analytics or third-party scripts (`/auth/confirm`, `/login`, `/register`, `/reset-password`: devtools → Network shows same-origin requests only).
  - App errors (`console.error` on the server) for auth failures contain no tokens or passwords; Supabase's own Auth logs for `wealth-advisor-dev` show no token hash or password in request paths.
- [ ] **Session-bound forms:** with two tabs, a sign-out or password form rendered for one account and submitted after the other tab switched accounts is refused with "You signed in or out in another tab…", and the current account is unchanged. A confirmation page opened before a sign-in elsewhere is refused and the link still works when reopened.
- [ ] **Strict Origin:** a replayed confirmation POST with no Origin (e.g. `curl` with the action header and a test token) is refused (`request_refused`) and the test token stays usable; a foreign Origin is refused.
- [ ] **Duplicate registration:** registering an address that already has an account shows the same "Check your email" page as a new address (no enumeration). Record what Supabase sends to the existing address, if anything.
- [ ] **Shared browser:** two accounts in one browser never see each other's plan (since S3.3, each sees only its own saved plan and nothing financial is kept in browser storage), and a stale tab resets on account change.
- [ ] **Sign-in everywhere:** signed out, every other page redirects to `/login` and every `/api/*` route answers 401; only the six public pages above render.
- [ ] **Fail closed:** temporarily removing `APP_ORIGIN` on a throwaway preview gives 503 on protected pages.

### 4a. Profile API prerequisites (S3.2b; [spec](specs/S3_2B_PROFILE_API.md) §6). Record each before any hosted profile API

These are the S3.5 hosted acceptance checks. The order to run them in, and the founder approvals needed first: [specs/S3_5_HOSTED_ACCEPTANCE.md](specs/S3_5_HOSTED_ACCEPTANCE.md).

- [ ] **H1, JWT signing algorithm:** the hosted project signs access tokens with ES256 (asymmetric, JWKS) or legacy HS256. With HS256, every authentication phase costs one `GET /auth/v1/user`; it fits the budget but must be recorded.
- [ ] **H2, PostgREST pool acquisition timeout:** record the hosted value. If it is not 10 s, update `recheckAfterMs` (15 s) before S3.2b-2 ships.
- [ ] **H3, database deadline and rollback evidence:**
  - the migration `20261216000000_profile_api_deadline.sql` is permitted on the hosted project, needs separate founder approval, and a probe confirms a > 2.5 s Data API call as `service_role` is cancelled with `57014`;
  - no other hosted service relies on `service_role` without a deadline;
  - the database does not use synchronous replication.

  - the migration `20261217000000_profile_document_size.sql` (stored-document limit 1 MiB, revised D3) is applied there too, with separate founder approval. Without it, documents between about 256 KiB and 512 KiB would be refused by the database with `23514`.

  Until H3 is recorded, every database error on a profile write there is classified `unknown`. After it is recorded, and only then, `PROFILE_ROLLBACK_EVIDENCE=on` may be set there (founder-entered, with approval).
- [ ] **H4, function duration:** `vercel inspect <deployment> --json` shows the profile route's `maxDuration` (30 s) on the deployed plan.
- [ ] **H5, secret key:** `SUPABASE_SECRET_KEY` exists only as a server-side Vercel variable in the protected preview scope (founder-entered, with approval). It is never exposed to the client or logs. Applies from S3.2b-2.
- [ ] **Auth budget:** on the protected preview, a protected page with a deliberately expired session still refreshes normally, and server logs show no `auth_deadline` or `auth_attempt_timeout` under normal conditions.

## 5. Alpha rollout (`wealth-advisor-alpha`, deploys from `release/alpha`)

Alpha's Production branch is `release/alpha` (since December 15, 2026). S2 is merged into `main` (December 16, `27b3f57`), which builds only protected Previews; alpha changes only when `release/alpha` is fast-forwarded to an approved `main` commit. After that move, alpha requires sign-in and answers 503 until it is configured.

1. [ ] The founder approves the rollout window and the `main` commit to advance `release/alpha` to.
2. [ ] **Before advancing `release/alpha`,** set the alpha environment's `APP_ORIGIN`, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (Production scope of that project), and add `<alpha origin>/auth/confirm` to the redirect allow list. Set the Site URL deliberately: one Site URL per Supabase project, so choose preview or alpha, or use a separate project.
3. [ ] Fast-forward `release/alpha` to the approved `main` commit (founder approval); wait for the alpha deployment; repeat the §4 checks that apply (cookies, sign-in, sign-out, email links, cache isolation).
4. [ ] Confirm the YC demo URL still 307-redirects to the frozen release and is unaffected.

## 6. Rollback

- **Fast:** in Vercel, promote the previous alpha deployment (instant rollback). Its build has no auth, so it serves the pre-S2 app.
- **Code:** pushes to `main` don't reach alpha. Fix forward on `main` and fast-forward `release/alpha`, or (founder approval) move `release/alpha` back to the last good commit. The free plan's Instant Rollback reaches only the immediately previous Production deployment.
- **Config:** remove the alpha origin from the Supabase redirect allow list if the rollback is lasting. Env vars may stay: they're unused without S2.
- After any rollback, recheck the YC demo redirect and record what happened.
