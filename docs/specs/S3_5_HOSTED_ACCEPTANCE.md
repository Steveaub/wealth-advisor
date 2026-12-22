# S3.5 hosted acceptance plan

Status: **proposed, December 22, 2026.** Nothing below has been run on a hosted project. Goal: verify the S3 persistence work (S3.1–S3.3, accepted locally in S3.4) on the protected preview of `wealth-advisor-dev`, record the evidence in [HOSTED_AUTH_CHECKLIST.md](../HOSTED_AUTH_CHECKLIST.md) §4a, and close the hosted part of #77.

**Out of scope:** production, `release/alpha` and the alpha domain, the YC demos, Phase B (Resend sending domain), account deletion (#91), the legacy-notes choice (S3.3-A), and any external user. Fictional `@example.test` accounts only. #77, #84 and #91 stay open until their own criteria are met.

The work is split into three tracks:

- **A, read-only:** can start now with no approval.
- **B, infrastructure changes:** each needs the founder's approval.
- **C, the acceptance run:** no settings change, fictional data only.

## Already verified (read-only, December 22, 2026)

- **Vercel variables:** the project has exactly three: `APP_ORIGIN`, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. All are Preview-only and scoped to the Git branch `feat/s2-authentication` ("S2 Phase A protected preview only"). There is no `SUPABASE_SECRET_KEY`, no `PROFILE_ROLLBACK_EVIDENCE`, and no Production variable.
- **Preview branch:** `feat/s2-authentication` is at `b49e2ee` (last deployed as a protected Preview, `dpl_C1xM3eHGCwxoPhEYbbsnmk8veDos`). It is an ancestor of `main`, so it can be fast-forwarded to `main` with no merge.
- **`release/alpha`** is at `86f2470` (pre-S2) and is untouched by this plan.
- **Route duration:** `src/app/api/profile/route.ts` exports `maxDuration = 30`. The deployed value is H4, below.

**Recommendation:** run S3.5 on `feat/s2-authentication`. It already has the three variables, its preview origin is already in the Supabase redirect allow list (Phase A), and it builds only a protected Preview. A new branch scope would repeat that setup for no benefit.

## Track A: read-only checks (no approval needed)

Run in the Supabase dashboard (SQL editor or settings pages) for `wealth-advisor-dev`. Every query below only reads. The founder runs them, or ChatGPT if it has dashboard access. This session's network can't reach `*.supabase.co` or the SSO-protected preview.

| #   | Check                              | How                                                                                                                                                                                                                                                                                    | Record                                             |
| --- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A1  | Hosted migration state             | `select version from supabase_migrations.schema_migrations order by 1;` (expected: only `20261206000000`)                                                                                                                                                                              | versions present                                   |
| A2  | **H1**, JWT signing algorithm      | Settings → JWT Keys, or `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json` (`ES256`/`EC` or empty for legacy HS256)                                                                                                                                                     | algorithm                                          |
| A3  | **H2**, PostgREST pool timeout     | Settings → Data API / connection settings. If the value is not shown, record "not exposed" and keep the 10 s assumption with `recheckAfterMs` = 15 s                                                                                                                                   | value                                              |
| A4  | **H3**, replication                | `show synchronous_standby_names;` and `show synchronous_commit;` (expected: empty, and a value with no synchronous standby)                                                                                                                                                            | values                                             |
| A5  | **H3**, other `service_role` users | Dashboard: no Edge Functions, cron jobs, webhooks or integrations use the secret or `service_role` key. Today nothing in the app does.                                                                                                                                                 | list (expected: none)                              |
| A6  | Session limits off                 | Authentication → Sessions: time-box and inactivity timeout both off (S3.2a depends on this)                                                                                                                                                                                            | settings                                           |
| A7  | Auth columns present               | `select table_name, column_name from information_schema.columns where table_schema='auth' and ((table_name='users' and column_name in ('id','deleted_at','banned_until','is_anonymous')) or (table_name='sessions' and column_name in ('id','user_id','not_after')));` (expect 7 rows) | row count                                          |
| A8  | Function owner can lock auth rows  | `select has_table_privilege('postgres','auth.users','UPDATE'), has_table_privilege('postgres','auth.sessions','UPDATE');` (expect `true, true`)                                                                                                                                        | values                                             |
| A9  | Postgres and Auth versions         | Settings → Infrastructure                                                                                                                                                                                                                                                              | versions (the #77 checks repeat after any upgrade) |

**Stop condition:** if A6, A7 or A8 differ from what's expected, stop before Track B and bring it to the founder. S3.2a's session authorization depends on all three.

## Track B: infrastructure changes (founder approval, in this order)

Each step is small and reversible or confined to the dev project. One approval can cover several steps; each must be explicit.

| #   | Change                                                                                                                                                                                                                                                                                                                                                | Who                                                                                      | Why this order                                                                                                                                                  | Undo                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| B1  | Apply the four S3 migrations to `wealth-advisor-dev`, in order: `20261210000000_profile_generation.sql` (S3.1), `20261211000000_profile_session_authorization.sql` (S3.2a), `20261216000000_profile_api_deadline.sql` (S3.2b-1: 2.5 s `statement_timeout` for every `service_role` caller on the project), `20261217000000_profile_document_size.sql` | Founder, or Claude with a linked CLI if the founder provides access (`supabase db push`) | The API needs all four; A5 confirms the deadline affects nothing else                                                                                           | Dev project only; forward-fix migrations; the profile table holds only fictional data |
| B2  | Fast-forward `feat/s2-authentication` to the merged `main` commit (`51b1048` or later)                                                                                                                                                                                                                                                                | Claude (`git push`, fast-forward only), after approval                                   | Builds a protected Preview with the S3 code. Before B3, that Preview should answer `503 profile_unconfigured`: the hosted fail-closed check (T-H2)              | Push the branch back to `b49e2ee` (needs approval to force-push)                      |
| B3  | **H5:** set `SUPABASE_SECRET_KEY`, type Sensitive, target Preview, Git branch `feat/s2-authentication` only; then redeploy that branch                                                                                                                                                                                                                | Founder enters the value; never shared in chat or logs                                   | Enables the profile API on that Preview only                                                                                                                    | Delete the variable and redeploy; rotate the key in Supabase if exposed               |
| B4  | _(optional)_ `PROFILE_ROLLBACK_EVIDENCE=on`, same scope                                                                                                                                                                                                                                                                                               | Founder                                                                                  | Only once H3 (A4, A5 and the B1 probe) is recorded. Until then, every database error on a hosted write is reported as an unknown outcome: safe but less precise | Delete the variable                                                                   |

**After B1, a probe for H3:** in the SQL editor, `set role service_role; select pg_sleep(3);` must fail with `57014` (statement timeout), then `reset role;`. This only reads.

**H4** (read-only, after B2): `vercel inspect <deployment> --json`, or the deployment's Functions tab, shows `maxDuration` 30 for `/api/profile`. ChatGPT has Vercel access.

## Track C: the acceptance run (fictional accounts, no settings change)

Done on the `feat/s2-authentication` preview alias, signed in through Vercel's protection. Registration mail uses the Phase A sender, which is acceptable for founder-only testing.

1. **Fail closed** (between B2 and B3): signed in, the page shows "can't be loaded right now" and nothing is saved.
2. **Milestone journey:** register → confirm → sign in → a conversation with numbers → "All changes saved" → sign out → sign back in → the same plan.
3. **Restore:** reload; and a second browser or device signed in to the same account sees the saved plan.
4. **Two tabs:** edit in both; the second tab shows a conflict, "Show the saved version", then each choice once.
5. **Start fresh:** succeeds within 10 minutes of signing in, and asks for a sign-in after that.
6. **Revocation rows (#77):** local sign-out, sign out everywhere, and a password change each make an open tab's next save stop with "session ended" (`401 session_inactive`). Ban and delete a _fictional_ user in the dashboard, and their open tab is refused too.
7. **Data API denial:** with the publishable key, a direct REST read of `financial_profiles` and calls to the three profile RPCs are refused.
8. **Two accounts in one browser:** each sees only its own plan; nothing financial is in local or session storage (DevTools → Application).

Record each result, with the date and deployment ID, in the checklist. Database fault injection (held locks, lost responses) is not repeated on hosted; the local suites remain that evidence.

## Founder actions, in one place

| #   | Action                                                                                | Kind                         |
| --- | ------------------------------------------------------------------------------------- | ---------------------------- |
| F1  | Approve S3.5 on `feat/s2-authentication` (recommended) or name another Preview branch | Decision                     |
| F2  | Run Track A (about 15 minutes in the dashboard) and share the results (no secrets)    | Read-only                    |
| F3  | Approve B1 (the four migrations), and decide who applies them                         | Approval                     |
| F4  | Approve B2 (fast-forward the preview branch)                                          | Approval                     |
| F5  | Enter the secret key (B3)                                                             | Infrastructure, founder-only |
| F6  | Decide B4 (rollback evidence), after H3                                               | Decision                     |
| F7  | Run, or share access to run, Track C on the protected preview                         | Test run                     |

Claude can then record every result in the checklist and the plan, and open the docs PR that closes the hosted part of #77, with #77 itself left open until the founder closes it.

**Estimated effort:** Track A, about 15 minutes. B1–B3, about 30 minutes, including a redeploy. Track C, about 45 minutes. The approvals F1, F3, F4 and F6 can be given together.
