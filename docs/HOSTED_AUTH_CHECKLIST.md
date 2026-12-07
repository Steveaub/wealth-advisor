# Hosted authentication: protected-preview checklist (S2)

Status: **preparation only. Nothing here has been done.** No cloud configuration changes and no deployment until the S2 remediation is independently approved and the founder authorizes each step. Use the free `wealth-advisor-dev` Supabase project and fictional `@example.test`-style data only. The frozen YC deployment (`release/yc-demo-2` @ `9868ce2`, its domains, protection exceptions and redirect rule) is never touched.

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

- [ ] The preview is behind Vercel deployment protection (no public access). Only the founder and reviewers can reach it.
- [ ] Confirm that an unauthenticated visitor gets Vercel's protection page, not the app.

## 4. Hosted verification (on the protected preview)

- [ ] **Secure cookies:** after sign-in, every `sb-<ref>-auth-token` cookie and `.N` chunk is `HttpOnly; Secure; SameSite=Lax; Path=/` (browser devtools → Application → Cookies, and the `Set-Cookie` response header). `document.cookie` shows no session.
- [ ] **Refresh:** after the access token expires (≤ 1 hour, or by forcing it), the next request refreshes it and the attributes are unchanged.
- [ ] **Sign-out:** local and global both clear every chunk, and the messages match the outcome.
- [ ] **Authenticated response cache isolation:** protected pages and `/api/*` responses carry `Cache-Control: private, no-store` (or `no-store`) and are never served from the Vercel edge cache to another session. Check with two accounts in two browsers that neither sees the other's page or account email. Check the `x-vercel-cache` header is not `HIT` on authenticated responses.
- [ ] **Email links:** registration and recovery emails arrive. Opening the link shows the confirmation screen without signing in. Continuing works once; reuse is refused. While signed in as another account, the switch warning names that account.
- [ ] **Token exposure:** the confirmation request in Vercel logs shows `/auth/confirm` with no token (the fragment is never sent). The page loads no third-party resources (devtools → Network). The response has `Referrer-Policy: no-referrer`.
- [ ] **Duplicate registration:** registering an address that already has an account shows the same "Check your email" page as a new address (no enumeration). Record what Supabase sends to the existing address, if anything.
- [ ] **Shared browser:** two accounts in one browser never see each other's plan (the interim tab-only storage), and a stale tab resets on account change.
- [ ] **Fail closed:** temporarily removing `APP_ORIGIN` on a throwaway preview gives 503 on protected pages.

## 5. Alpha rollout (`wealth-advisor-alpha`, auto-deploys from `main`)

Merging S2 changes `main`, so alpha starts requiring sign-in and answers 503 until it is configured.

1. [ ] The founder approves the merge and the rollout window.
2. [ ] **Before merging,** set the alpha environment's `APP_ORIGIN`, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (Production scope of that project), and add `<alpha origin>/auth/confirm` to the redirect allow list. Set the Site URL deliberately: one Site URL per Supabase project, so choose preview or alpha, or use a separate project.
3. [ ] Merge; wait for the alpha deployment; repeat the §4 checks that apply (cookies, sign-in, sign-out, email links, cache isolation).
4. [ ] Confirm the YC demo URL still 307-redirects to the frozen release and is unaffected.

## 6. Rollback

- **Fast:** in Vercel, promote the previous alpha deployment (instant rollback). Its build has no auth, so it serves the pre-S2 app.
- **Code:** revert the S2 merge commit on `main` through a PR, which auto-deploys alpha without auth.
- **Config:** remove the alpha origin from the Supabase redirect allow list if the rollback is lasting. Env vars may stay: they're unused without S2.
- After any rollback, recheck the YC demo redirect and record what happened.
