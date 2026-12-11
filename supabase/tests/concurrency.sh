#!/usr/bin/env bash
# Real concurrent sessions against the local Supabase database (#77, S3.1 and S3.2a). pgTAP runs in
# one transaction, so it cannot show what happens when two connections race. Each race here:
#   1. a holder session starts a transaction, performs its action and keeps it uncommitted;
#   2. once the holder is ready (seen in pg_stat_activity), a contender session acts;
#   3. the holder watches the contender through pg_blocking_pids() on live lock data:
#        block    - wait until the contender is blocked by the holder's own locks, then finish;
#        timeout  - wait until the contender is blocked, then until it has given up, then finish;
#        noblock  - keep the transaction open until the script reports that the contender has
#                   finished (a marker session appears), failing if it was ever blocked;
#   4. the holder commits or rolls back, and the committed outcome is checked.
# Contention is proven by the lock manager, not by timing. Every wait is bounded. Revocations are
# the same row changes Supabase Auth makes (observed in S3.2 discovery; the real Auth server is
# exercised by auth-integration.mjs). Local stack only; fictional users, removed afterwards.
set -euo pipefail

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_wealth-advisor}"
U1='44444444-4444-4444-8444-444444444444' # the account under test
U2='45454545-4545-4545-8545-454545454545' # a different account
S1='c1000000-0000-4000-8000-000000000001' # U1's session used by the operations
S1B='c1000000-0000-4000-8000-000000000002' # U1's second session
S2='c2000000-0000-4000-8000-000000000001' # U2's session
DOC_A='{"schemaVersion":1,"mode":"demo","note":"A"}'
DOC_B='{"schemaVersion":1,"mode":"demo","note":"B"}'
HOLDER=conc_holder
CONTENDER=conc_contender
DONE=conc_contender_done
LIMIT_S=20 # upper bound for any single wait
WORK=$(mktemp -d)
failures=0

