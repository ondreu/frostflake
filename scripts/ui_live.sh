#!/usr/bin/env bash
# Live UI refinement servers: the Vite dev server for apps/web on 5173 and the
# offline design draft in docs/design/examples on 5174.
#
# Long-running: it holds a heavy slot. Start it with
#   scripts/run_heavy.sh --wait -- scripts/ui_live.sh
# and the session MUST stop it when the refinement session ends (Ctrl-C or
# SIGTERM). It stops both servers itself on either signal.
set -euo pipefail

cd "$(dirname "$0")/.."
root=$PWD
export NODE_OPTIONS=--max-old-space-size=4096

# Vite serves the TypeScript/CSS sources directly, so CSS and TSX edits need
# no build step. The app also imports generated WASM glue and fetches the
# WASM binaries; a fresh checkout has neither. Build them only when they are
# missing or older than the Rust sources they are made from.
artifacts=(
  apps/web/public/pkm_web.wasm
  apps/web/public/pkm_mermaid.wasm
  apps/web/public/pkm_hearth.wasm
  apps/web/public/pkm_sheets.wasm
  apps/web/public/pkm_tables.wasm
  apps/web/public/pkm_attachments.wasm
  apps/web/public/pkm_import.wasm
  apps/web/src/generated
)
rust_sources=(crates Cargo.toml Cargo.lock)
stale=0

for artifact in "${artifacts[@]}"; do
  if [[ ! -e "$artifact" ]]; then
    echo "ui_live: $artifact is missing"
    stale=1
    break
  fi
done

if [[ $stale -eq 0 ]]; then
  for artifact in "${artifacts[@]}"; do
    if find "${rust_sources[@]}" -type f \
        \( -name '*.rs' -o -name 'Cargo.toml' -o -name 'Cargo.lock' \) \
        -newer "$artifact" -print -quit | grep -q .; then
      echo "ui_live: $artifact is older than the Rust sources"
      stale=1
      break
    fi
  done
fi

if [[ $stale -eq 0 ]]; then
  echo "ui_live: WASM artifacts are current; skipping npm run wasm."
else
  echo "ui_live: building WASM artifacts with npm run wasm..."
  npm --prefix apps/web run wasm
fi

if [[ ! -d apps/web/node_modules ]]; then
  echo "ui_live: installing apps/web dependencies..."
  npm --prefix apps/web ci --no-audit --no-fund
fi

lan_ip=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -m1 '^192\.168\.' || true)
if [[ -z "$lan_ip" ]]; then
  lan_ip=$(ip -4 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]; exit}' || true)
fi
[[ -n "$lan_ip" ]] || lan_ip='<lan-ip>'

pids=()
cleanup() {
  trap - INT TERM EXIT
  for pid in "${pids[@]}"; do
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "ui_live: both servers stopped."
}
trap cleanup INT TERM EXIT

(cd "$root/apps/web" && exec npm run dev) &
vite_pid=$!
pids+=("$vite_pid")
(cd "$root/docs/design/examples" && exec python3 -m http.server 5174 --bind 0.0.0.0) &
draft_pid=$!
pids+=("$draft_pid")

echo "ui_live: app   http://$lan_ip:5173/"
echo "ui_live: draft http://$lan_ip:5174/standalone.html"
echo "ui_live: Ctrl-C or SIGTERM stops both servers."

wait -n "${pids[@]}" 2>/dev/null || true
