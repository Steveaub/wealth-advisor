# S3.5 hosted acceptance plan

Status: **in progress, December 22, 2026.**

- Approved by the founder: F1 (`feat/s2-authentication`), Track A, B1 (all four S3 migrations, on `wealth-advisor-dev` only, once the prerequisite checks pass) and B2. B4 is approved only once valid hosted timeout and rollback evidence exists.
- **Done:** B2. `feat/s2-authentication` was fast-forwarded from `b49e2ee` to `2254987`, deployed as protected Preview `dpl_BbnxjDV9uN6apRFbJZMi82u8bWsB` (READY, no production target), alias `wealth-advisor-git-feat-s2-authentication-steve-7f9d.vercel.app`.
- **Waiting on the founder:** the actions in the last section.

**Goal:** a working protected product where a person can register, sign in, build a financial plan, save it and come back to it reliably, verified on the protected preview of `wealth-advisor-dev`. The evidence goes in [HOSTED_AUTH_CHECKLIST.md](../HOSTED_AUTH_CHECKLIST.md) §4a and closes the hosted part of #77.

**Out of scope:** production, `release/alpha`, the YC demos, Phase B (Resend sending domain), account deletion (#91), the legacy-notes choice (S3.3-A), and any external user. Fictional `@example.test` accounts only. #77, #84 and #91 stay open.

## The probe script

`scripts/s3-5-hosted-check.mjs` runs every database and Data API check, so the founder doesn't run them by hand:

- **Where it runs:** on the founder's machine, which holds the credentials. This session's network can't reach `*.supabase.co`.
- **What it refuses:** any project but `lqgvwkdytwzvntryhnpk`.
- **Secrets:** read only from environment variables, and never printed or put on a command line.
- **Dependencies:** none. It needs only Node and `psql`.
- **Tested end to end against the local stack:** `prereq` 4 of 4, `verify` 33 of 33, deadline probe cancelled at 2,504 ms, and no fictional users left afterwards.

| Phase    | Changes anything?                                             | Covers                                                                                                                        |
| -------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `prereq` | No (reads only)                                               | A1, A4, A5, A7, A8, A9, H1, anonymous Data API denial                                                                         |
| `verify` | Creates, then deletes, fictional users and their profile rows | B1 applied, H3 through the real Data API, the full rollback-evidence allow-list, Data API denial, every revocation path (#77) |

**Environment** (from Supabase → Connect):

- the **Session pooler** connection, as `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`. Not the Transaction pooler, which can't hold the locks the probe needs.
- `HOSTED_SUPABASE_URL=https://lqgvwkdytwzvntryhnpk.supabase.co`
- `HOSTED_PUBLISHABLE_KEY`
- `HOSTED_SECRET_KEY` (`verify` only)

Enter the password and keys in a terminal prompt or a password manager, not in chat:

```bash
read -rs PGPASSWORD && export PGPASSWORD
```

```bash
node scripts/s3-5-hosted-check.mjs prereq
```

Share the output: it contains no secrets, only settings, versions and pass/fail lines.

## Track A: read-only

| #   | Check                                      | How                                                                                                                                          | Pass                                                                                                                                                                  |
| --- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Hosted migration state                     | `prereq`                                                                                                                                     | only `20261206000000` before B1                                                                                                                                       |
| A2  | **H1**, JWT signing algorithm              | `prereq` (public JWKS)                                                                                                                       | recorded: `ES256/EC`, or legacy HS256                                                                                                                                 |
| A3  | **H2**, PostgREST pool acquisition timeout | Dashboard, if it is shown                                                                                                                    | Recorded only if the dashboard shows it. **Otherwise it stays "unverified" and is never recorded as a confirmed hosted setting.** See "If H2 stays unverified" below. |
| A4  | **H3**, replication                        | `prereq`                                                                                                                                     | `synchronous_standby_names` empty                                                                                                                                     |
| A5  | **H3**, other `service_role` users         | `prereq` (role settings, `pg_cron`/`pg_net`) plus the dashboard: no Edge Functions, cron jobs, webhooks or integrations                      | none                                                                                                                                                                  |
| A6  | Session limits off                         | Dashboard: Authentication → Sessions                                                                                                         | time-box and inactivity timeout both off                                                                                                                              |
| A7  | Auth columns S3.2a depends on              | `prereq`                                                                                                                                     | 7 of 7                                                                                                                                                                |
| A8  | Function owner can lock auth rows          | `prereq`                                                                                                                                     | `t`                                                                                                                                                                   |
| A9  | Postgres version                           | `prereq`                                                                                                                                     | recorded                                                                                                                                                              |
| H4  | Route duration on the deployed plan        | `vercel inspect dpl_BbnxjDV9uN6apRFbJZMi82u8bWsB --json` (ChatGPT or the founder; the Vercel API used here doesn't return function settings) | `/api/profile` `maxDuration` 30                                                                                                                                       |

**B1 prerequisites:** A6, A7 and A8 pass, and A5 shows nothing else using `service_role`. If any fails, stop and bring it to the founder.

**If H2 stays unverified.** The profile API assumes PostgREST's default 10 s wait for a free connection, so an unknown save is re-checked after 15 s. If the hosted wait were longer, a re-check could still show "undetermined", and the person would choose whether to save again. That is safe: every save is compare-and-set on generation and revision, so a late commit and a second save can't both apply. The second gets a conflict, and nothing is lost or silently replaced. So an unverified H2 is recorded as "assumed default, unverified" and doesn't block S3.5. It must be recorded before B4, because rollback evidence is only meaningful when the timing assumptions hold.

## Track B: infrastructure changes

| #   | Change                                                                                                                                                                                                                                                                           | Status                                                                                       | Who                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Apply, in order: `20261210000000_profile_generation.sql`, `20261211000000_profile_session_authorization.sql`, `20261216000000_profile_api_deadline.sql` (a 2.5 s `statement_timeout` for every `service_role` caller on the project), `20261217000000_profile_document_size.sql` | Approved, once the prerequisites pass                                                        | Founder, from a checkout of `main`: `npx supabase link --project-ref lqgvwkdytwzvntryhnpk`, then `npx supabase db push`. Confirm the listed migrations are exactly these four before typing `y` |
| B2  | Fast-forward `feat/s2-authentication` to merged `main`                                                                                                                                                                                                                           | **Done** (`2254987`)                                                                         | Claude                                                                                                                                                                                          |
| B3  | Server-only secret key                                                                                                                                                                                                                                                           | Founder enters it, per the steps below                                                       | Founder                                                                                                                                                                                         |
| B4  | `PROFILE_ROLLBACK_EVIDENCE=on`, same scope as B3                                                                                                                                                                                                                                 | Approved only once `verify` passes every H3 and rollback-evidence row **and** H2 is recorded | Founder                                                                                                                                                                                         |

**H3, corrected.** A `SET ROLE` in the SQL editor doesn't prove that the Data API's own connections get the role-level timeout. The `verify` phase tests through the real path instead: the same Data API RPC request, with the same secret key, that the profile route makes.

- Two database sessions hold the account's `auth.users` row for 1.5 s and its profile row for longer. Each wait is under the RPCs' 2 s `lock_timeout`, but together they run past 2.5 s.
- Only the 2.5 s `statement_timeout` on PostgREST's `service_role` connections can stop that call at about 2.5 s with `57014`. Without it, the lock timeout would end it with `55P03` at about 3.5 s.
- The probe also confirms the profile row is unchanged after each of the five allow-listed failure codes.
- No extra function or setting is created for this. If the founder's environment can't run it (for example, no `psql`), any alternative that changes infrastructure, such as a temporary probe function, needs separate approval first.

### B3: entering the secret key (founder only)

1. Supabase → Project Settings → API Keys → **Secret keys**: create one named `vercel-preview-s3`, so it can be revoked on its own. Copy it into the clipboard only.
2. Vercel → project `wealth-advisor` → Settings → Environment Variables → **Add**:
   - Key: `SUPABASE_SECRET_KEY`
   - Value: paste it. Don't add `NEXT_PUBLIC_`, quotes or spaces.
   - Environment: **Preview** only. Untick Production and Development.
   - Git branch: **`feat/s2-authentication`**. Not "all Preview branches".
   - **Sensitive**: on.
   - Comment: `S3.5 protected preview only`.
3. Deployments → the latest `feat/s2-authentication` deployment → **Redeploy**, without the build cache. Variables apply only to new builds.
4. Then ask Claude to re-read the variable inventory (names and scopes only) and confirm that exactly four Preview variables exist on that branch and none on Production.
5. Never paste the key into chat, a ticket or a commit. If it is exposed, delete it in Supabase (step 1) and repeat.

**Undo:** delete the variable and redeploy, then delete the key in Supabase.

## Track C: the product run on the protected preview

Run after `verify` passes, by the founder (signed in to Vercel's protection), with fictional accounts. Before B3 has been redeployed, step 0 applies.

0. **Fail closed** (before B3's redeploy): signed in, the plan shows "can't be loaded right now", and nothing is saved.
1. **Register → confirm → sign in.** The Phase A sender is acceptable for founder-only testing.
2. **Build a plan:** a conversation with numbers, until the plan pane shows a finding. The status reads "All changes saved".
3. **Return:** sign out, sign back in, and the same plan is there. Reload restores it too.
4. **Another device:** a second browser signed in to the same account sees the plan.
5. **Two tabs:** edit in both. The second shows a conflict and "Show the saved version". Try both choices once.
6. **Start fresh:** works within 10 minutes of signing in, and asks for a sign-in after that.
7. **Two accounts in one browser:** each sees only its own plan. DevTools → Application shows nothing financial in local or session storage.

Record each result, with the date and deployment ID, in the checklist. Database fault injection beyond the probe (lost responses, held rows during a browser session) isn't repeated on hosted; the local suites remain that evidence.

## Founder actions, consolidated

| #   | Action                                                                                                       | When                                                              | Time   |
| --- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ------ |
| 1   | Run `prereq` and share its output; check A6 (Sessions page) and A3 (pool timeout, if shown) in the dashboard | Now                                                               | 10 min |
| 2   | H4: `vercel inspect` (or ask ChatGPT)                                                                        | Now                                                               | 2 min  |
| 3   | If action 1 passes, apply B1 (`supabase link`, then `db push`)                                               | After 1                                                           | 10 min |
| 4   | B3: enter the secret key and redeploy (steps above)                                                          | After 3; do Track C step 0 just before the redeploy if convenient | 10 min |
| 5   | Run `verify` and share its output                                                                            | After 4                                                           | 5 min  |
| 6   | Track C, steps 1–7                                                                                           | After 5                                                           | 30 min |
| 7   | B4, only if 5 passes every H3 and rollback row and H2 is recorded                                            | Optional                                                          | 5 min  |

Once actions 1, 5 and 6 come back, Claude records every result in the checklist and the plan, confirms the Vercel variable inventory, and opens the docs PR that closes the hosted part of #77. #77 itself stays open until the founder closes it.
