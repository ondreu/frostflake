# Android smoke + bug hunt — 2026-12-12 (iris/android-smoke, from origin/main 4fa1ae75)

Exploratory run on the Bazzite desktop emulator: `pkm_test` AVD
(`system-images;android-35;google_apis;x86_64`, API 35, 1080x2340 @440dpi,
1536 MB / 2 cores), app `cz.frostflake.desktop` (minSdk 24, targetSdk 37).

Build (all inside `scripts/run_heavy.sh --exclusive --wait` on Bazzite):
`npm ci`, `npm run build`, `tauri android init --ci`, icon copy,
`android_share_intent.sh`, `android_open_intent.sh`,
`android_secret_store.sh`, then
`npx tauri android build --debug --target x86_64 --apk`.
First build (origin/main 4fa1ae75): APK 345 MB, sha256
`99b0f3b9...e181a`, BUILD-OK. Rebuilt after the AND-01 fix (commit
3d306ea4): BUILD-OK again, same path. The emulator job ran only via
`run_heavy.sh --exclusive --wait`; a queued exclusive job prints nothing
until it starts, and on 2026-12-12 the two slots were held for long
stretches by other tasks (a cargo-fuzz loop held one slot across many
600 s targets), so waits of 10-50 min were normal and not a hang.

Synthetic vault only: vault `Smoke` created through the welcome screen,
seeded over adb (`Smoke-note.md` BOM+CRLF with MARKER, two `#task`
checkboxes, one plain checklist item; `Second-note.md`; seeded
`Daily/2026-12-11.md`).

![Phone home, light theme](assets/android-home-light.png)
![Phone home, dark theme](assets/android-home-dark.png)
![Seeded note open in Preview](assets/android-note-open.png)

## AND-01 — First-run vault creation always fails on Android [fixed, high]

Reproduction (clean install, emulator): launch the app, tap
"Create a vault", keep the default profile, type a name, tap
"Create vault".

Expected: the vault is created and seeded, the phone shell opens.

Actual: the create form stays open with the bare alert
`Permission denied (os error 13)`. Reproduced identically on three
fresh installs (runs 5, 6, 7 on 2026-12-12). Direct invoke evidence:
`create_vault` rejects with
`{"kind":"failed","code":"permission_denied","message":"Permission denied (os error 13)"}`.
On device after a failed create: `vaults/Smoke2/.frostflake/` exists but
is empty, and a profile JSON was written — i.e. `prepare_new` and the
profile save succeeded, then seeding failed on its first file
(`.frostflake/types.json`). No bytes of user data are lost (nothing was
created yet), but Android first-run is completely blocked; every new
Android user hits this.

Root cause: `Vault::seed` committed each seeded file with
`cap_tempfile` anonymous staging + `hard_link` (linkat), and Android's
SELinux policy denies `link` for app-data files (EACCES). The normal
save path was already fixed for this (`staging.rs` module note: named
staging + rename on Android), but seed — and two other create-a-file
paths — kept the linkat commit:

- `crates/pkm-vault-fs/src/seed.rs` (`write_seed_file`)
- `crates/pkm-vault-fs/src/objects.rs` (`create_base`)
- `crates/pkm-vault-fs/src/batch.rs` (batch create; Windows-only named
  path, `#[cfg(not(windows))]` fell through to hard_link on Android)

Fix (commit 3d306ea4): one helper,
`staging::StagedFile::commit_created(directory, destination, stage, bytes)`,
used by all three paths: named staging + no-replace rename where
`use_named()` (Android, Windows, or forced in tests), anonymous
hard-link elsewhere. Sync semantics unchanged (file sync before commit,
directory sync after).

Tests: `staging::tests::commit_created_under_named_staging_creates_and_refuses_existing`
(new; creates under forced named staging, refuses an existing name with
AlreadyExists, leaves no staging files) plus the existing
`named_staging_saves_and_cleans_up_like_android`. Host runs on Bazzite
via `run_heavy.sh --wait`: staging 6/6 ok, seed integration 5/5 ok
(STAGING_RC=0, SEED_RC=0). The failing-first evidence is the emulator
itself: permission_denied on 4fa1ae75, successful create after the fix
(see Verification).

