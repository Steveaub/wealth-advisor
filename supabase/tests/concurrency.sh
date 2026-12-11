#!/usr/bin/env bash
# Real concurrent sessions against the local Supabase database (#77). pgTAP runs in one
# transaction, so it cannot show what happens when two connections race. Each race here:
#   1. a holder session starts a transaction, performs its write and keeps it uncommitted;
#   2. once the holder is ready (seen in pg_stat_activity), a contender session tries to act;
#   3. the holder waits until pg_blocking_pids() shows the contender blocked on the holder's own
#      lock, records that, and only then commits;
#   4. the committed outcome is checked.
# Contention is proven by the lock manager, not by timing. Every wait is bounded. Local stack
# only (`npx supabase db start`); one fictional user, removed afterwards.
set -euo pipefail

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_wealth-advisor}"
USER_ID='44444444-4444-4444-8444-444444444444'
DOC_A='{"schemaVersion":1,"mode":"demo","note":"A"}'
DOC_B='{"schemaVersion":1,"mode":"demo","note":"B"}'
HOLDER=conc_holder
CONTENDER=conc_contender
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
        where application_name in ('$HOLDER', '$CONTENDER');" >/dev/null || true
}
cleanup() {
  local pids
  pids=$(jobs -p)
  [ -n "$pids" ] && kill $pids 2>/dev/null || true
  stop_sessions
  sql "delete from auth.users where id = '$USER_ID';" >/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# Run as the holder after its write: returns once a contender session is blocked by this
# session's locks (checked with pg_blocking_pids on live lock data), or fails after LIMIT_S.
WAIT_FOR_CONTENDER="
do \$\$ /* wait_for_contender */
declare deadline timestamptz := clock_timestamp() + interval '$LIMIT_S seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (
      select 1 from pg_stat_activity a
       where a.application_name = '$CONTENDER'
         and pg_backend_pid() = any (pg_blocking_pids(a.pid)));
    if clock_timestamp() > deadline then
      raise exception 'no contender was blocked by this session within $LIMIT_S seconds';
    end if;
    perform pg_sleep(0.05);
  end loop;
end \$\$;"

# Polls until the condition (a SQL boolean) is true, at most LIMIT_S seconds.
wait_until() {
  local end=$((SECONDS + LIMIT_S))
  while [ "$(sql "select ($2)::text;")" != 'true' ]; do
    if [ "$SECONDS" -ge "$end" ]; then echo "not ok - $1 (timed out)"; failures=$((failures + 1)); return 1; fi
    sleep 0.1
  done
}

# race NAME HOLDER_SQL CONTENDER_SQL: sets HOLD (holder's result), CONT (contender's result)
# and CONTENDED (yes when the holder saw the contender blocked on its lock).
race() {
  local hold="$WORK/$1.hold" cont="$WORK/$1.cont" hold_pid cont_pid
  printf '%s\n' "set statement_timeout = '$((LIMIT_S + 5))s';" 'begin;' 'set role service_role;' \
    "$2" 'reset role;' "$WAIT_FOR_CONTENDER" "select 'contended';" 'commit;' \
    | psql_as "$HOLDER" >"$hold" 2>&1 &
  hold_pid=$!
  if wait_until "$1: the holder is ready" \
    "exists (select 1 from pg_stat_activity where application_name = '$HOLDER'
              and state = 'active' and query like '%wait_for_contender%')"; then
    printf '%s\n' "set lock_timeout = '${LIMIT_S}s';" 'set role service_role;' "$3" \
      | psql_as "$CONTENDER" >"$cont" 2>&1 &
    cont_pid=$!
    wait "$cont_pid" || true
  else
    : >"$cont"
  fi
  wait "$hold_pid" || true
  stop_sessions
  HOLD=$(sed -n 1p "$hold")
  CONT=$(sed -n 1p "$cont")
  if grep -qx contended "$hold"; then CONTENDED=yes; else CONTENDED=no; fi
  check "$1: the contender was blocked by the holder (pg_blocking_pids)" "$CONTENDED" 'yes'
}

stop_sessions
sql "delete from auth.users where id = '$USER_ID';" >/dev/null
sql "insert into auth.users (id, email, aud, role)
     values ('$USER_ID', 'concurrency@example.test', 'authenticated', 'authenticated');" >/dev/null

# 1. Two ensures at once: the holder's new row is uncommitted; the contender waits on it,
#    creates nothing and returns the same profile.
race ensure \
  "select generation from public.ensure_financial_profile('$USER_ID');" \
  "select generation from public.ensure_financial_profile('$USER_ID');"
check 'concurrent ensures return the same generation' "$CONT" "$HOLD"
check 'concurrent ensures create exactly one profile' \
  "$(sql "select count(*) from public.financial_profiles where user_id = '$USER_ID';")" '1'
gen=$(sql "select generation from public.financial_profiles where user_id = '$USER_ID';")

# 2. Two saves from the same version: the contender waits on the holder's row lock, then
#    re-checks the revision against the committed row and is refused.
race save \
  "select public.save_financial_profile('$USER_ID', '$gen', 1, '$DOC_A');" \
  "select coalesce(public.save_financial_profile('$USER_ID', '$gen', 1, '$DOC_B')::text, 'null');"
check 'the first concurrent save wins' "$HOLD" '2'
check 'the second concurrent save from the same version is refused' "$CONT" 'null'
check 'only the winning document is stored' \
  "$(sql "select state->>'note' from public.financial_profiles where user_id = '$USER_ID';")" 'A'

# 3. A reset in progress and a save from before it: the save waits, then finds the generation
#    rotated and is refused, so the cleared data never comes back.
race reset-vs-save \
  "select revision from public.reset_financial_profile('$USER_ID', '$gen');" \
  "select coalesce(public.save_financial_profile('$USER_ID', '$gen', 2, '$DOC_B')::text, 'null');"
check 'the reset commits' "$HOLD" '3'
check 'a save racing the reset from the old generation is refused' "$CONT" 'null'
check 'the profile stays empty after the race' \
  "$(sql "select (state->'ledger') = '[]'::jsonb and state->>'note' is null from public.financial_profiles where user_id = '$USER_ID';")" 't'
check 'the generation rotated' \
  "$(sql "select generation <> '$gen' from public.financial_profiles where user_id = '$USER_ID';")" 't'

# 4. Two resets from the same generation: exactly one succeeds.
gen=$(sql "select generation from public.financial_profiles where user_id = '$USER_ID';")
race reset-vs-reset \
  "select count(*) from public.reset_financial_profile('$USER_ID', '$gen');" \
  "select count(*) from public.reset_financial_profile('$USER_ID', '$gen');"
check 'the first of two concurrent resets succeeds' "$HOLD" '1'
check 'the second reset from the same generation is refused' "$CONT" '0'

if [ "$failures" -ne 0 ]; then echo "$failures concurrency check(s) failed"; exit 1; fi
echo 'all concurrency checks passed'
