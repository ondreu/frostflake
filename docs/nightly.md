# Nightly builds

A `nightly` pre-release is published at 02:17 UTC each night, but only when
`main` has a green `check.yml` run on its head commit and that commit differs
from the one the `nightly` tag points to. Each run replaces the previous
pre-release and tag; asset names carry the seven-character commit hash.

Builds: Linux x86_64 AppImage (and a `.deb` from the same build), an unsigned
Windows NSIS installer, an aarch64 Android APK, and the static web app as a
zip. Flatpak, Google Play, F-Droid, macOS and iOS are not part of this yet.
Nightly only builds; the full checks stay in `check.yml`.

## Install

- Linux AppImage: download the `.AppImage`, run `chmod +x
  frostflake-nightly-<sha7>-x86_64.AppImage`, then start it. The `.deb` can be
  installed with `sudo apt install ./frostflake-nightly-<sha7>-x86_64.deb`.
- Windows: run `frostflake-nightly-<sha7>-x86_64-setup.exe`. The installer is
  unsigned, so Windows may show a SmartScreen warning.
- Android: download `frostflake-nightly-<sha7>-aarch64.apk` on the device and
  allow installation from unknown apps for the file manager or browser.
- Web: unzip `frostflake-nightly-<sha7>-web.zip` and serve the folder as static
  files, for example `python3 -m http.server 8080` in the unzipped directory.
  Use `localhost` or HTTPS: browser storage APIs need a secure context.

## Signing and trust

Desktop and web builds are unsigned. The Android APK is signed with a
dedicated nightly **test** key stored as GitHub secrets, not with a release
key. Its signature will differ from any later release build, so uninstall the
nightly APK before installing a different signing identity. No build here is
for real notes yet; use synthetic vaults only.

## Size

`scripts/size_limits.json` holds a limit for every package and
`scripts/size_limits.mjs` compares the built files with it, so a build that
grows past its limit fails with a table of sizes. The nightly checks every
package; `check.yml` checks the web build and the Linux release binary on every
pull request (`web-build`, `desktop-size`). The limits sit about 8% above the
sizes measured in `docs/perf/2026-12-22-download-size.md`. Raise one only for a
known reason, and write that reason in the commit.

What keeps the packages small, and must stay:

- `[profile.release]` in both workspaces: whole-program optimization, one
  codegen unit, no symbols.
- `scripts/android_packaging.sh`: the APK's library is compressed and stripped.
- `scripts/appimage_repack.sh`: no typelibs, the strongest compression.
- `packages/ui/build/trim-assets.ts`: no Excalidraw translations, unused code
  grammars or old font formats.

## Symbols

The packages hold no symbols. Each run keeps them as its workflow artifacts
`symbols-linux`, `symbols-windows` and `symbols-android`, for as long as GitHub
keeps the run's artifacts. They match only the packages of the same run.

- Linux: put `pkm-desktop.debug` next to the `pkm-desktop` binary and start it
  with `RUST_BACKTRACE=1`; `gdb` finds the file there too.
- Android: `ndk-stack -sym <folder> -dump <logcat file>`, with the folder that
  holds `libpkm_desktop_lib.so.debug` renamed to `libpkm_desktop_lib.so`.
- Windows: put the `.pdb` next to the program.

## Manual run

Maintainers can dispatch the workflow with `gh workflow run nightly.yml --ref
main`. For a test, dispatch on a branch with `force=true`, `release_tag=
nightly-test` and `draft=true`; delete the test release and tag afterwards.
With `publish=false` the run builds and measures every package, keeps them as
workflow artifacts and publishes nothing.
