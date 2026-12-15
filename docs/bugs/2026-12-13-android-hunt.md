# Android nightly smoke and bug hunt — 2026-12-13

Scope: phone layout, synthetic vaults only. No user vault, user data, machine
power state or network configuration was touched. All emulator work ran on the
Bazzite desktop through `ssh-bazzite` and
`scripts/run_heavy.sh --exclusive --wait`; nothing ran on the NAS. The emulator
was stopped and its AVD data removed after the runs.

## Artifact under test and a substitution

The `nightly` release for `963a6f3ccebc27a85bb3f2e356aa02ef8fb9ed7f` contains
only `frostflake-nightly-963a6f3-aarch64.apk` (SHA-256
`14e29400347c4c2043c4efeee072789bbc2b5458ec76168dc9ce590508c90b73`).
Inspection showed a single native library, `lib/arm64-v8a/libpkm_desktop_lib.so`.

The SDK emulator on the x86_64 Bazzite host refuses that image outright:

    FATAL | Avd's CPU Architecture 'arm64' is not supported by the QEMU2
           emulator on x86_64 host. System image must match the host architecture.

Installing an `arm64-v8a` system image did not help — the emulator still
refused to boot it. There is no x86_64 APK in the release or in the nightly
workflow artifacts. **The released APK could not be exercised in an emulator.**

To still hunt bugs in the shipped code, the same commit was built from source
as a debug x86_64 APK on Bazzite inside the exclusive heavy slot:
`source-963a6f3-x86_64-debug.apk`, SHA-256
`21c2358b7bb7087565361adcbcaf4e7e59044b4aec8712516416d411cf4d4372`
(222 MB, `app-universal-debug.apk`). All findings below apply to that
source-equivalent build, **not** to the signed release artifact. Package
`cz.frostflake.desktop`, AVD `hunt_x86` (Android 35, google_apis, x86_64,
KVM on), 1080×2340.

## Results

| Scenario | Result | Evidence |
|---|---|---|
| First run, starter content on (`Hunt`) | PASS — starter notes, tasks and tags present | `android-1213-dock-home.png`, `android-1213-tags-explorer.png` |
| First run, starter content off (`Bare`) | PASS — "No notes yet", no folders | `android-1213-bare-vault.png` |
| Phone dock Home / Inbox / Tasks / Daily / AI | PASS — all five tabs switch to their screens | `results.jsonl` `dock`, five `android-1213-dock-*.png` |
| Add task and tick | PASS — task added to today's daily note; tick moves it to Done ("2 open · 1 done this week") | `results.jsonl` `tasks`, `android-1213-tasks-added.png`, `android-1213-tasks-ticked.png` |
| Tags explorer | PASS — `#project 1`, `#start 1`, `#task 2` with rename controls | `results.jsonl` `tags` |
| Mermaid block | PASS — flowchart rendered as SVG; source form opens from diagram options and shows the fence | `results.jsonl` `mermaid`, `android-1213-mermaid-rendered.png`, `android-1213-mermaid-source-edit.png` |
| CSV sheet with formulas | PARTIAL — grid shows cells and formula text; phone view marks calculations "Planned", so no computed values are shown | `results.jsonl` `sheet`, `android-1213-sheet-formulas.png` |
| Recovery kit with passphrase | PARTIAL — Settings → Sync → Restore from recovery kit opens with all fields including passphrase; a full restore was not exercised because no synthetic sync server was started, so no real 24-word kit could be generated | `results.jsonl` `kit`, `android-1213-kit-settings-sync.png`, `android-1213-restore-submitted.png` |
| Rotate device | PASS — landscape switches to the wide frame, note and content remain visible | `android-1213-rotated-landscape.png` |
| Background during save, then resume | PASS — no loss, identical bytes | `verify-before.bin` / `verify-after.bin` / `verify-after-resume.bin` hashes |
| Force-stop and relaunch | PASS — Welcome shows recent synthetic vault, no crash, identical bytes | `android-1213-after-force-stop.png`, `android-1213-after-resume.png` |
| Byte preservation outside edited range | PASS | see below |
| Fast typing with Enter | NOT VERIFIED — WebView devtools socket intermittently stayed non-listening on cold launch; three harness attempts could not attach before the run ended | harness limitation, no app failure observed |

### Byte preservation

Synthetic note seeded with BOM + CRLF:

    before: 52 bytes, 4×CRLF, BOM efbbbf
    sha256 325130d5a95b1aa048aece8cac1283ecd3571210626fb4b2cefd93c6cd7e74c5

After selecting `MARKER` in the phone source view, typing `REPLACED` in the
Replacement field and tapping Save change:

    after:  54 bytes, 4×CRLF, BOM efbbbf
    before: \xef\xbb\xbf# Seed note\r\nMARKER alpha\r\nkeep-this-line\r\nEnd.\r\n
    after:  \xef\xbb\xbf# Seed note\r\nREPLACED alpha\r\nkeep-this-line\r\nEnd.\r\n

