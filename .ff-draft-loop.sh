#!/usr/bin/env bash
# One build + tauri-driver + draft-restart loop inside the desktop rig.
set -euo pipefail
cd /repo
echo "cargo=$(command -v cargo || echo MISSING) node=$(command -v node || echo MISSING)"
desktop=/repo/target/debug/pkm-desktop
mcp=/repo/target/debug/pkm-mcp
echo "building desktop=$(git rev-parse HEAD)"
npm --prefix apps/desktop run build
cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo build --locked -p pkm-mcp
test -x "$desktop" && test -x "$mcp"
export DISPLAY=:97
Xvfb :97 -screen 0 1280x900x24 >/dev/null 2>&1 &
xvfb=$!
tauri-driver >/dev/null 2>&1 &
driver=$!
trap 'kill "$driver" "$xvfb" 2>/dev/null || true' EXIT
sleep 2
read -r mode runs gap < /repo/.ff-draft-config
echo "loop mode=$mode runs=$runs gap=$gap"
node scripts/desktop_draft_restart_loop.mjs "$desktop" --runs "$runs" --mode "$mode" --gap "$gap"