Severity: high. Blocks all Android first-run use; data-safe (fails
before any user bytes exist), which kept it from being critical.

## AND-02 — Seeded/replacement draft is React-state only [fixed, medium — 2026-12-14]

The Source-view replacement draft (`form.replacement textarea`,
`editor.tsx:145` `useState`) is not persisted anywhere. The in-session
checks in this run were inconclusive because the harness never got a
draft prepared (see AND-03), so the background/rotate/kill outcomes for
the replacement draft itself are NOT verified here. The app's own smoke
script (`scripts/android_smoke.sh`, draft scenario) asserts the same
property and the skill notes record it as a known gap: after a process
restart the draft is empty. The rich (Preview) editor by contrast saves
on `visibilitychange` hidden + `beforeunload` (`rich-editor.tsx:2411`)
and autosaves 700 ms after the last edit, so backgrounding there flushes;
killing the process inside the 700 ms window can still lose the last
keystrokes (bounded, documented).
Suggested fix (not applied): persist the replacement draft keyed by
note path + revision in app-private storage, restore on reopen,
invalidate on conflict. Severity medium (annoyance, no corruption;
warning dialog exists when switching notes with a draft).

## AND-03 — Phone search did not surface the seeded note to the automation [not applicable, low — harness]

Harness steps "open-note", "rich-edit" and "prepare-replacement" timed
out waiting for a `.mobile-search-hit` containing "Smoke-note" after
filling the phone search field with the React native-setter technique.
Later steps (after rotation/kill reloads) show the note open, so the
note was opened through another path (explorer/list) — search itself
was not proven broken for a human. Two candidate causes, neither
confirmed: (a) synthetic files placed via adb after vault creation are
not in the search index until a rescan/reload, (b) the synthetic input
event does not trigger the debounced search the way a real IME does.
Needs a focused retest with a human-paced search before calling it a
product bug. Severity low (automation caveat until proven otherwise).

## AND-04 — Settings/Sync and dock steps need Home navigation first [not applicable, low — harness]

The sync-screen and dock-tasks/daily harness steps ran while a note was
open: the phone dock is not rendered in note view (`dock: []` in the
probe) and the Settings gear lives on Home, so `SETTINGS-OPEN` and
`DOCK-TASKS-CLICK` returned false. This is a harness sequencing issue,
not an app bug: after the theme step returned to Home, the dock showed
[Home, Inbox 1, Tasks 3, Daily, Agent] with correct badges. The
Settings -> Sync setup screens were therefore NOT exercised in this
run; they remain covered by `references/android-smoke.md` flows.
Severity low (coverage gap, reported honestly rather than passed).

## Areas covered and verified on the fixed build

- Create vault through the welcome screen: PASS after AND-01 fix
  (verdict "shell", phone shell, dock badges). Direct
  `create_vault("Smoke2")` invoke also succeeds post-fix.
- Conflict: external edit while open, then save attempt — on-device
  bytes preserved exactly (`CONFLICT bytes-preserved= True`, matching
  sha256 prefixes). The seeded note's BOM+CRLF survived the whole run
  byte-identical where no edit was applied (238 bytes before and after
  the rich-edit attempt; RICH-BYTES same=True).
- Open note (Preview): PASS (see screenshot; checkboxes, #task chip and
  due date render; self-link renders).
- Dark theme: PASS. Setting mode=dark flips `data-theme` to dark;
  home screenshot legible, no overlap/truncation found in light or dark.
- Tasks badge counts update (Tasks2 -> Tasks3 after reloads); Inbox=1
  reflects the seeded Inbox base. The Tasks/Daily full screens were not
  reached (AND-04) — toggle/daily-create behaviour NOT verified here.