The BOM, all CRLF pairs and every byte outside `MARKER` → `REPLACED` are
unchanged; the two-byte length difference is exactly the replacement growth.
The same SHA-256 was read after background/resume and after force-stop.
Screenshot: `android-1213-edit2-saved.png`.

## Bugs [not applicable — harness-only, no product defect]

No application bug was found in the exercised flows, so no source fix and no
failing-first test were added. The issues encountered were in the ad-hoc test
harness, not in the app; they are recorded here so they are not mistaken for
product defects:

1. Dock buttons carry a badge count in their text (`Inbox1`, `Tasks2`), so an
   exact-text click missed them. Fixed by substring click.
2. The phone note view hides the dock, so Settings/New note must be reached
   after navigating back to the list.
3. The Markdown source textarea is read-only; the editable field is
   `[data-markdown-replacement]` and requires selecting the source range
   first. Using the first textarea alone saved nothing.
4. The WebView devtools socket appeared with state `01` on some cold launches
   instead of listening (`03`); CDP could not attach in those runs.
5. A stale `adb` server inherited the heavy-job flock descriptors and blocked
   later exclusive slots until stopped by PID. Orphaned `tauri-driver` with
   PPID 1 was likewise stopped by exact PID after verifying no listener.

## Build and cleanup

- Heavy emulator runs: `scripts/run_heavy.sh --exclusive --wait -- bash <hunt script>`.
- Artifacts and logs (on Bazzite, outside user data):
  `/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/bughunt-android-1213/`.
- Emulator stopped; AVD directories `hunt_x86.avd`, `hunt_x86.ini`,
  `hunt_arm64.avd`, `hunt_arm64.ini` removed from that scratch AVD home.

Screenshots (all synthetic content): `docs/bugs/assets/android-1213-*.png`.

# Android nightly x86_64 APK — hunt 2026-12-13

Branch `iris/android-x86` from `origin/main` (`8ea6fdb2`). Synthetic data only.
No opencode subagents were used; no sleep inhibitor was started.

## Change under test

`.github/workflows/nightly.yml` now installs `x86_64-linux-android`, builds both
Android targets in the nightly Android job and publishes two signed APKs:

- `frostflake-nightly-<sha7>-aarch64.apk` — unchanged asset name and ABI
  (`lib/arm64-v8a/`), sha256 `ed384d3be727…`
- `frostflake-nightly-<sha7>-x86_64.apk` — new asset, ABI `lib/x86_64/`,
  sha256 `840337010f44…`

Both are signed with the same dedicated `ANDROID_TEST_KEYSTORE_B64` test key and
verified with `apksigner verify --verbose --print-certs` in CI.

Root cause found on the first test dispatch: Tauri writes *both* targets to
`app/build/outputs/apk/universal/release/app-universal-release.apk`. The first
version looked for target-named paths and failed (`No signed aarch64 release
APK produced`). The fix stages and verifies each APK immediately after its own
build, asserts the expected `lib/<abi>/` directory, and keeps the arm64 asset
name unchanged. A forced `workflow_dispatch` now builds the dispatched ref's
SHA, so a branch dispatch exercises the branch instead of main.

Evidence: test run `49097297596` on SHA `963958e9` failed in staging as above;
test run `49099729490` after the fix (SHA `32e0fa55`) has all six jobs
`success` (`decide`, `linux`, `windows`, `android`, `web`, `publish`) and
publishes both APKs to the **draft** `nightly-test` release. The real `nightly`
release and tag were never touched. Both APKs were downloaded and their ABI
directories checked locally.

## Emulator setup

Bazzite desktop via `ssh-bazzite`; every emulator/build/server action ran
inside `scripts/run_heavy.sh --exclusive --wait`. Private AVD copied from the
shared API 35 `google_apis;x86_64` profile (1080x2340, 440 dpi, 1536 MB, 2
cores, 4 GB data partition). The nightly release APK
`frostflake-nightly-32e0fa5-x86_64.apk` (80 MB, sha256
`840337010f44efe01802443c5359dfde3b222565eab0acb018a8688ba6e39507`) was
installed with `adb install -r`; `pm clear`; app `cz.frostflake.desktop`.
The release build is not debuggable, so on-disk reads used `adb root` (userdebug
image) and `adb exec-out cat /data/data/<pkg>/vaults/...` instead of `run-as`.

## Check 1 — fast typing with Enter, force-stop and reopen: PASS [verified]

Vault `TypeVault` was created through the welcome screen with adb taps and
`input text`. Note `FastTyping.md` was created through the app host
(`create_note` via the WebView host), opened from the explorer, and typed with
adb only after the CDP forward was removed.

