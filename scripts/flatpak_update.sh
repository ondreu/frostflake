#!/usr/bin/env bash
# A real update of the installed Flatpak through Flatpak's own portal: from a
# repository on this computer, asked for by the app, and a restart as the new
# version. Everything is thrown away afterwards: its own Flatpak folder, home,
# session bus and signing key.
#
#   scripts/flatpak_update.sh OLD NEW
#
# OLD (version 0.0.901) and NEW (0.0.902) are programs built with
# FROSTFLAKE_VERSION, FROSTFLAKE_CHANNEL=beta, FROSTFLAKE_UPDATE_FIRST=1, a
# FROSTFLAKE_UPDATE_PUBKEY and
# FROSTFLAKE_UPDATE_BASE=http://127.0.0.1:18461, as in update_test_builds.sh.
# Needs the runtime, tauri-driver, WebKitWebDriver and a DISPLAY.
set -euo pipefail
[[ $# -eq 2 ]] || { echo "usage: flatpak_update.sh OLD NEW" >&2; exit 2; }
old=$(realpath "$1") new=$(realpath "$2")
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/ff-flatpak.XXXXXX")
pids=()
finish() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; rm -rf "$work" || true; }
trap finish EXIT
export GNUPGHOME=$work/gpg FLATPAK_USER_DIR=$work/flatpak HOME=$work/home
mkdir -m 700 "$GNUPGHOME" "$work/run"
mkdir -p "$HOME/Documents" "$work/site/flatpak" "$work/site/beta"
gpg --batch --quiet --pinentry-mode loopback --passphrase '' --quick-gen-key 'Check <check@example.invalid>' ed25519 sign never
FLATPAK_SIGN_KEY=$(gpg --list-keys --with-colons | awk -F: '/^fpr/ { print $10; exit }')
gpg --export "$FLATPAK_SIGN_KEY" > "$work/key.gpg"
export FLATPAK_NO_CATALOG=1 FLATPAK_SIGN_KEY FLATPAK_KEY=$work/key.gpg FLATPAK_SITE=http://127.0.0.1:18461/flatpak
unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME

FLATPAK_DATE=2026-01-01T00:00:00Z packaging/flatpak/build.sh "$old" 0.0.901 "$work/901.flatpak" beta >/dev/null & first=$!
FLATPAK_DATE=2026-01-02T00:00:00Z packaging/flatpak/build.sh "$new" 0.0.902 "$work/902.flatpak" beta >/dev/null & second=$!
wait "$first"
wait "$second"
packaging/flatpak/repo.sh "$work/site/flatpak" "$work/901.flatpak" >/dev/null
python3 -m http.server 18461 --bind 127.0.0.1 --directory "$work/site" >/dev/null 2>&1 &
pids+=($!)
sleep 1
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
# The downloaded file has to install as well, and to know where updates are.
flatpak install --user -y --noninteractive "$work/901.flatpak"
origin=$(flatpak info --user --show-origin dev.frostflake.Frostflake)
flatpak remotes --user --columns=name,url | grep -F "$origin" | grep -qF "$FLATPAK_SITE/repo" || { echo "The file names no repository" >&2; exit 1; }
flatpak uninstall --user -y --noninteractive dev.frostflake.Frostflake
flatpak install --user -y --noninteractive --from "$FLATPAK_SITE/frostflake-beta.flatpakref"
# What the owner of the computer answers when the system asks about updates.
export WORK=$work XDG_RUNTIME_DIR=$work/run DISPLAY=${DISPLAY:?needs a display}
unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS
# The new version arrives while the old one runs.
publish() { mv "$work/site/flatpak" "$work/before"; mkdir "$work/site/flatpak"; packaging/flatpak/repo.sh "$work/site/flatpak" "$work/902.flatpak" >/dev/null; }
export -f publish
export work
dbus-run-session -- bash -c '
  unset LD_LIBRARY_PATH
  set -euo pipefail
  flatpak permission-set flatpak updates dev.frostflake.Frostflake yes
  tauri-driver --port 4474 --native-port 4475 >/dev/null 2>&1 &
  driver=$!
  trap "kill $driver 2>/dev/null || true; flatpak kill dev.frostflake.Frostflake 2>/dev/null || true" EXIT
  sleep 1
  node scripts/flatpak_update.mjs "$WORK"'