psql_as() { # $1 application_name; SQL on stdin
  timeout "$((LIMIT_S + 10))" docker exec -i -e PGAPPNAME="$1" "$CONTAINER" \
    psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt
}
sql() { printf '%s\n' "$1" | psql_as conc_control; }
check() {
  if [ "$2" = "$3" ]; then echo "ok - $1"; else echo "not ok - $1 (expected '$3', got '$2')"; failures=$((failures + 1)); fi
}
stop_sessions() {
  sql "select count(pg_terminate_backend(pid)) from pg_stat_activity
        where application_name in ('$HOLDER', '$CONTENDER', '$DONE');" >/dev/null || true
}
remove_users() { sql "delete from auth.users where id in ('$U1', '$U2');" >/dev/null; }
cleanup() {
  local pids
  pids=$(jobs -p)
  [ -n "$pids" ] && kill $pids 2>/dev/null || true
  stop_sessions
  remove_users || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# Fresh fictional accounts and sessions, no profiles.
fresh() {
  stop_sessions
  remove_users
  sql "insert into auth.users (id, email, aud, role) values
         ('$U1', 'concurrency@example.test', 'authenticated', 'authenticated'),
         ('$U2', 'concurrency-2@example.test', 'authenticated', 'authenticated');
       insert into auth.sessions (id, user_id, created_at, updated_at) values
         ('$S1', '$U1', now(), now()), ('$S1B', '$U1', now(), now()), ('$S2', '$U2', now(), now());" >/dev/null
}
seed() { sql "set role service_role; select status from public.get_financial_profile('$1', '$2');" >/dev/null; }
gen() { sql "select coalesce((select generation::text from public.financial_profiles where user_id = '$1'), 'none');"; }
note() { sql "select coalesce((select coalesce(state->>'note', '(empty)') || '@' || revision from public.financial_profiles where user_id = '$1'), 'none');"; }
session_left() { sql "select count(*) from auth.sessions where id = '$1';"; }
user_left() { sql "select count(*) from auth.users where id = '$1';"; }

# RPC calls as the server, printing 'status:revision'.
rpc_get() { echo "set role service_role; select status || ':' || coalesce(revision::text, '-') from public.get_financial_profile('$1', '$2');"; }
rpc_save() { echo "set role service_role; select status || ':' || coalesce(revision::text, '-') from public.save_financial_profile('$1', '$2', '$3', $4, '$5');"; }
rpc_reset() { echo "set role service_role; select status || ':' || coalesce(revision::text, '-') from public.reset_financial_profile('$1', '$2', '$3');"; }

# Revocations, as Supabase Auth performs them (run as the database owner).
SIGN_OUT="delete from auth.sessions where id = '$S1';"
GLOBAL_SIGN_OUT="delete from auth.sessions where user_id = '$U1';"
BAN="update auth.users set banned_until = now() + interval '1 day' where id = '$U1';"
PASSWORD_CHANGE="update auth.users set encrypted_password = 'changed' where id = '$U1';
delete from auth.sessions where user_id = '$U1';"
DELETE_ACCOUNT="delete from auth.users where id = '$U1';"

# Holder watch loop: see the header. Raises (and so ends the holder without its marker) when the
# expected contention is not observed within LIMIT_S.
watch_sql() { # $1 mode
  cat <<SQL
do \$\$ /* watch_contender */
declare
  deadline timestamptz := clock_timestamp() + interval '$LIMIT_S seconds';
  was_blocked boolean := false;
  is_blocked boolean;
  contender_done boolean;
begin
  loop
    perform pg_stat_clear_snapshot();
    select exists (select 1 from pg_stat_activity a where a.application_name = '$CONTENDER'
                     and pg_backend_pid() = any (pg_blocking_pids(a.pid))),
           exists (select 1 from pg_stat_activity a where a.application_name = '$DONE')
      into is_blocked, contender_done;
    was_blocked := was_blocked or is_blocked;
    if '$1' = 'block' and is_blocked then exit; end if;
    if '$1' = 'timeout' and was_blocked and not is_blocked then exit; end if;
    if '$1' = 'noblock' and was_blocked then raise exception 'the contender was blocked by this session'; end if;
    if '$1' = 'noblock' and contender_done then exit; end if;
    if clock_timestamp() > deadline then raise exception 'expected contention ($1) not observed within $LIMIT_S s'; end if;
    perform pg_sleep(0.02);
  end loop;
end \$\$;
SQL
}

# race NAME MODE END HOLDER_SQL CONTENDER_SQL [CONTENDER_LOCK_TIMEOUT]
# Sets HOLD (holder's first output line), CONT (contender's output, one line) and WATCHED (yes
# when the holder's watch condition was met).
race() {
  local name=$1 mode=$2 end=$3 hold="$WORK/$1.hold" cont="$WORK/$1.cont" hold_pid cont_pid
  local cont_lock_timeout=${6:-${LIMIT_S}s}
  { printf '%s\n' "set statement_timeout = '$((LIMIT_S + 5))s';" 'begin;' "$4" 'reset role;'
    watch_sql "$mode"
    printf '%s\n' "select 'watched';" "$end;"; } | psql_as "$HOLDER" >"$hold" 2>&1 &
  hold_pid=$!
  local deadline=$((SECONDS + LIMIT_S)) ready=no
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ "$(sql "select exists (select 1 from pg_stat_activity where application_name = '$HOLDER'
                   and state = 'active' and query like '%watch_contender%')::text;")" = true ]; then ready=yes; break; fi
    sleep 0.1
  done
  if [ "$ready" = yes ]; then
    printf '%s\n' "set lock_timeout = '$cont_lock_timeout';" "$5" | psql_as "$CONTENDER" >"$cont" 2>&1 &
    cont_pid=$!
    wait "$cont_pid" || true
    # Tell a noblock holder that the contender has finished while it still held its locks.
    [ "$mode" = noblock ] && { echo "select pg_sleep($LIMIT_S);" | psql_as "$DONE" >/dev/null 2>&1 & }
  else
    echo "not ok - $name: the holder never became ready"; failures=$((failures + 1)); : >"$cont"
  fi
  wait "$hold_pid" || true
  stop_sessions
  HOLD=$(grep -vx watched "$hold" | sed -n 1p || true)
  CONT=$(tr '\n' ' ' <"$cont" | sed 's/ *$//')
  if grep -qx watched "$hold"; then WATCHED=yes; else WATCHED=no; fi
  case $mode in
    block) check "$name: the contender was blocked by the holder (pg_blocking_pids)" "$WATCHED" yes ;;
    timeout) check "$name: the contender was blocked by the holder, then gave up" "$WATCHED" yes ;;
    noblock) check "$name: the contender was never blocked by the holder" "$WATCHED" yes ;;
  esac
}

