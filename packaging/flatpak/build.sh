#!/usr/bin/env bash
# Packs a finished build of the desktop app as Frostflake's own .flatpak file.
#
# NOT FOR FLATHUB. Flathub builds from source, on its own servers, from a
# manifest that a person has written (docs/flatpak.md lists what it asks for).
# This script is no such manifest and must not be turned into one.
#
#   packaging/flatpak/build.sh PROGRAM VERSION OUT.flatpak
#
# Needs flatpak, desktop-file-validate and appstreamcli with its compose addon.
# The program must be built against a system no newer than the runtime below;
# the runtime itself is not needed here.
set -euo pipefail
[[ $# -eq 3 ]] || { echo "usage: build.sh PROGRAM VERSION OUT.flatpak" >&2; exit 2; }
program=$(realpath "$1") version=$2 out=$(realpath -m "$3")
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
id=cz.frostflake.desktop
runtime=50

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
# What a software centre shows. The screenshots stay links.
appstreamcli compose --prefix=/ --origin="$id" --result-root="$files" --data-dir="$files/share/app-info/xmls" \
  --icons-dir="$files/share/app-info/icons/flatpak" --components="$id" --no-net "$files" >"$work/compose.log" 2>&1 \
  || { cat "$work/compose.log" >&2; exit 1; }

# Each permission has its reason in docs/flatpak.md. None opens the home
# folder: other folders come in through the system's file dialog.
flatpak build-finish "$app" --command=pkm-desktop \
  --socket=wayland --socket=fallback-x11 --share=ipc --device=dri \
  --socket=pulseaudio \
  --share=network \
  --talk-name=org.freedesktop.secrets \
  --filesystem=xdg-documents/Frostflake:create
flatpak build-export --disable-sandbox "$work/repo" "$app" nightly
mkdir -p "$(dirname "$out")"
# The file says where the runtime comes from, so that one command installs both.
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo "$work/repo" "$out" "$id" nightly
ls -l "$out"
