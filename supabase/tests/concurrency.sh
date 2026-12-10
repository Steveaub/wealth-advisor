#!/usr/bin/env bash
# Real concurrent sessions against the local Supabase database (#77). pgTAP runs in one
# transaction, so it cannot show what happens when two connections race; this script holds one
# session's write open while a second session tries to act, then checks the committed outcome.
# Local stack only (`npx supabase db start`); one fictional user, removed afterwards.
set -euo pipefail

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_wealth-advisor}"
USER_ID='44444444-4444-4444-8444-444444444444'
DOC_A='{"schemaVersion":1,"mode":"demo","note":"A"}'
DOC_B='{"schemaVersion":1,"mode":"demo","note":"B"}'
failures=0

sql() { docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
# A server session: the same role the application server uses.
server() { printf 'set role service_role;\n%s\n' "$1" | sql; }
# Milliseconds since the epoch, to show the second session really waited for the first.
now_ms() { date +%s%3N; }
waited() {
  if [ $(( $(now_ms) - $1 )) -ge 1000 ]; then echo "ok - $2 (it waited for the first session)"
  else echo "not ok - $2 (it did not overlap the first session)"; failures=$((failures + 1)); fi
}
check() {
  if [ "$2" = "$3" ]; then echo "ok - $1"; else echo "not ok - $1 (expected '$3', got '$2')"; failures=$((failures + 1)); fi
}
cleanup() { sql -c "delete from auth.users where id = '$USER_ID';" >/dev/null; }
trap cleanup EXIT

cleanup
sql -c "insert into auth.users (id, email, aud, role)
        values ('$USER_ID', 'concurrency@example.test', 'authenticated', 'authenticated');" >/dev/null

# 1. Two ensures at once: the first holds its new row uncommitted; the second waits for it,
#    creates nothing and returns the same profile.
server "begin; select generation from public.ensure_financial_profile('$USER_ID'); select pg_sleep(2); commit;" \
  | sed -n 1p >/tmp/ensure_a &
sleep 0.5
t0=$(now_ms)
ensure_b=$(server "select generation from public.ensure_financial_profile('$USER_ID');")
waited "$t0" 'the second ensure'
wait
check 'concurrent ensures return the same generation' "$ensure_b" "$(cat /tmp/ensure_a)"
check 'concurrent ensures create exactly one profile' \
  "$(sql -c "select count(*) from public.financial_profiles where user_id = '$USER_ID';")" '1'
gen=$ensure_b

# 2. Two saves from the same version: the second waits on the first's row lock, then re-checks
#    the revision against the committed row and is refused.
server "begin; select public.save_financial_profile('$USER_ID', '$gen', 1, '$DOC_A'); select pg_sleep(2); commit;" \
  | sed -n 1p >/tmp/save_a &
sleep 0.5
t0=$(now_ms)
save_b=$(server "select coalesce(public.save_financial_profile('$USER_ID', '$gen', 1, '$DOC_B')::text, 'null');")
waited "$t0" 'the second save'
wait
check 'the first concurrent save wins' "$(cat /tmp/save_a)" '2'
check 'the second concurrent save from the same version is refused' "$save_b" 'null'
check 'only the winning document is stored' \
  "$(sql -c "select state->>'note' from public.financial_profiles where user_id = '$USER_ID';")" 'A'

# 3. A reset in progress and a save from before it: the save waits, then finds the generation
#    rotated and is refused, so the cleared data never comes back.
server "begin; select revision from public.reset_financial_profile('$USER_ID', '$gen'); select pg_sleep(2); commit;" \
  | sed -n 1p >/tmp/reset_a &
sleep 0.5
t0=$(now_ms)
stale=$(server "select coalesce(public.save_financial_profile('$USER_ID', '$gen', 2, '$DOC_B')::text, 'null');")
waited "$t0" 'the racing save'
wait
check 'the reset commits' "$(cat /tmp/reset_a)" '3'
check 'a save racing the reset from the old generation is refused' "$stale" 'null'
check 'the profile stays empty after the race' \
  "$(sql -c "select (state->'ledger') = '[]'::jsonb and state->>'note' is null from public.financial_profiles where user_id = '$USER_ID';")" 't'
check 'the generation rotated' \
  "$(sql -c "select generation <> '$gen' from public.financial_profiles where user_id = '$USER_ID';")" 't'

# 4. Two resets from the same generation: exactly one succeeds.
gen=$(sql -c "select generation from public.financial_profiles where user_id = '$USER_ID';")
server "begin; select count(*) from public.reset_financial_profile('$USER_ID', '$gen'); select pg_sleep(2); commit;" \
  | sed -n 1p >/tmp/reset_1 &
sleep 0.5
t0=$(now_ms)
reset_2=$(server "select count(*) from public.reset_financial_profile('$USER_ID', '$gen');")
waited "$t0" 'the second reset'
wait
check 'the first of two concurrent resets succeeds' "$(cat /tmp/reset_1)" '1'
check 'the second reset from the same generation is refused' "$reset_2" '0'

rm -f /tmp/ensure_a /tmp/save_a /tmp/reset_a /tmp/reset_1
if [ "$failures" -ne 0 ]; then echo "$failures concurrency check(s) failed"; exit 1; fi
echo 'all concurrency checks passed'