# ---------------------------------------------------------------------------------------------
# S3.1 races, now through the session-bound RPCs.
fresh
race init-vs-init block commit "$(rpc_get "$U1" "$S1")" "$(rpc_get "$U1" "$S1B")"
check 'concurrent initializations both succeed at revision 1' "$HOLD $CONT" 'ok:1 ok:1'
check 'concurrent initializations create exactly one profile' \
  "$(sql "select count(*) from public.financial_profiles where user_id = '$U1';")" '1'
g=$(gen "$U1")

race save-vs-save block commit "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" "$(rpc_save "$U1" "$S1B" "$g" 1 "$DOC_B")"
check 'the first concurrent save wins' "$HOLD" 'ok:2'
check 'the second concurrent save from the same version is a conflict' "$CONT" 'conflict:-'
check 'only the winning document is stored' "$(note "$U1")" 'A@2'

race reset-vs-stale-save block commit "$(rpc_reset "$U1" "$S1" "$g")" "$(rpc_save "$U1" "$S1B" "$g" 2 "$DOC_B")"
check 'the reset commits' "$HOLD" 'ok:3'
check 'a save racing the reset from the old generation is a conflict' "$CONT" 'conflict:-'
check 'the profile stays empty after the race' "$(note "$U1")" '(empty)@3'
check 'the generation rotated' "$([ "$(gen "$U1")" != "$g" ] && echo yes)" 'yes'

g=$(gen "$U1")
race reset-vs-reset block commit "$(rpc_reset "$U1" "$S1" "$g")" "$(rpc_reset "$U1" "$S1B" "$g")"
check 'the first of two concurrent resets succeeds' "$HOLD" 'ok:4'
check 'the second reset from the same generation is a conflict' "$CONT" 'conflict:-'

# ---------------------------------------------------------------------------------------------
# Operation first, revocation second: the revocation waits for the operation's commit.
fresh
race init-then-sign-out block commit "$(rpc_get "$U1" "$S1")" "$SIGN_OUT"
check 'initialization committed before the sign-out' "$HOLD" 'ok:1'
check 'the sign-out then completed' "$(session_left "$S1")" '0'
check 'the next call with the signed-out session is refused' "$(sql "$(rpc_get "$U1" "$S1")")" 'session_inactive:-'

fresh; seed "$U1" "$S1"
race read-then-sign-out block commit "$(rpc_get "$U1" "$S1")" "$SIGN_OUT"
check 'the read committed before the sign-out' "$HOLD" 'ok:1'
check 'the sign-out then completed' "$(session_left "$S1")" '0'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race save-then-global-sign-out block commit "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" "$GLOBAL_SIGN_OUT"
check 'the save committed before the global sign-out' "$HOLD" 'ok:2'
check 'the global sign-out then removed both sessions' "$(sql "select count(*) from auth.sessions where user_id = '$U1';")" '0'
check 'the saved document is the last change' "$(note "$U1")" 'A@2'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race reset-then-sign-out block commit "$(rpc_reset "$U1" "$S1" "$g")" "$SIGN_OUT"
check 'the reset committed before the sign-out' "$HOLD" 'ok:2'
check 'the sign-out then completed' "$(session_left "$S1")" '0'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race save-then-ban block commit "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" "$BAN"
check 'the save committed before the ban' "$HOLD" 'ok:2'
check 'after the ban the session is refused (its row remains)' "$(session_left "$S1") $(sql "$(rpc_get "$U1" "$S1")")" '1 session_inactive:-'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race reset-then-password-change block commit "$(rpc_reset "$U1" "$S1" "$g")" "$PASSWORD_CHANGE"
check 'the reset committed before the password change' "$HOLD" 'ok:2'
check 'the password change then ended every session' "$(sql "select count(*) from auth.sessions where user_id = '$U1';")" '0'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race save-then-account-deletion block commit "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" "$DELETE_ACCOUNT"
check 'the save committed before the account deletion' "$HOLD" 'ok:2'
check 'the deletion then removed the account and its profile' "$(user_left "$U1") $(note "$U1")" '0 none'

