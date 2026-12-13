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

## Bugs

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
