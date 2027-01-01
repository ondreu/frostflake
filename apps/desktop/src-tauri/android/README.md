# Android sources

Kotlin and resources for the parts of the Android app that run without the
app's page: quick capture with dictation and recording
(`Recording.kt`, which writes into the capture as it goes), the share target, the camera and the
home screen widgets, and what adding a device needs from the system (the camera for the QR
code, the local-network permission of Android 17, whether a VPN is on).
`tauri android init` generates the project under `gen/android` (not
committed); `scripts/android_capture.sh` copies this folder into it and adds
the manifest entries. The Rust halves are `src/captures.rs` and
`src/task_widget.rs`: Kotlin draws and passes on which row was tapped, and every
read and write of a notebook happens in Rust.

`Dictation.kt` and `TaskRows.kt` need no Android: `scripts/android_kotlin_test.sh`
tests them.

`ShellBridge.kt` is the exception: it belongs to the main window. It tells the
page how much of the window the status bar, the gesture bar and the keyboard
cover, and answers for the page's Back (`apps/desktop/src/phone-shell.ts`). It
also opens the system's dialog for the folder of the daily backups;
`BackupFolder.kt` works in that folder for `src/backups.rs`.

`SyncService.kt` keeps the devices in sync while the app is closed, in a process
of its own; `src/background_sync.rs` does the work and decides whose turn it is
(docs/background-sync.md). `scripts/android_background_sync.sh` tries it in an
emulator.

`SharedFiles.kt` lets the user open a folder of the phone as a notebook where it
is, such as an Obsidian vault. The core needs real paths, so the app asks for
"All files access" the first time; `src/shared_files.rs` opens nothing there
without it. Google Play wants this permission declared in the console.

`updates/` is not copied with the rest: `scripts/android_updates.sh` adds it to an
APK that people download themselves, and never to a build for Google Play
(docs/updates.md).
