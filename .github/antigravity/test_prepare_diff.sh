#!/usr/bin/env bash
# Regression test for F7: large diffs must truncate explicitly, never abort.
# Run: bash .github/antigravity/test_prepare_diff.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git -C "$tmp" init -q -b main repo
cd "$tmp/repo"
git config user.email t@example.com && git config user.name t
echo base > a.txt && git add a.txt && git commit -qm base
git switch -qc feature
head -c 900000 /dev/zero | tr '\0' 'x' | fold -w 100 > big.txt # ~909 KB of diff
echo small > b.txt
git add . && git commit -qm change
sha=$(git rev-parse HEAD)

fail() { echo "FAIL: $*"; exit 1; }

bash "$here/prepare_diff.sh" "$tmp/repo" main "$sha" "$tmp/out" 400000 > /dev/null || fail "large diff aborted"
grep -q '"truncated": true' "$tmp/out/diff_meta.json" || fail "truncation not recorded"
[ "$(wc -c < "$tmp/out/diff.patch")" -eq 400000 ] || fail "diff not capped at limit"
grep -qx 'b.txt' "$tmp/out/files.txt" || fail "complete file list missing"
echo "ok - large diff truncated explicitly"

bash "$here/prepare_diff.sh" "$tmp/repo" main "$sha" "$tmp/out2" 5000000 > /dev/null || fail "small diff failed"
grep -q '"truncated": false' "$tmp/out2/diff_meta.json" || fail "small diff marked truncated"
echo "ok - small diff kept whole"

bash "$here/prepare_diff.sh" "$tmp/repo" main "$sha" "$tmp/out3" 1 > /dev/null || fail "1-byte cap aborted"
echo "ok - 1-byte cap does not SIGPIPE"