- logcat: no `avc: denied` for the app context and no `linkat` denials
  after the fix. (Pre-fix runs also showed no SELinux denial lines —
  the EACCES surfaced only as the returned io error, which is part of
  AND-01's poor diagnosability.)
- Low-storage behaviour: NOT exercised (emulator userdata 6 GB, probe
  recorded `df` only). The `storage_full` message path exists in
  `errorMessage`; recommend a dedicated run with a filled userdata
  partition. Documented as a gap, not a pass.
- Kill-mid-save / rotate-mid-edit with a live draft: NOT verified
  (blocked by AND-03 sequencing; see AND-02). Rotation and force-stop
  themselves completed without crashes (app relaunched to the phone
  shell each time).

## Verification (fixed SHA 3d306ea4, emulator run 9)

- `cargo test --locked -p pkm-vault-fs --lib -- staging` (Bazzite,
  run_heavy --wait): 6 passed, STAGING_RC=0.
- `cargo test --locked -p pkm-vault-fs --test seed`: 5 passed,
  SEED_RC=0.
- APK rebuild from 3d306ea4: BUILD-OK (345 MB).
- Emulator: CREATE-DIAG verdict "shell" (was
  "alert:Permission denied (os error 13)"), CREATE-VAULT ok with phone
  shell + dock, INVOKE-CREATE Smoke2 ok, THEME-DARK ok,
  CONFLICT bytes-preserved=True, HARNESS-DONE.
- GitHub CI on the final SHA of iris/android-smoke: see the commit
  message / task report for the run id and per-job results (all six
  jobs of check.yml are the gate for this change).

## Cleanup

Emulator stopped (`adb emu kill` via harness trap; verified no
qemu/emulator processes of this task remain), rotation setting restored
by the harness trap, no sleep inhibitor was ever started. Build output (checkout target, generated Android project, screenshots' desktop
copies, bundles, seed files under the task's `iris-frostflake` folders)
deleted after evidence was pulled to the NAS; the shared `pkm_test` AVD
and SDK were kept (pre-existing, not this task's output).

## Re-check on current main (2026-12-14, `iris/open-bugs-android`)

Current main `85d3a28bb6a913c8fed7cb4f39a902292066c0a0`; x86_64 debug APK
built from that exact commit (`main.apk`, SHA-256
`f09b73d8d5afa2038d92622ab2085d63f54150d8afb00972d772cd87b8129229`),
Android 35 x86_64 KVM emulator, synthetic `Smoke` vault only. Every adb
wait in the harness is bounded.

- AND-02: STILL OPEN on main. `scripts/android_smoke.sh` passed vault
  creation, byte preservation, conflict and reload, then the draft step
  failed: after `am force-stop` + `am start` and reopening the note the
  Replacement field was empty (`expected "Restart draft", got ""`).
  Fixed on this branch by routing the Source replacement through the
  shared `packages/ui` draft-store contract into the host draft store
  (IndexedDB on web, app-data JSON on desktop/Android) under a dedicated
  key; it restores only for its own note, revision and range, and is
  cleared by a successful save.
  RED: the three new cases in `packages/ui/tests/draft-store.test.ts`
  failed on `c6e9ff8` (CI run `49255739156`, `check` job, `# fail 3`) and
  locally (`EXIT:1`, "the shared core exposes a source-draft key"); the
  emulator run on `main.apk` ended with `expected "Restart draft", got ""`.
  GREEN: the same suite is 17 passed / 0 failed on the fixed tree, and the
  same emulator harness on the fixed APK (`fix.apk`, SHA-256
  `ccb6214f049f0e4fc2455d5bd4c0cd08d6c7f530c697f996fc0b3e652b818667`)
  reported `{"draftSurvived":true,"expected":"Restart draft"}` followed
  by `smoke passed` (`EXIT:0`).
- AND-03: NOT APPLICABLE as a product bug. With a human-paced, bounded
  search through the phone shell on main, the harness found and opened
  the seeded note; the earlier miss was synthetic-input timing.
- AND-04: NOT APPLICABLE. The dock is shown on the Home/Explorer tab;
  Search, Source and Reload live in the Explorer header and the note's
  More menu. The harness now navigates there instead of assuming a note
  view header.
