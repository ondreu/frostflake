# Beta and nightly builds

The **beta** is made by hand when a state is good enough for daily use, the
**nightly** every night from the newest code. Both come with the same packages
and [update themselves](updates.md#channels) within their channel.

## The nightly

A `nightly` pre-release is published at 02:17 UTC each night, but only when
`main` has a green `check.yml` run on its head commit and that commit differs
from the one the `nightly` tag points to. Each run replaces the previous
pre-release and tag; asset names carry the seven-character commit hash.

Builds: Linux x86_64 AppImage (and a `.deb` from the same build), an unsigned
Windows NSIS installer, aarch64 and x86_64 Android APKs, our own
[Flatpak](flatpak.md), and the static web app as a zip. Google Play, F-Droid,
macOS and iOS are not part of this yet.
Nightly only builds; the full checks stay in `check.yml`.

Every build has a version that grows (`0.1.<number of commits>`).

## Install

The names below are those of a nightly; a beta has `beta` in its place.

**An app from before December 30, 2026** had another ID (`cz.frostflake.desktop`).
On Android and as a Flatpak the new one is an app of its own: sync or export
first, remove the old one, install the new one. On Windows and as an AppImage or
`.deb` the app takes its data over by itself.

- Linux AppImage: download the `.AppImage`, run `chmod +x
  frostflake-nightly-<sha7>-x86_64.AppImage`, then start it. The `.deb` can be
  installed with `sudo apt install ./frostflake-nightly-<sha7>-x86_64.deb`.
- Windows: run `frostflake-nightly-<sha7>-x86_64-setup.exe`. The installer is
  unsigned, so Windows may show a SmartScreen warning.
- Android: download `frostflake-nightly-<sha7>-aarch64.apk` on the device and
  allow installation from unknown apps for the file manager or browser.
- Flatpak: one command, which also brings the [updates](flatpak.md).
- Web: unzip `frostflake-nightly-<sha7>-web.zip` and serve the folder as static
  files, for example `python3 -m http.server 8080` in the unzipped directory.
  Use `localhost` or HTTPS: browser storage APIs need a secure context.

## Signing and trust

The packages that update themselves are signed with the project's own key
([updates](updates.md)), and the APK with the project's lasting Android key.
They have no publisher's certificate, so Windows warns at the first start. This
is alpha software: keep a backup of your notes.

## Manual run

Maintainers can dispatch the workflow with `gh workflow run nightly.yml --ref
main`. For a test, dispatch on a branch with `force=true`, `release_tag=
nightly-test` and `draft=true`; `channel=beta` makes [a beta](updates.md#channels). Delete a test release and its tag afterwards.
