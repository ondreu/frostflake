#!/usr/bin/env bash
# Counted loop over scripts/web_offline.mjs (both stores, Chromium).
# Usage: scripts/web_offline_loop.sh [--runs N] [--label NAME] [--out FILE]
# Each iteration runs the real harness; a failing iteration records the last
# "web offline <store>" line and the error text so the store is not guessed.
set -uo pipefail
cd "$(dirname "$0")/.."
runs=30
label=loop
out=/tmp/web_offline-loop.jsonl
while [[ $# -gt 0 ]]; do
  case "$1" in
    --runs) runs="$2"; shift 2 ;;
    --label) label="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
: > "$out"
passed=0
failed=0
for ((i = 1; i <= runs; i += 1)); do
  log="/tmp/web-offline-${label}-${i}.log"
  result=pass
  if node scripts/web_offline.mjs > "$log" 2>&1; then
    passed=$((passed + 1))
    echo "{\"iteration\":$i,\"result\":\"pass\"}" >> "$out"
  else
    result=fail
    failed=$((failed + 1))
    last_store=$(grep -o 'web offline [a-z]*' "$log" | tail -1 || true)
    error=$(grep -E 'Timeout|AssertionError|Error:' "$log" | tail -1 || true)
    printf '{"iteration":%d,"result":"fail","last_store":"%s","error":"%s"}\n' \
      "$i" "$last_store" "${error//\"/\'}" >> "$out"
  fi
  printf '%s %d/%d: %s\n' "$label" "$i" "$runs" "$result"
done
printf '{"label":"%s","runs":%d,"passed":%d,"failed":%d}\n' "$label" "$runs" "$passed" "$failed"
