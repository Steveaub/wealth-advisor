# Hosted authentication rollout plan (S2)

Status: **Phase A Supabase settings applied to the dev project on December 7, 2026, after custom SMTP (§3a), and tested on the protected preview alias. Phase B is blocked by Resend click and open tracking (§3a, §9). The hosted database is still on S1 only: the S3.1 and S3.2a migrations are not applied.** (Originally: Phase A approved in principle December 7, 2026.) Vercel inventory and branch-scoped variables are handled separately (ChatGPT has Vercel access). PR #78 was approved by Codex (final security review) at `8eba104`; after integrating `main` it was reviewed by ChatGPT at `b49e2ee` and merged into `main` on December 16, 2026 (`27b3f57`). Alpha deploys from `release/alpha` and does not have S2 yet (§7). No cloud setting changes until the founder approves each phase below. This plan makes [HOSTED_AUTH_CHECKLIST.md](HOSTED_AUTH_CHECKLIST.md) concrete; the checklist stays the record of evidence.

Out of scope and untouched throughout: YC Demo 2 and Demo 3 (branches, deployments, domains), the three deployment-protection exceptions, firewall v5, hosted OpenAI, live financial providers, custom SMTP, S3 persistence (#77 and active-session verification stay mandatory before S3).

## 1. Current cloud configuration (inspected December 7, 2026, read-only)

### Supabase `wealth-advisor-dev` (`lqgvwkdytwzvntryhnpk`, us-east-1, Free, ACTIVE_HEALTHY)

Source: `supabase config diff` against the repo's `supabase/config.jsonc` (read-only; credentials masked by the API).

| Setting | Cloud now | Repo (local) | Hosted target |
|---|---|---|---|
| Site URL | `http://localhost:3000` | `http://127.0.0.1:3000` | preview origin (phase A), then alpha origin (phase B) |
| Redirect allow list | *empty* | two localhost `/auth/confirm` URLs | exact preview `/auth/confirm` (A), plus alpha `/auth/confirm` (B) |
| Minimum password length | **6** | 12 | **12** |
| Password requirements | none | none | none (app enforces 12–128) |
| Confirm email | on (no difference) | on | on |
| Secure password change | **off** | on | **on** |
| Password-changed notification | **off** | on | **on** |
| Confirm / reset templates | Supabase defaults (subjects "Confirm your email address", "Reset your password"; bodies assumed default `{{ .ConfirmationURL }}`, to confirm in the dashboard) | `supabase/templates/*.html` | repo templates (token in the **fragment**) |
| Email OTP length | 8 | 6 | leave at 8 (links use `token_hash`; length unused) |
| Email send interval | 1 minute | 1 second | leave at 1 minute (stricter) |
| TOTP MFA | enabled (no difference) | enabled | unchanged |
| Email sender | built-in | Mailpit locally | **built-in** (founder-only); custom SMTP deferred |

Differences that must **not** be pushed to the cloud: the local Site URL and localhost redirect URLs, pooler sizes, storage vector settings, SMS confirmations. So the cloud is never updated by a plain `supabase config push` of the repo config.

Built-in email limits: delivers **only to members of the Supabase organization**, and allows a small number of emails per hour (Supabase's default is 2/hour; the exact value isn't readable from the CLI, so confirm it in Authentication → Rate Limits). The verification below budgets emails accordingly.

### Vercel project `wealth-advisor` (team `steve-7f9d`)

| Item | State |
|---|---|
| S2 preview branch alias | `https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app`: deployed at `8eba104` (Vercel bot), **protected**: 302 to Vercel SSO when signed out |
| Alpha (Production; from `main` until December 15, 2026, now from `release/alpha`, see §7) | `https://wealth-advisor-alpha.vercel.app`: public, 200, `Cache-Control: public…`, `X-Vercel-Cache: HIT` (pre-S2 static pages) |
| Deployment protection | Standard Protection; exceptions = YC hostname, yc-release, yc-demo-3 (unchanged; the S2 alias must never be added) |
| Firewall | v5, one rule: YC hostname → 307 → Demo 3 (unchanged) |
| Environment variables | **not yet inventoried:** the Vercel connector is installed but off in this session, and the CLI isn't installed. Needed: names and scopes only (no values) for Production and Preview, confirming `OPENAI_HOSTED_ACCESS_CONFIRMED` is unset in both, and no `NEXT_PUBLIC_SUPABASE_*`, `sb_secret_*`, Plaid or SnapTrade variables exist |
| Logging, observability | **not yet inventoried:** log drains, Observability/tracing, Speed Insights, Web Analytics should all be off (§6) |

## 2. Protected preview domain for hosted testing

Use exactly **`https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app`**, the branch alias. It stays stable across pushes to `feat/s2-authentication`, sits behind Vercel SSO and is not in any protection exception. No new domain is needed.

Test only on this alias. `APP_ORIGIN` is exact, so the per-deployment hash URLs (`wealth-advisor-<hash>-steve-7f9d.vercel.app`) are refused by the Origin check ("That request couldn't be verified"). That is expected and fail-closed.

## 3. Supabase Auth changes

### Phase A (preview testing)

- **Site URL:** `https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app`
- **Redirect URLs** (exact, no wildcards): `https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app/auth/confirm`
- **Minimum password length:** 12. Password requirements: none.
- **Secure password change:** on. **Password-changed notification:** on, subject "Your Wealth Advisor password was changed", body from `supabase/templates/password_changed_notification.html`.
- **Confirm signup template:** subject "Confirm your Wealth Advisor account", body from `supabase/templates/confirmation.html`. The link must be `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&type=email`.
- **Reset password template:** subject "Reset your Wealth Advisor password", body from `supabase/templates/recovery.html`. The link must be `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&type=recovery`.
- Leave unchanged: confirm email (on), signups (on), MFA, OTP length and expiry, send interval, rate limits.

### Phase B (alpha)

- **Redirect URLs:** add `https://wealth-advisor-alpha.vercel.app/auth/confirm`. Keep the preview URL only while preview testing continues, then remove it.
- **Site URL:** `https://wealth-advisor-alpha.vercel.app` (one per project). The app always sends an explicit redirect to its own `/auth/confirm`, so the Site URL is only a fallback.

### How to apply (pick one; see decisions)

1. **Founder in the dashboard:** Authentication → URL Configuration, Sign In / Providers → Email, Emails → Templates. Screenshot before and after.
2. **Claude via the logged-in Supabase CLI:** use a scratch config containing only the keys above. Run `supabase config diff` first, and push only when it lists exactly the intended changes, after founder approval of that diff. The repo config is never pushed as-is.

### Phase A exact diff (prepared December 7, 2026; awaiting approval)

Produced by `supabase config diff --remote=lqgvwkdytwzvntryhnpk` (read-only) from a scratch config that declares only these auth keys. Every other declared value is pinned to its current cloud value, so the diff lists exactly the intended changes and nothing else:

| Setting | Cloud now | After |
|---|---|---|
| `auth.site_url` | `http://localhost:3000` | `https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app` |
| `auth.additional_redirect_urls` | `[]` | `["https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app/auth/confirm"]` |
| `auth.minimum_password_length` | 6 | 12 |
| `auth.email.secure_password_change` | false | true |
| `auth.email.template.confirmation.subject` | "Confirm your email address" | "Confirm your Wealth Advisor account" |
| `auth.email.template.recovery.subject` | "Reset your password" | "Reset your Wealth Advisor password" |
| `auth.email.notification.password_changed.enabled` | false | true |
| `auth.email.notification.password_changed.subject` | "Your password was changed" | "Your Wealth Advisor password was changed" |

Pinned, unchanged: email confirmations on, TOTP MFA enroll/verify on, OTP length 8, send interval 1 minute, SMS confirmations, pooler sizes, storage vector off. Not compared by the CLI and therefore not in the diff: the **email bodies**. The push uploads the three repo templates (`supabase/templates/confirmation.html`, `recovery.html`, `password_changed_notification.html`) in place of the defaults. Their only links are `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&type=email` and `…&type=recovery`, with no other URLs. Verify them in the dashboard after the push.

**Blocked, December 7, 2026:** the approved push was refused by Supabase with HTTP 400 `entitlement_required` (`auth.email_templates`). Free-tier projects using the built-in email provider cannot modify email templates; that needs a custom SMTP provider or a paid plan. The push is atomic: a diff rerun afterwards still shows the same 8 differences, so nothing was applied. Hosted email links cannot work until templates can be set, because the default `{{ .ConfirmationURL }}` links consume the token on GET and are refused by the app by design. **Decided:** custom SMTP through Resend's free plan (§3a), then rerun the same approved push.

Apply, after approval: `supabase config push --remote=lqgvwkdytwzvntryhnpk --workdir <scratch>`. It shows the same diff and asks before writing. Then rerun `config diff` against the scratch config: it must report 0 differences.

Revert (if needed): the same command with a scratch config holding the "Cloud now" column (default templates are restored from the dashboard's "Reset to default").

### 3a. Custom SMTP: Resend free plan (decided December 7, 2026)

Supabase stays on the Free plan and Supabase Auth keeps sending every authentication email. Only its outgoing mail server changes, from Supabase's built-in sender to Resend over SMTP. The app gets no email code, no email SDK and no new variables. The templates and the fragment-based link design are unchanged.

**Feasibility of `onboarding@resend.dev` without a domain** (per Resend's documentation; confirmed only by the first real email):
- Resend's shared test sender delivers **only to the email address that owns the Resend account**. Any other recipient is refused with a 403 ("You can only send testing emails to your own email address").
- That fits founder-only testing if the **Resend account is created with the same address the founder will register on the app**. The fictional second account is created in the Supabase dashboard with auto-confirm, so it never needs an email.
- Consequences:
  - Registering any other address sends nothing, and Supabase reports an email-sending error.
  - The duplicate-registration check must use the founder's own address.
  - External beta onboarding needs a verified sending domain, deferred until then (founder approval required for any domain purchase).
- If Resend refuses the test sender over SMTP even for the owner's address, stop. Hosted email testing then waits for a domain decision; nothing else changes.

**Limits:**
- Resend free: 100 emails per day and 3,000 per month.
- Supabase with custom SMTP: 30 emails per hour by default (Authentication → Rate Limits), kept as is.
- The one-minute minimum interval between emails per user stays as it is.

**Link integrity: RELEASE BLOCKER (found December 7, 2026 in hosted testing):**
- The assumption that the shared sender sends links unmodified was **wrong**. On `onboarding@resend.dev`, Resend applies **click tracking and open tracking**:
  - The HTML button's link is rewritten to `us-east-1.resend-clicks.com/CL0/<the encoded /auth/confirm#token_hash=… link>/…`. The `#` is percent-encoded, so the one-time token reaches Resend's click server and its logs, and Resend reports the email as "clicked".
  - A hidden 1×1 open-tracking image is added, loaded over plain `http`.
  - The **plain-text part is not rewritten**: it carries the exact approved link.
- Tracking is configured per domain. This account has no domains, and no supported way to turn tracking off on the shared sender was found (founder and ChatGPT, December 7).
- What still holds: following the tracked link only reaches the `/auth/confirm` page (a GET changes nothing). The token is consumed only by the same-origin, session-bound POST after a click, and it works once. A scanner or Resend fetching the link cannot sign anyone in.
- **Accepted for founder-only Phase A testing only**, using the plain-text link. Each token that went out is treated as exposed: consumed or superseded during testing.
- **Before Phase B or any external user:** a verified sending domain with **Click tracking and Open tracking both off**, verified on a real email: the HTML `href` must be exactly `https://<host>/auth/confirm#token_hash=…&type=…`, with no tracking host, no redirect wrapper and no tracking image. This needs a domain, and a domain purchase needs founder approval.

**Credential handling:**
- The SMTP password is a Resend API key with **Sending access** only, named for this use (e.g. `supabase-wealth-advisor-dev-smtp`).
- The founder creates it and pastes it directly into Supabase's SMTP password field. It never goes into the repo, Vercel, chat, docs or the CLI config.
- Revoke it in Resend to cut sending off instantly.
- Turn on two-factor authentication for the Resend account: its email logs contain the one-time links until they expire.

**Setup steps (founder, in the dashboards):**
1. Create a free Resend account with the founder's test address, verify that address, and turn on two-factor authentication. No plan upgrade, no domain.
2. Resend → API Keys → Create: name `supabase-wealth-advisor-dev-smtp`, permission **Sending access**. Copy it once.
3. Supabase → `wealth-advisor-dev` → Authentication → Emails → **SMTP Settings** → Enable custom SMTP:

   | Field | Value |
   |---|---|
   | Sender email | `onboarding@resend.dev` |
   | Sender name | `Wealth Advisor` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | the key from step 2 |
   | Minimum interval per user | leave at 60 seconds |

   Save. Do not use Resend's one-click Supabase integration: it expects a verified domain and is unnecessary here.
4. Tell Claude it's saved. Claude reruns the read-only diff (it must show exactly the same 8 changes, and SMTP stays undeclared and untouched), then runs the already-approved push of the scratch config (8 settings plus the three templates), then the post-push checks below.

**Post-push checks (Claude, then founder for the dashboard view):**
- The diff rerun shows 0 differences.
- The repo-config diff shows only the expected local-vs-cloud differences (localhost URLs, pool sizes, storage, OTP length, send interval, SMS).
- The three template bodies in Authentication → Emails match `supabase/templates/*.html`.
- Redirect URLs are exactly the preview `/auth/confirm`.
- Minimum password length is 12, secure password change is on, and the password-changed email is on.
- Email confirmation is on and TOTP MFA is unchanged.
- The YC link still returns one 307 to Demo 3.

**Delivery checks** (after ChatGPT's branch-scoped Vercel variables and redeploy, on the preview alias):
- The founder registers. The email arrives from `onboarding@resend.dev` with the Wealth Advisor subject, and the raw link is exact (above). Opening the link changes nothing; confirming signs in.
- Password recovery: the email arrives, and continuing leads to choosing a new password.
- The new password is saved, and the password-changed email arrives.
- Resend → Emails shows each message as delivered, with no open or click events.
- Supabase Auth logs show no SMTP errors.

## 4. Vercel environment variables

### Phase A: Preview environment, Git branch `feat/s2-authentication` only

| Name | Value | Notes |
|---|---|---|
| `APP_ORIGIN` | `https://wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app` | exact, no trailing slash |
| `SUPABASE_URL` | `https://lqgvwkdytwzvntryhnpk.supabase.co` | |
| `SUPABASE_PUBLISHABLE_KEY` | the project's `sb_publishable_…` key (Supabase → Project Settings → API Keys) | entered by the founder; never pasted into chat or docs |

Then redeploy the branch's latest deployment (`8eba104`) so the variables apply.

### Phase B: Production environment (alpha), before advancing `release/alpha`

Same three names, with `APP_ORIGIN=https://wealth-advisor-alpha.vercel.app`. The pre-S2 build alpha serves ignores them, so they can be set before `release/alpha` advances without effect.

### Never set

- Preview variables for all branches, or Development-scope variables.
- `NEXT_PUBLIC_*` copies of these values.
- Any `sb_secret_…` key.
- `OPENAI_HOSTED_ACCESS_CONFIRMED`, or Plaid or SnapTrade credentials.

## 5. Keeping the YC releases and other deployments unaffected

- **Builds are frozen.** Demo 2 (`9868ce2`) and Demo 3 (`d3a7369`) are existing deployments. Vercel variable changes apply only to new builds, and neither branch is ever redeployed. Their code predates S2 and has no auth code.
- **Scopes cannot match them.** Phase A variables are scoped to the `feat/s2-authentication` branch. Phase B variables are Production-only and apply to builds of the production branch, `release/alpha`, only. Nothing is set for all Preview branches.
- **Supabase only sends links to two exact `/auth/confirm` URLs.** No YC domain can receive a token.
- **No edits to the firewall, protection exceptions or domains.** The S2 alias stays protected.
- **After each phase, check the YC demos:**
  - The YC link returns exactly one 307 to Demo 3.
  - Demo 3 and the yc-release domain each answer 200.
  - Demo 3's ETag is unchanged.

## 6. Hosted verification (phase A, on the preview alias)

**Accounts (decided):**
- The founder's own address, a Supabase organization member, so built-in email delivers. Used for the email-link journeys.
- A second, fictional, manually confirmed account for the two-account and two-session checks: `s2-isolation-b@example.test`. The founder creates it in Supabase → Authentication → Users → Add user → Create new user, with **Auto Confirm User** checked and a password from their password manager. Never sent to chat or docs.
- Keep both for alpha until public registration is closed (§7).

**Email budget:** about 6 emails, all to the founder's address (Resend test-sender restriction, §3a): registration, two recovery links for the superseded check, the password-changed notice, duplicate registration, and a final recovery check. Well within 30 per hour and 100 per day.

1. **Fail closed / sign-in everywhere:**
   - Signed out (past Vercel SSO), every page except `/login`, `/register`, `/forgot-password`, `/check-email`, `/auth/confirm` and `/privacy` redirects to `/login`.
   - `POST /api/advisor` answers 401 with `no-store`.
2. **Registration:**
   - The email arrives, and its link has the token after the `#`.
   - Opening the link shows "Continue from your email" without signing in.
   - **Confirm my email** signs in.
   - Reopening the same link is refused.
3. **Cookies:**
   - Every `sb-lqgvwkdytwzvntryhnpk-auth-token` cookie and chunk is `HttpOnly; Secure; SameSite=Lax; Path=/`.
   - `document.cookie` has no session.
4. **Cache isolation:** signed-in pages and `/api/*` send `Cache-Control: private, no-store` (or `no-store`) and never `X-Vercel-Cache: HIT`. In two browsers with the two accounts, neither ever sees the other's email or plan.
5. **Refresh:** after an hour (or by using the app across the token expiry), the session renews and the cookie attributes are unchanged.
6. **Sign-out:** local, then global (with a second browser), each with the right message. The other browser is refused after its next refresh.
7. **Recovery:**
   - Request a reset.
   - Request a second one, so the first is superseded: the first link is refused, and the second leads to "Choose a new password".
   - Change the password. The password-changed email arrives, the old password is refused, and the new one works.
8. **Duplicate registration:** registering the founder's address again shows the same "Check your email" page. Record what, if anything, Supabase sends.
9. **Two tabs / binding:**
   - A sign-out form rendered for account A and submitted after another tab switched to account B is refused ("You signed in or out in another tab…"), and B stays signed in.
   - A confirmation page opened before a sign-in elsewhere is refused, and the link still works when reopened (use the recovery link here, to save email).
10. **Account switch from a link:** while signed in as the fictional account, continuing the founder's recovery link names the fictional account, switches, and the fictional session is refused after its refresh.
11. **Strict Origin:** replay the confirmation POST (copied from devtools) with `curl`, once without `Origin` and once with a foreign Origin, against a fresh test link. Both are refused, and the link still works in the browser afterwards.
12. **No token or body exposure:**
    - Vercel runtime logs for the run show `/auth/confirm` with no token, and no request bodies, cookies or auth headers. Search for a known `token_hash` fragment and the test password: zero hits.
    - The project has no log drains, tracing/Observability integration, Speed Insights or Web Analytics.
    - Devtools → Network on `/auth/confirm`, `/login`, `/register` and `/reset-password` shows same-origin requests only (the Vercel toolbar on previews is Vercel's own).
    - `/auth/confirm` sends `Referrer-Policy: no-referrer`.
13. **Fail closed on a misconfiguration (optional):** a deployment with `APP_ORIGIN` unset answers 503. Only on a throwaway preview, never on alpha.
14. **YC check** (§5).

Record evidence (screenshots or redacted command output) per item in a PR #78 comment.

## 7. Alpha rollout, release sequence and rollback

**Release-branch architecture (since December 15–16, 2026).** Vercel's Production branch is **`release/alpha`**, not `main` (changed by the founder on December 15). So:

- **`main` is the integration branch.** Every push to `main` builds a **Preview** deployment behind Vercel login protection. It gets no Production variables, and no Preview variables are scoped to `main`, so authentication on `main` previews fails closed (503) by design.
- **Alpha changes only when `release/alpha` moves.** `wealth-advisor-alpha.vercel.app` follows the production branch. `release/alpha` advances only by a **fast-forward** to an approved, CI-green `main` commit, with founder approval for each move. Nothing is committed directly to it.
- **Baseline:** `release/alpha` was created at `86f2470` (the commit alpha served, deployment `dpl_Az5cJH2jCE2vPCF6uitE1N8tnBQw`). PR #78 (S2) merged into `main` on December 16, 2026 as `27b3f57`, which built as a Preview (`dpl_8zQY9SBP6gSZax5qL1ikQ3TRnJWQ`, target Preview); alpha stayed on `dpl_Az5c…`. **S2 is on `main`, not on alpha.**
- The YC demos are unaffected: their domains are tied to their frozen branches and the firewall rule targets their deployment hostname.

Sequence to put S2 on alpha:

1. Phase A done and recorded, PR #78 merged into `main` (done), and the founder approves a rollout window.
2. Set the Phase B Vercel Production variables.
3. Apply the Phase B Supabase redirect URL and Site URL.
4. **Founder approves advancing `release/alpha`** to the approved `main` commit (a fast-forward push). That push builds the Production deployment that alpha serves.
5. On alpha, run §6 items 1–4, 6 and 12, plus a registration or recovery with the founder's address.
6. Run the YC check (§5).
7. Remove the preview redirect URL from Supabase when preview testing ends, and add a note to `docs/AUTH_PERSISTENCE_PLAN.md` that S2 is live on alpha.

**Close public registration (decided):** once the founder's account and the fictional second account exist and §6 item 8 (duplicate registration) has been recorded, turn **Allow new users to sign up** off (`auth.enable_signup=false`). This is a separate small diff, approved like the others. It is project-wide, so it also closes registration on the preview. Existing users keep signing in and using recovery. The registration page then reports a generic failure, which is acceptable for a founder-only alpha; a friendlier "registration closed" page can come with beta onboarding.

**Effect on alpha:** once `release/alpha` advances to a commit with S2, alpha requires sign-in for everything except the six public pages. With built-in email, only Supabase organization members can complete registration.

**Rollback:**

- **Fast:** Vercel → wealth-advisor → Deployments → the last pre-S2 Production deployment → **Instant Rollback**. Alpha serves the pre-auth app immediately. On the free plan, Instant Rollback reaches only the **immediately previous** Production deployment, so roll back before anything else moves `release/alpha`.
- **Code:** pushes to `main` no longer reach alpha, so a lasting rollback needs `release/alpha` itself to change: either fix forward on `main` and fast-forward `release/alpha` to the fix, or (founder approval) force-move `release/alpha` back to the last good commit. Until then, do not push to `release/alpha`.
- **Config:**
  - Supabase: remove the alpha redirect URL if the rollback lasts; leave the other auth settings, which are harmless.
  - Vercel variables can stay, since pre-S2 builds ignore them.
- Revoke test sessions if needed (Supabase → Users → sign out user), and delete the fictional test user.
- After any rollback, rerun the YC check and record what happened.

## 8. Approvals, access and permissions

| Step | Needs | Who / how |
|---|---|---|
| Vercel inventory (variable names/scopes, logging integrations) | read access | founder enables the Vercel connector for Claude, or checks the dashboard |
| Resend account, sending-only API key, Supabase SMTP settings | founder (credential holder) | founder in the Resend and Supabase dashboards (§3a); the key never leaves those two settings pages |
| Phase A Supabase settings | approved (8 settings + 3 templates) | Claude via scratch-config CLI push, after the founder confirms SMTP is saved |
| Phase A Vercel variables and redeploy | **founder approval** | founder in the dashboard. The publishable key is entered by the founder. The Vercel connector's write permissions are unconfirmed (firewall writes already return 403) |
| Hosted verification | Vercel SSO login, founder's inbox | founder. Claude can drive the in-app browser once the founder signs in to Vercel there, but clicking email links stays with the founder |
| Phase B variables, Supabase URLs | **founder approval** | as phase A |
| Merge PR #78 into `main` | **founder approval** | done December 16, 2026 (`27b3f57`); does not affect alpha |
| Advance `release/alpha` (deploys alpha) | **founder approval** per move | fast-forward to an approved `main` commit only |
| Rollback | founder (dashboard) | Instant Rollback, or a revert PR |

## 9. Decisions

Decided (December 7, 2026):
- Phase A approved in principle.
- The S2 preview alias is the hosted test URL.
- Built-in email for founder-only testing; custom SMTP deferred to external beta onboarding.
- A fictional, manually confirmed second test account.
- Public registration closed on alpha once the test accounts exist.
- ChatGPT handles the Vercel inventory and branch-scoped variables.

Open:
1. ~~Final approval of the exact Supabase diff~~ Approved; blocked by the Free-tier template restriction; resolved by custom SMTP via Resend's free plan (§3a). The push reruns after the founder saves the SMTP settings.
2. **Phase B blocker:** a verified sending domain in Resend with click and open tracking both off and verified on a real email (§3a), and Resend added to the privacy disclosures (#70). The shared `resend.dev` sender tracks clicks and opens and cannot be used beyond founder-only testing.
3. A rollout window for phase B and for advancing `release/alpha` (not started).
