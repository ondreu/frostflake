#!/usr/bin/env bash
# Packs a finished build of the desktop app as Frostflake's own .flatpak file.
#
# NOT FOR FLATHUB. Flathub builds from source, on its own servers, from a
# manifest that a person has written (docs/flatpak.md lists what it asks for).
# This script is no such manifest and must not be turned into one.
#
#   packaging/flatpak/build.sh PROGRAM VERSION OUT.flatpak [CHANNEL]
#
# CHANNEL (nightly) is the branch it updates from, in the repository that
# repo.sh makes. With FLATPAK_SIGN_KEY (the fingerprint of the key in GNUPGHOME)
# the file is signed and names that repository, so an app installed from it gets
# updates too. Without, it installs and stays as it is: Flatpak refuses a file
# that names a key and is not signed with it.
#
# FLATPAK_HELPER is pkm-mcp, the program for the user's own agents.
#
# Needs flatpak, desktop-file-validate and appstreamcli with its compose addon.
# The program must be built against a system no newer than the runtime below;
# the runtime itself is not needed here.
set -euo pipefail
[[ $# -eq 3 || $# -eq 4 ]] || { echo "usage: build.sh PROGRAM VERSION OUT.flatpak [CHANNEL]" >&2; exit 2; }
program=$(realpath "$1") version=$2 out=$(realpath -m "$3") channel=${4:-nightly}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
id=dev.frostflake.Frostflake
source "$here/site.sh"
# Another one only for a build of one's own, made against a newer system.
runtime=${FLATPAK_RUNTIME:-50}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
app=$work/app files=$work/app/files
# What `flatpak build-init` writes; it would ask for the whole SDK first.
mkdir -p "$files" "$app/var"
cat > "$app/metadata" <<EOF
[Application]
name=$id
runtime=org.gnome.Platform/x86_64/$runtime
sdk=org.gnome.Sdk/x86_64/$runtime
EOF

install -Dm755 "$program" "$files/bin/pkm-desktop"
# Runs outside the sandbox (docs/flatpak.md), so it must need nothing of the
# runtime: a build for x86_64-unknown-linux-musl. Without it messages in the
# chat start no agent, and the app says so.
if [[ -n "${FLATPAK_HELPER:-}" ]]; then install -Dm755 "$FLATPAK_HELPER" "$files/bin/pkm-mcp"; fi
install -Dm644 "$here/$id.desktop" -t "$files/share/applications"
install -Dm644 "$root/LICENSE" -t "$files/share/licenses/$id"
install -Dm644 "$root/assets/brand/frostflake.svg" "$files/share/icons/hicolor/scalable/apps/$id.svg"
install -Dm644 "$root/assets/brand/frostflake-symbolic.svg" "$files/share/icons/hicolor/symbolic/apps/$id-symbolic.svg"
icons=$root/apps/desktop/src-tauri/icons
for size in 32 64 128; do install -Dm644 "$icons/${size}x$size.png" "$files/share/icons/hicolor/${size}x$size/apps/$id.png"; done
install -Dm644 "$icons/128x128@2x.png" "$files/share/icons/hicolor/256x256/apps/$id.png"
install -Dm644 "$icons/icon.png" "$files/share/icons/hicolor/512x512/apps/$id.png"
install -d "$files/share/metainfo"
sed "s/@VERSION@/$version/; s/@DATE@/$(date -u +%F)/" "$here/$id.metainfo.xml" > "$files/share/metainfo/$id.metainfo.xml"
desktop-file-validate "$files/share/applications/$id.desktop"
appstreamcli validate --no-net "$files/share/metainfo/$id.metainfo.xml"
# What a software centre shows. The screenshots stay links. Only the check of an
# update does without (FLATPAK_NO_CATALOG).
if [[ -z "${FLATPAK_NO_CATALOG:-}" ]]; then
  appstreamcli compose --prefix=/ --origin="$id" --result-root="$files" --data-dir="$files/share/app-info/xmls" \
    --icons-dir="$files/share/app-info/icons/flatpak" --components="$id" --no-net "$files" >"$work/compose.log" 2>&1 \
    || { cat "$work/compose.log" >&2; exit 1; }
fi

# Each permission has its reason in docs/flatpak.md. None opens the home
# folder: other folders come in through the system's file dialog.
flatpak build-finish "$app" --command=pkm-desktop \
  --socket=wayland --socket=fallback-x11 --share=ipc --device=dri \
  --socket=pulseaudio \
  --share=network \
  --talk-name=org.freedesktop.secrets \
  --filesystem=xdg-documents/Frostflake:create
sign=() from=()
if [[ -n "${FLATPAK_SIGN_KEY:-}" ]]; then
  [[ -s "$FLATPAK_KEY" ]] || { echo "build.sh: no public key at $FLATPAK_KEY" >&2; exit 1; }
  sign=(--gpg-sign="$FLATPAK_SIGN_KEY")
  [[ -z "${GNUPGHOME:-}" ]] || sign+=(--gpg-homedir="$GNUPGHOME")
  from=(--repo-url="$FLATPAK_SITE/repo" --gpg-keys="$FLATPAK_KEY")
fi
# Flatpak installs no update that is dated before what is installed. Only a check
# that packs two versions at once has to give the date itself.
flatpak build-export --disable-sandbox ${FLATPAK_DATE:+--timestamp="$FLATPAK_DATE"} "${sign[@]}" "$work/repo" "$app" "$channel"
mkdir -p "$(dirname "$out")"
# The file says where the runtime comes from, so that one command installs both.
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo "${from[@]}" \
  "$work/repo" "$out" "$id" "$channel"
ls -l "$out"
