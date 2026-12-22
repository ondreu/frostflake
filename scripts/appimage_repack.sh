#!/usr/bin/env bash
# Make a built AppImage smaller in place without changing what the app loads.
#
#   scripts/appimage_repack.sh APPIMAGE
#
# Takes out usr/lib/girepository-1.0: descriptions of the GTK libraries for
# Python and JavaScript programs. Frostflake and WebKitGTK are compiled against
# the libraries themselves, and the package holds no libgirepository that could
# read them. Then packs the rest at zstd's highest level in 256K blocks. 1M
# blocks save 5 MB more but start about 0.3 s slower
# (docs/perf/2026-12-22-download-size.md). The runtime at the front of the file is kept as it is.
set -euo pipefail

appimage=$(realpath "${1:?APPIMAGE}")
chmod +x "$appimage"
tmp=$(mktemp -d "$(dirname "$appimage")/.repack.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

offset=$("$appimage" --appimage-offset)
head -c "$offset" "$appimage" > "$tmp/new"
(cd "$tmp" && "$appimage" --appimage-extract >/dev/null)
root="$tmp/squashfs-root"
if find "$root" -name 'libgirepository*' | grep -q .; then
  echo "appimage_repack: the package now reads typelibs; keep usr/lib/girepository-1.0" >&2
  exit 1
fi
rm -rf "$root/usr/lib/girepository-1.0"
mksquashfs "$root" "$tmp/fs" -root-owned -noappend -no-progress -comp zstd -Xcompression-level 22 -b 256K >/dev/null
cat "$tmp/fs" >> "$tmp/new"
chmod +x "$tmp/new"
# It must still be a readable AppImage before it replaces the built one.
(mkdir "$tmp/check" && cd "$tmp/check" && "$tmp/new" --appimage-extract AppRun >/dev/null && test -s squashfs-root/AppRun)
echo "appimage_repack: $(stat -c %s "$appimage") -> $(stat -c %s "$tmp/new") bytes"
mv "$tmp/new" "$appimage"
