#!/usr/bin/env bash
# Checks the pause-marker / disk-floor gate in scripts/run_heavy.sh.
# Host-independent: PKM_HEAVY_NO_SCOPE=1 skips systemd-run, floors are forced
# via env, and lock slots go to a temp dir. Must fail on a run_heavy.sh
# without the floor gate.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
run_heavy="$root/scripts/run_heavy.sh"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
marker="$tmp/pause.marker"
lock_dir="$tmp/locks"
mkdir -p "$lock_dir"

common_env() {
  env -i PATH="$PATH" HOME="$HOME" \
    PKM_HEAVY_NO_SCOPE=1 \
    HEAVY_LOCK_DIR="$lock_dir" \
    HEAVY_MAX_LOAD=999999 \
    PKM_HEAVY_PAUSE_MARKERS="$marker" \
    FROSTFLAKE_DATA_ROOT="$tmp/data" \
    "$@"
}

fail=0
mkdir -p "$tmp/data"

# 1. Pause marker present -> exit 75 naming the marker.
: > "$marker"
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=0 \
  "$run_heavy" -- true 2>&1); code=$?
if [ "$code" -ne 75 ]; then
  echo "FAIL marker: expected exit 75, got $code (out: $out)"; fail=1
elif ! printf '%s' "$out" | grep -q "pause marker"; then
  echo "FAIL marker: message lacks 'pause marker' (out: $out)"; fail=1
else
  echo "OK marker: exit 75: $out"
fi

# 2. Home floor absurdly high -> exit 75 naming the home free space.
rm -f "$marker"
out=$(common_env PKM_HEAVY_MIN_HOME_GB=999999 PKM_HEAVY_MIN_DATA_GB=0 \
  "$run_heavy" -- true 2>&1); code=$?
if [ "$code" -ne 75 ]; then
  echo "FAIL home-floor: expected exit 75, got $code (out: $out)"; fail=1
elif ! printf '%s' "$out" | grep -q "/var/home"; then
  echo "FAIL home-floor: message lacks '/var/home' (out: $out)"; fail=1
else
  echo "OK home-floor: exit 75: $out"
fi

# 3. Data floor absurdly high while home holds only its bare floor -> exit 75
# naming the Data disk (placement: Data cannot hold floor + job and /var/home
# cannot hold floor + job either, so refuse as before).
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=999999 \
  PKM_HEAVY_JOB_EST_GB=999999 \
  "$run_heavy" -- true 2>&1); code=$?
if [ "$code" -ne 75 ]; then
  echo "FAIL data-floor: expected exit 75, got $code (out: $out)"; fail=1
elif ! printf '%s' "$out" | grep -q "Data disk"; then
  echo "FAIL data-floor: message lacks 'Data disk' (out: $out)"; fail=1
else
  echo "OK data-floor: exit 75: $out"
fi

# 4. No marker, floors at 0 -> the job runs, exit 0.
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=0 \
  "$run_heavy" -- true 2>&1); code=$?
if [ "$code" -ne 0 ]; then
  echo "FAIL clear: expected exit 0, got $code (out: $out)"; fail=1
else
  echo "OK clear: exit 0"
fi


# 5. Pinned Playwright env: only when the folder exists, caller wins.
pw="$tmp/data/tools/node-playwright"
mkdir -p "$pw/node_modules/playwright" "$pw/browsers"
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=0 \
  PKM_NODE_PLAYWRIGHT_DIR="$pw" \
  "$run_heavy" -- bash -c 'echo "NP=$NODE_PATH"; echo "PB=$PLAYWRIGHT_BROWSERS_PATH"' 2>&1); code=$?
if [ "$code" -ne 0 ]; then
  echo "FAIL playwright-env: expected exit 0, got $code (out: $out)"; fail=1
elif ! printf '%s' "$out" | grep -q "NP=$pw/node_modules"; then
  echo "FAIL playwright-env: NODE_PATH lacks the tools folder (out: $out)"; fail=1
elif ! printf '%s' "$out" | grep -q "PB=$pw/browsers"; then
  echo "FAIL playwright-env: PLAYWRIGHT_BROWSERS_PATH lacks the tools folder (out: $out)"; fail=1
else
  echo "OK playwright-env: NODE_PATH and PLAYWRIGHT_BROWSERS_PATH exported"
fi

# 6. Caller-set PLAYWRIGHT_BROWSERS_PATH wins; missing folder disables both.
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=0 \
  PKM_NODE_PLAYWRIGHT_DIR="$pw" PLAYWRIGHT_BROWSERS_PATH=/caller/browsers \
  "$run_heavy" -- bash -c 'echo "PB=$PLAYWRIGHT_BROWSERS_PATH"' 2>&1); code=$?
if [ "$code" -ne 0 ] || ! printf '%s' "$out" | grep -q "PB=/caller/browsers"; then
  echo "FAIL playwright-caller-wins: got $code (out: $out)"; fail=1
else
  echo "OK playwright-caller-wins: caller PLAYWRIGHT_BROWSERS_PATH kept"
fi
rm -rf "$pw/node_modules/playwright"
out=$(common_env PKM_HEAVY_MIN_HOME_GB=0 PKM_HEAVY_MIN_DATA_GB=0 \
  PKM_NODE_PLAYWRIGHT_DIR="$pw" \
  "$run_heavy" -- bash -c 'echo "NP=${NODE_PATH:-unset}"; echo "PB=${PLAYWRIGHT_BROWSERS_PATH:-unset}"' 2>&1); code=$?
if [ "$code" -ne 0 ] || printf '%s' "$out" | grep -q "NP=$pw"; then
  echo "FAIL playwright-absent: env leaked without the folder (out: $out)"; fail=1
else
  echo "OK playwright-absent: no env exported without the folder"
fi

exit "$fail"
