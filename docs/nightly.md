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

## Manual run

Maintainers can dispatch the workflow with `gh workflow run nightly.yml --ref
main`. For a test, dispatch on a branch with `force=true`, `release_tag=
nightly-test` and `draft=true`; delete the test release and tag afterwards.
