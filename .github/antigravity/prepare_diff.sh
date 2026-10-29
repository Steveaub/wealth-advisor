#!/usr/bin/env bash
# Writes a bounded review diff plus metadata without pipelines that can SIGPIPE.
# Usage: prepare_diff.sh <repo_dir> <base_ref> <head_sha> <out_dir> [max_bytes]
# Outputs: <out_dir>/diff.patch, files.txt, diff_meta.json {truncated,total_bytes,included_bytes,file_count}
set -euo pipefail

repo=$1 base=$2 head=$3 out=$4 max=${5:-400000}
mkdir -p "$out"

git -C "$repo" -c core.hooksPath=/dev/null diff --no-ext-diff --no-textconv \
  "$base...$head" -- . ':!package-lock.json' > "$out/full.patch"
git -C "$repo" diff --name-only "$base...$head" > "$out/files.txt"

total=$(wc -c < "$out/full.patch")
if (( total > max )); then
  head -c "$max" "$out/full.patch" > "$out/diff.patch" # reads a file: no producer to SIGPIPE
  truncated=true
else
  mv "$out/full.patch" "$out/diff.patch"
  truncated=false
fi
rm -f "$out/full.patch"

included=$(wc -c < "$out/diff.patch")
files=$(wc -l < "$out/files.txt")
printf '{"truncated": %s, "total_bytes": %d, "included_bytes": %d, "file_count": %d}\n' \
  "$truncated" "$total" "$included" "$files" > "$out/diff_meta.json"
cat "$out/diff_meta.json"