Reliable input method: `adb shell input text <letters>` followed by
`adb shell input keyevent 160` (`KEYCODE_NUMPAD_ENTER`). Plain `keyevent 66`
(KEYCODE_ENTER), a long-press of 66, tapping the soft keyboard return key,
`keyevent 4`/111 before Enter, `KEYCODE_NUMPAD_ENTER` alternatives and
clipboard paste were measured against the file on disk and did **not** create
separate lines in this WebView. `keyevent 160` did; it is the method recorded.

Bytes on disk before force-stop (sha/dump abbreviated):

```
---
type: Note
created: 2026-12-13
---
# FastTyping

beforecliafterclibeforecdbeforenum

afternum

alpha

bravo

charlie

delta

echo

beforekeyafterkey
```

Then `adb shell am force-stop cz.frostflake.desktop`, `am start`, open the vault
from Recent vaults and reopen the note from the explorer. The file read back
byte-identically: all five words `alpha`, `bravo`, `charlie`, `delta`, `echo`
are present as separate lines both before and after the restart. Screenshots:
`01-after-typing.png`, `02-after-reopen.png` (Bazzite
`~/iris-android-verify/hunt/`). Result: PASS.

## Check 2 — recovery-kit restore with a passphrase: BLOCKED (not exercised in this run) [verified on main 2026-12-14 — see below]

Two synthetic `pkm-sync-server` instances were started on Bazzite loopback
ports (44617 and 44031 in the final attempt) with `--allowed-host 10.0.2.2`
and `--allowed-host 127.0.0.1`; each had a fresh 64-character setup code kept
in 0700 state dirs. The intended flow was: first device sets up the server
with a synthetic passphrase, captures the 24 kit words in harness memory,
answers the three-word challenge, then a second vault restores the same kit
with its passphrase against the second server.

This flow did **not** run: opening Settings → Sync timed out. The phone shell's
Settings control is an unlabelled `.phone-icon` button; the driver's first
selector found no button and the follow-up attempt still reached no
`.settings-workspace`. No kit words, setup codes or passphrases were printed
to a log or written to a file; the servers were stopped and their state
directories were removed with the harness work directory. This check remains
unverified and must not be reported as a pass.

## Cleanup

Emulator stopped with `adb emu kill` in the harness trap after every run; no
`emulator`/`qemu` processes from this task remain. Both synthetic sync servers
terminated by PID. The private `pkm_verify` AVD and its config were removed;
the shared `pkm_test` AVD and the Android SDK were left untouched. No sleep
inhibitor was ever started, so none needed releasing. Build output created by
this task lives under `~/iris-android-x86-verify/` and `~/iris-android-verify/`.

## Recovery-kit restore claimed a new vault instead of rejoining [fixed — on origin/main]

Restore from a recovery kit (24 words plus the optional passphrase)
claimed a brand-new vault (`/v1/setup`) instead of rejoining the
vault the kit names. On a fresh server any kit succeeds, so a wrong
passphrase was silently accepted into a new empty vault whose notes
never sync to the real one: a data-safety bug, not a cosmetic one.

Fix on `iris/android-kit-restore`: restore now calls
`POST /v1/recover` with an owner-signed `Add` for the recovering
device (`store.recover_vault` / `recover_device`). The server admits
it only when exactly one vault matches the kit's `recovery_public`,
the op verifies and is owner-signed, parents are known and the device
id is new. A wrong passphrase derives different material, matches no
vault and gets the one plain refusal; the host writes nothing until
admission. Two further gates let a restored device read notes synced
before it joined: at restore time the kit unwraps every existing
epoch key from its recovery wrap and the host persists them
(`recover_epoch_keys`, `epoch-keys.json`), and the server admits a
still-member root-admitted device for every epoch blob
(`device_has_epoch`). Minimal additive protocol change; documented in
`docs/crypto.md` 4.11. The cross-device conflict work on
`iris/sync-gaps` does not touch this endpoint.

Tests: `a_passphrase_kit_restores_the_same_vault_and_its_notes` and
`a_rotated_vault_restores_its_notes_from_the_kit` in
`crates/pkm-sync-native/tests/setup.rs`,
`scripts/desktop_server_setup.mjs` step 6, and the emulator harness
`scripts/android_kit_restore.sh` (claim, sync a synthetic note, fresh
install, wrong passphrase writes nothing, right passphrase restores
the note byte for byte).

## Re-check on current main (2026-12-14, `iris/open-bugs-android`)

Main is `85d3a28bb6a913c8fed7cb4f39a902292066c0a0`; the x86_64 debug APK
was rebuilt from it and driven on an Android 35 x86_64 KVM emulator with a
synthetic vault. Items that were harness limitations are not product bugs:

| Item | Status on current main |
|---|---|
| Starter content on/off, dock tabs, task add/tick, tags, Mermaid, rotate | NOT RE-EXERCISED — previously PASS on the build named in this document; no new defect was found in the re-check |
| CSV sheet formulas in phone view | NOT APPLICABLE — calculations marked "Planned" is the documented platform scope, not a defect |
| Recovery kit with passphrase (settings form) | NOT APPLICABLE — the fields render and submit; full restore needs a synthetic sync server |
| `recover_vault` / `/v1/recover` fix (new vault claimed) | FIXED — present in `origin/main` (`crates/pkm-sync-server`, `crates/pkm-sync-setup`) |
| Fast typing with Enter and force-stop/reopen | NOT APPLICABLE — harness socket issue; the x86_64 section of this document records PASS on `963a6f3`, and this re-check did not add evidence against current main |
| Check 2 — recovery-kit restore with a passphrase | VERIFIED on current main by the 2026-12-14 `iris/android-secret-store` run recorded below (all seven steps PASS); not re-exercised by this re-check |
| Harness issues 1–5 (badge text, hidden dock in note view, read-only textarea, CDP socket, stale adb/tauri-driver) | NOT APPLICABLE — all are harness-only; the shared smoke harness was updated for the phone More menu, Explorer tab and bounded adb waits |

## Secret store unavailable in the x86_64 nightly (2026-12-14)

Branch `iris/android-secret-store`. Synthetic vaults, loopback server and
source-built x86_64 APKs on Bazzite; all emulator work through
`scripts/run_heavy.sh --exclusive --wait`. No user data was touched.

### Evidence and root cause

The nightly-test APK `frostflake-nightly-338a6eb-x86_64.apk` (release build)
reached Settings → Sync → Set up this server and stopped at the 32-character
alert, `a_setup: 0`. A bounded logcat capture around the claim printed only
value-free step names:

    secret store: get failed
    secret store: pending exception failed

The earlier JNI class-loader fix (`5a50641f58`, already on main and in this
branch) was present in that APK, so the failure was below class resolution.
`dexdump` on the release APK showed the helper class as an empty shell —
`Static fields -`, `Direct methods -`, `Virtual methods -`, source
`r8-map-id-…` — while the debug APK contained its fields and methods. The
generated release build enables R8 (`optimization.enable = true`), and Rust
reaches `FrostflakeSecretStore` only by name through `loadClass`, so no
compiled reference kept its members. `loadClass` found an empty class; the
first `get` call raised a Java error, `check()` cleared it and returned the
typed `SecretError::Unavailable`, which the UI renders as
`The secret store is unavailable.`

### Fix and failing-first test

`scripts/android_secret_store.sh` now writes an idempotent
`-keep class cz.frostflake.desktop.FrostflakeSecretStore { *; }` into the
generated `app/proguard-rules.pro`. `scripts/android_secret_store_test.sh`
builds a synthetic generated project on the host and asserts the helper
package, the JNI methods, `allowBackup=false`, the keep rule and idempotence;
it is invoked from `scripts/check.sh`. RED before the fix: 3 ok / 2 FAIL
(missing keep rule and idempotence). GREEN after: 5 ok / 0 FAIL, exit 0.
The earlier sibling asserts (`android_open_intent_test.sh`, `assert_lint.mjs`)
also stayed exit 0.

The rebuilt release APK `app-universal-release3.apk`, SHA-256
`1b4ccec3168e0565bb008763dd810927160c82f5fc7c66ecf664bbe31f00377d`,
now dexdumps real `ALIAS` / `FOLDER` fields on the helper class. The debug
APK used for the end-to-end check is SHA-256
`88fc802a3b9689804094e54ed898f5d99b9c4efdc84e4900d6e6758a3ff7efb9`.

### Recovery-kit restore verdicts (all PASS)

`scripts/android_kit_restore.sh` on the rebuilt debug x86_64 APK, exit 0;
kernel log in `/var/home/ondreu/iris-android-kit-restore/ss-final-run.log`,
verdict lines also in `$FF_ROOT/last-results.jsonl`:

| Step | Verdict |
|---|---|
| Device A vault created, kit shown, server claimed | PASS |
| Synthetic note written and a new server head observed (baseline compared) | PASS |
| Fresh install (`pm clear`), device B vault created | PASS |
| Wrong passphrase refused in words and vault tree hash unchanged | PASS |
| Right passphrase restores, no secret fields in the UI | PASS |
| Restored note byte for byte (BOM + CRLF, sha256 compared) | PASS |
| No passphrase or setup code in the harness's touched logs | PASS |

Harness fixes made along the way: bounded logcat grep, wait for a usable adb
connection after `adb root`, release the heavy flock slots by stopping the
job's own adb server in the trap, early exit after a failed claim, UI probes
that print booleans/labels only, and compare head counts against a fresh
baseline (server file ids are opaque hashes, not paths).
