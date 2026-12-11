#!/usr/bin/env bash
# Run a command inside the Bazzite desktop rig container
# (localhost/pkm-a2-rig:1, Fedora 44 + WebKitGTK devel + Xvfb +
# WebKitWebDriver), with this checkout mounted at /repo and its Data-disk
# target mounted at /repo/target.
#
# The host lacks glib-2.0.pc, so scripts/desktop_checks.sh cannot build
# pkm-desktop on the host; it runs here. run_heavy.sh's flock slots,
# load check, disk floors and systemd memory scope do NOT work inside
# the container, so run_heavy.sh on the HOST must wrap this script:
#
#   scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh scripts/desktop_checks.sh
#
# That applies the slot lock, load check, disk floors and memory scope
# to the podman process on the host. Never start the rig container
# outside run_heavy.sh.
#
# Env overrides: PKM_RIG_IMAGE (default localhost/pkm-a2-rig:1),
# PKM_RIG_TOOLS (default ~/pkm-a2-tools, holds tauri-driver),
# PKM_RIG_CARGO / PKM_RIG_RUSTUP ((default ~/.cargo / ~/.rustup).
# FROSTFLAKE_DATA_ROOT / CARGO_TARGET_DIR from run_heavy.sh locate the
# Data-disk target; without them the checkout's own target/ is used.
set -euo pipefail

[[ $# -gt 0 ]] || { echo "desktop_rig: no command given" >&2; exit 2; }
repo=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
image=${PKM_RIG_IMAGE:-localhost/pkm-a2-rig:1}
tools=${PKM_RIG_TOOLS:-$HOME/pkm-a2-tools}
cargo_home=${PKM_RIG_CARGO:-$HOME/.cargo}
rustup_home=${PKM_RIG_RUSTUP:-$HOME/.rustup}

# Data-disk target for this checkout, as run_heavy.sh sets it up: a
# per-checkout dir under $FROSTFLAKE_DATA_ROOT/target/<name>-<hash>.
# Mounting it at /repo/target keeps ~20 GB of build output off /var/home
# and lets Cargo reuse it across runs.
target_host=
if [[ -n ${CARGO_TARGET_DIR:-} ]]; then
  target_host=$CARGO_TARGET_DIR
elif [[ -n ${FROSTFLAKE_DATA_ROOT:-} ]]; then
  name="$(basename "$repo")-$(printf '%s' "$repo" | sha256sum | cut -c1-12)"
  target_host="$FROSTFLAKE_DATA_ROOT/target/$name"
fi

podman_args=(
  run --rm --security-opt label=disable --userns=keep-id
)
podman_args+=(
  -v "$repo:/repo"
  -v "$HOME/.cargo:/cargo"
  -v "$HOME/.rustup:/rustup:ro"
  -v "$tools:/tools:ro"
)
if [[ -n $target_host ]]; then
  mkdir -p "$target_host"
  podman_args+=(-v "$target_host:/repo/target")
fi
podman_args+=(
  -e HOME=/repo
  -e XDG_CACHE_HOME=/repo/.cache
  -e XDG_CONFIG_HOME=/repo/.config
  -e CARGO_HOME=/cargo
  -e RUSTUP_HOME=/rustup
  -e PATH=/rustup/toolchains/1.100.1-x86_64-unknown-linux-gnu/bin:/cargo/bin:/tools/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  -e NODE_PATH=/tools/node_modules
  -e NODE_OPTIONS=--max-old-space-size=4096
  -e PKM_TEST_KEYRING_DIR=/tmp/iris-pk-keyring
  -e CARGO_PROFILE_DEV_DEBUG=0
  -e CARGO_PROFILE_TEST_DEBUG=0
  -e CARGO_INCREMENTAL=0
  -e CARGO_TARGET_DIR=/repo/target
  "$image"
  bash -c 'rm -f /tmp/.X97-lock /tmp/.X11-unix/X97; cd /repo && exec bash "$@"' _ "$@"
)

exec podman "${podman_args[@]}"
