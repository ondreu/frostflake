#!/usr/bin/env bash
# Placement gate in scripts/run_heavy.sh: the checkout target/ goes on the
# Data disk by default, and on /var/home only when the Data disk cannot hold
# floor + one estimated job while /var/home keeps floor + job free.
# Host-independent: a fake df in PATH reports FAKE_DATA_FREE_GB /
# FAKE_HOME_FREE_GB per filesystem, PKM_HEAVY_NO_SCOPE=1 skips systemd-run,
# and lock slots go to a temp dir. Must fail on a run_heavy.sh without the
# placement logic (the Data-at-floor case would refuse instead of placing).
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
run_heavy="$root/scripts/run_heavy.sh"

tmp=$(mktemp -d)
# A real target/ may already exist (CI runs the floor test first, which
# leaves one): move it aside and restore it on exit, else CARGO_TARGET_DIR
# stays unset and the symlink case never runs.
had_target=0
if [ -e "$root/target" ] || [ -L "$root/target" ]; then
  had_target=1
  mv "$root/target" "$tmp/saved-target"
fi
cleanup() {
  rm -rf "$tmp"
  rm -f "$root/target"
  if [ "$had_target" = 1 ]; then mv "$tmp/saved-target" "$root/target" 2>/dev/null || true; fi
}
trap cleanup EXIT
mkdir -p "$tmp/data" "$tmp/home" "$tmp/locks" "$tmp/fakebin"

cat > "$tmp/fakebin/df" <<'EOF'
#!/usr/bin/env bash
path="${@: -1}"
case "$path" in
  *"$FAKE_DATA_MARKER"*) gb=${FAKE_DATA_FREE_GB:-999} ;;
  *) gb=${FAKE_HOME_FREE_GB:-999} ;;
esac
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
printf 'fakefs 1000000000 0 %s 0%% %s\n' "$(( gb * 1048576 ))" "$path"
EOF
chmod +x "$tmp/fakebin/df"

# run_heavy.sh resolves the Data root from FROSTFLAKE_DATA_ROOT; mark that
# path so the fake df can tell the two filesystems apart.
data_root="$tmp/data"
home_cache="$tmp/home/.cache/iris-frostflake/target"

run_case() {
  # $1 label, then env assignments are read from the caller's variables.
  rm -f "$root/target"
  env -i PATH="$tmp/fakebin:$PATH" HOME="$tmp/home" \
    FAKE_DATA_MARKER="$data_root" \
    FAKE_DATA_FREE_GB="${FAKE_DATA_FREE_GB:-999}" \
    FAKE_HOME_FREE_GB="${FAKE_HOME_FREE_GB:-999}" \
    PKM_HEAVY_NO_SCOPE=1 \
    HEAVY_LOCK_DIR="$tmp/locks" \
    HEAVY_MAX_LOAD=999999 \
    PKM_HEAVY_PAUSE_MARKERS="$tmp/no-marker" \
    PKM_HEAVY_MIN_HOME_GB="${PKM_HEAVY_MIN_HOME_GB:-5}" \
    PKM_HEAVY_MIN_DATA_GB="${PKM_HEAVY_MIN_DATA_GB:-30}" \
    PKM_HEAVY_JOB_EST_GB="${PKM_HEAVY_JOB_EST_GB:-8}" \
    PKM_HEAVY_HOME_CACHE_ROOT="$home_cache" \
    FROSTFLAKE_DATA_ROOT="$data_root" \
    "$run_heavy" -- bash -c 'echo "CTD=${CARGO_TARGET_DIR:-unset}"; echo "RESOLVED=$(readlink -f "${CARGO_TARGET_DIR:-/nonexistent}" 2>/dev/null)"' 2>&1
}

fail=0
check() {
  local label=$1 want_code=$2 want_substr=$3 out code
  out=$(run_case); code=$?
  if [ "$code" -ne "$want_code" ]; then
    echo "FAIL $label: expected exit $want_code, got $code (out: $out)"; fail=1; return
  fi
  if [ -n "$want_substr" ] && ! printf '%s' "$out" | grep -qF "$want_substr"; then
    echo "FAIL $label: output lacks '$want_substr' (out: $out)"; fail=1; return
  fi
  echo "OK $label: exit $code"
}

# 1. Data has room (floor 30 + job 8 = 38 needed) -> target on the Data disk.
FAKE_DATA_FREE_GB=100; FAKE_HOME_FREE_GB=100
check data-room 0 "CTD=$root/target"
out=$(run_case); code=$?
if [ "$code" -ne 0 ] || ! printf '%s' "$out" | grep -q "RESOLVED=$data_root/target/"; then
  echo "FAIL data-room-target: Data target not selected (code=$code out: $out)"; fail=1
else
  echo "OK data-room-target: target under Data root"
fi

# 2. Data at its floor (30 < 38) but /var/home has floor + job (13+) -> home.
FAKE_DATA_FREE_GB=30; FAKE_HOME_FREE_GB=100
check home-fallback 0 "CTD=$root/target"
out=$(run_case); code=$?
if [ "$code" -ne 0 ] || ! printf '%s' "$out" | grep -q "RESOLVED=$home_cache/"; then
  echo "FAIL home-fallback-target: /var/home cache target not selected (code=$code out: $out)"; fail=1
else
  echo "OK home-fallback-target: target under /var/home cache"
fi

# 3. Both low: Data at floor and /var/home below floor + job -> refuse (75).
FAKE_DATA_FREE_GB=30; FAKE_HOME_FREE_GB=10
check both-low 75 "refused"

# 4. Existing /var/home floor still blocks even when the Data disk has room.
FAKE_DATA_FREE_GB=100; FAKE_HOME_FREE_GB=4
check home-floor 75 "/var/home"

exit "$fail"
