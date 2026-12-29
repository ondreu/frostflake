# Updates of installed apps

| App | How it stays up to date |
| --- | --- |
| Linux AppImage | By itself: downloads in the background, then "Update ready" with Restart and Later |
| Windows installer | The same |
| Android APK | Downloads and checks it, then opens the system's installer, which asks |
| Web | By itself, on the next load; the same notice and the same place in Settings |
| Flatpak, `.deb` | Not by itself: from where it was installed. Settings, About says so |
| A build for Google Play | From the store only (`scripts/android_updates.sh` is left out of it) |

Settings, About has "Check for updates", the channel, the switch for automatic
updates and what changed. The code is in `apps/desktop/src-tauri/src/updates.rs`.

## What happens

- The app looks half a minute after the start and then every 6 hours. Offline it
  says nothing, unless somebody asked.
- A download is kept only when its signature is right, names the version that
  the release announces and a package for this kind of computer, and that
  version is newer than the installed one. An older version is never downloaded
  or installed. The names of the packages must therefore keep their ends
  (`-x86_64.AppImage`, `-x86_64-setup.exe`, `-aarch64.apk`).
- **Restart** first saves everything typed. It then waits for saves, imports
  and sync writes; when these do not end in time, nothing is restarted and the
  notice says why. Nor is it while a field holds text that nothing saves (a
  comment, a new task), or while a device is being added or this one joins.
- AppImage: the new file is written beside the old one, flushed and renamed
  over it. Whatever stops that leaves one whole version. Windows: the installer
  runs after the same wait, and not while a second window or an AI app uses
  Frostflake.
- A download that waits is checked again before it is used, also offline.

## Versions

`major.minor.<number of commits>`, for example `0.1.3733`, made by
`scripts/build_version.mjs`. On Android the version code is that number plus
10,000. So **`main`'s history must never be rewritten** to fewer commits:
installed apps would take no build until the count passes theirs.
Builds made by hand keep `0.1.0`.

## Channels

An installed app reads one small file, `latest.json`, from a release with a
fixed name, never from GitHub's "latest" link:

- **Nightly**: the release `nightly`, replaced each night.
- **Beta and stable**: the release `stable`, made by hand (`gh workflow run
  nightly.yml --ref main -f channel=stable`). Nothing is there yet; an app that
  chooses it says that the channel has no version.

Both are built from the same history. Going from Nightly to the other channel
therefore changes nothing until that channel has a newer version.

## The signing key (once, by the owner)

Until this is done, builds are published and update nobody, and Settings says
that new versions are downloaded by hand.

1. On your own computer, in a checkout with `npm ci` run in `apps/desktop`:

   ```bash
   cd apps/desktop && npx tauri signer generate -w ~/frostflake-updates.key
   ```

   Choose a long password when asked, and save it in the password manager.
2. GitHub, Settings, Secrets and variables, Actions, New repository secret:
   `TAURI_SIGNING_PRIVATE_KEY` is the whole text of `~/frostflake-updates.key`;
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is the password.
3. Back up the key file and the password in two places that do not depend on
   GitHub, for example the password manager and an offline drive. GitHub never
   shows a secret again.
4. Put the text of `~/frostflake-updates.key.pub` (one line) into
   `apps/desktop/src-tauri/updates.pub` and commit it. That half is public.
5. After the next nightly, install it once by hand. From then on it updates
   itself. Then delete `~/frostflake-updates.key` from the computer.

**A lost key cannot be replaced**: installed apps accept no other, and
everybody would have to install a new version by hand. **A stolen key** lets
its holder sign versions; they would still need to change the release on
GitHub. Make a new pair, publish it, and tell people to install by hand.

The key is seen by one step of the workflow, which signs finished files. No
build and no pull request has it. The Android APK also needs the same Android
signing key as before, or the phone refuses the new version.

## Checks

- `scripts/desktop_checks.sh --ci-part=update` (in `check.yml`): a real update
  of the AppImage, a wrong signature, a changed file, a cut download, an older
  version, a folder without write access and a full disk.
- `.github/workflows/updates.yml`: the same on Windows and in an Android
  emulator, as far as they apply, when a file of the updater changes.
- `scripts/update_test_builds.sh` builds the two versions for them, with a key
  that is thrown away.
