#!/usr/bin/env bash
# Counted loop of the twoTabsMerge reload scenario (Chromium).
# Usage: scripts/web_drafts_twotabs_loop.sh [--runs N] [--store opfs|indexeddb] [--label NAME]
set -uo pipefail
cd "$(dirname "$0")/.."
runs=30
store=opfs
label=loop
while [[ $# -gt 0 ]]; do
  case "$1" in
    --runs) runs="$2"; shift 2 ;;
    --store) store="$2"; shift 2 ;;
    --label) label="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
out="/tmp/twotabs-${label}-${store}.jsonl"
: > "$out"
passed=0
failed=0
for ((i = 1; i <= runs; i += 1)); do
  log="/tmp/twotabs-${label}-${store}-${i}.log"
  result=pass
  if node scripts/web_drafts.mjs --two-tabs-only --store "$store" > "$log" 2>&1; then
    passed=$((passed + 1))
    echo "{\"iteration\":$i,\"result\":\"pass\"}" >> "$out"
  else
    result=fail
    failed=$((failed + 1))
    last=$(grep -E 'RELOAD_DIAG|Timeout|AssertionError|Error:' "$log" | tail -1 || true)
    printf '{"iteration":%d,"result":"fail","last":"%s"}\n' "$i" "${last//\"/\'}" >> "$out"
  fi
  printf '%s %s %d/%d: %s\n' "$label" "$store" "$i" "$runs" "$result"
done
printf '{"label":"%s","store":"%s","runs":%d,"passed":%d,"failed":%d}\n' "$label" "$store" "$runs" "$passed" "$failed"
