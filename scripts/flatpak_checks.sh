#!/usr/bin/env bash
# The installed Flatpak in its real sandbox, on a display and a session bus of
# their own: folders through the system's file dialog and its documents portal,
# keys in a real keyring, links, video, and sync with another device.
# Synthetic vaults only; the app's data folder has to be new.
#
#   flatpak install --user FILE.flatpak
#   scripts/flatpak_checks.sh BINARY_DIR [SHOTS]
#
# BINARY_DIR has pkm-sync-server and pkm-sync-client. Needs tauri-driver,
# WebKitWebDriver, Xvfb, xdotool, gnome-keyring, xdg-desktop-portal-gtk and
# /dev/fuse.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 1 ]] || { echo "usage: flatpak_checks.sh BINARY_DIR [SHOTS]" >&2; exit 2; }
if [[ -z "${PKM_FLATPAK_INSIDE:-}" ]]; then
  # Under the real home: Flatpak has its own idea of /tmp.
  mkdir -p "$HOME/.cache"
  work=$(mktemp -d "$HOME/.cache/flatpak-checks.XXXXXX")
  Xvfb :96 -screen 0 1280x900x24 >/dev/null 2>&1 &
  xvfb=$!
  # The sandbox knows the portal's folders only by this path.
  run=/run/user/$(id -u)
  [[ -w "$run" && ! -e "$run/doc" ]] || { echo "needs a $run of its own, without a running portal" >&2; exit 1; }
  trap 'kill $xvfb 2>/dev/null || true; fusermount3 -uz "$run/doc" 2>/dev/null || true; rmdir "$run/doc" 2>/dev/null || true; rm -rf "$work" || true' EXIT
  sleep 1
  mkdir -p "$work/home/Documents" "$work/home/.local/share/applications" "$work/home/.config"
  # A browser that writes down what it was asked to open.
  printf '#!/bin/sh\necho "$1" >> "%s/opened"\n' "$work" > "$work/browser"
  chmod 755 "$work/browser"
  printf '[Desktop Entry]\nType=Application\nName=Check\nExec=%s/browser %%u\nMimeType=x-scheme-handler/https;x-scheme-handler/http;text/html;application/pdf;\n' \
    "$work" > "$work/home/.local/share/applications/check.desktop"
  printf '[Default Applications]\nx-scheme-handler/https=check.desktop\nx-scheme-handler/http=check.desktop\napplication/pdf=check.desktop\n' > "$work/home/.config/mimeapps.list"
  # As on a computer in another language.
  mkdir "$work/home/Dokumenty"
  printf 'XDG_DOCUMENTS_DIR="$HOME/Dokumenty"\n' > "$work/home/.config/user-dirs.dirs"
  # Installed for the user who runs this, found from the new home.
  export FLATPAK_USER_DIR=${FLATPAK_USER_DIR:-$HOME/.local/share/flatpak}
  env -u WAYLAND_DISPLAY DISPLAY=:96 HOME="$work/home" XDG_RUNTIME_DIR="$run" XDG_CONFIG_HOME="$work/home/.config" \
    XDG_DATA_HOME="$work/home/.local/share" XDG_CURRENT_DESKTOP=GNOME GTK_USE_PORTAL=0 \
    PKM_FLATPAK_INSIDE="$work" dbus-run-session -- "$0" "$@"
  exit
fi
printf 'synthetic' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
# Ports of its own: another check may be running.
export TAURI_DRIVER_URL=http://127.0.0.1:4454
tauri-driver --port 4454 --native-port 4455 >/dev/null 2>&1 &
driver=$!
trap 'kill $driver 2>/dev/null || true' EXIT
sleep 2
node scripts/flatpak_checks.mjs "$PKM_FLATPAK_INSIDE" "${@:2}"
# The checks of the ordinary app that need the network, links and video. Only
# here the sandbox also gets /tmp, where they keep their vaults.
wide="$PKM_FLATPAK_INSIDE/pkm-desktop"
printf '#!/bin/sh\nexec flatpak run --filesystem=/tmp dev.frostflake.Frostflake "$@"\n' > "$wide"
chmod 755 "$wide"
node scripts/desktop_embeds.mjs "$wide"
node scripts/desktop_sync.mjs "$wide" "$1"
echo "Flatpak checks passed"