# ---------------------------------------------------------------------------------------------
# Revocation first, operation second: the operation waits, then is refused with no change.
fresh
race sign-out-then-init block commit "$SIGN_OUT" "$(rpc_get "$U1" "$S1")"
check 'initialization after a sign-out is refused' "$CONT" 'session_inactive:-'
check 'and creates no profile' "$(note "$U1")" 'none'

fresh; seed "$U1" "$S1"
race sign-out-then-read block commit "$SIGN_OUT" "$(rpc_get "$U1" "$S1")"
check 'a read after a sign-out is refused' "$CONT" 'session_inactive:-'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race sign-out-then-save block commit "$SIGN_OUT" "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")"
check 'a save after a sign-out is refused' "$CONT" 'session_inactive:-'
check 'and changes nothing' "$(note "$U1")" '(empty)@1'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race sign-out-then-reset block commit "$SIGN_OUT" "$(rpc_reset "$U1" "$S1" "$g")"
check 'a reset after a sign-out is refused' "$CONT" 'session_inactive:-'
check 'and keeps the generation' "$(gen "$U1")" "$g"

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race ban-then-save block commit "$BAN" "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")"
check 'a save after a ban is refused' "$CONT" 'session_inactive:-'
check 'and changes nothing' "$(note "$U1")" '(empty)@1'

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race password-change-then-reset block commit "$PASSWORD_CHANGE" "$(rpc_reset "$U1" "$S1" "$g")"
check 'a reset after a password change is refused' "$CONT" 'session_inactive:-'
check 'and keeps the generation' "$(gen "$U1")" "$g"

fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race account-deletion-then-save block commit "$DELETE_ACCOUNT" "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")"
check 'a save after the account deletion is refused' "$CONT" 'session_inactive:-'
check 'and nothing is recreated' "$(note "$U1")" 'none'

# ---------------------------------------------------------------------------------------------
# Bounded waits: the RPC's own lock_timeout (2s) applies even though the contender's session
# allows unlimited waits (lock_timeout 0). The holder keeps the revocation uncommitted until the
# operation has given up, then rolls back, so the session stays valid.
fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race lock-timeout timeout rollback "$SIGN_OUT" "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" 0
check 'the blocked save failed with a lock timeout (55P03), not a result' \
  "$(echo "$CONT" | grep -c 'lock timeout')" '1'
check 'the timed-out save changed nothing' "$(note "$U1")" '(empty)@1'
check 'the rolled-back revocation left the session in place' "$(session_left "$S1")" '1'
check 'the same save succeeds once nothing holds the locks' "$(sql "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")")" 'ok:2'

# Failure cleanup: an operation that rolls back (e.g. the request failed after the call) leaves
# no change, and the revocation it held up proceeds.
fresh; seed "$U1" "$S1"; g=$(gen "$U1")
race rollback-releases block rollback "$(rpc_save "$U1" "$S1" "$g" 1 "$DOC_A")" "$SIGN_OUT"
check 'the rolled-back save is not stored' "$(note "$U1")" '(empty)@1'
check 'the waiting sign-out completed after the rollback' "$(session_left "$S1")" '0'

# Different accounts never wait for each other.
fresh; seed "$U1" "$S1"; seed "$U2" "$S2"
race other-account noblock commit "$(rpc_save "$U1" "$S1" "$(gen "$U1")" 1 "$DOC_A")" \
  "$(rpc_save "$U2" "$S2" "$(gen "$U2")" 1 "$DOC_B")"
check "the other account saved while the first account's save was still open" "$CONT" 'ok:2'
check 'both saves are stored' "$(note "$U1") $(note "$U2")" 'A@2 B@2'

if [ "$failures" -ne 0 ]; then echo "$failures concurrency check(s) failed"; exit 1; fi
echo 'all concurrency checks passed'
