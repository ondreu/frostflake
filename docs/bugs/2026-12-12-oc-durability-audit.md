# Durability audit of the vault write paths (2026-12-12)

Read-only audit of every write path in `crates/pkm-vault-fs` (atomic write,
rename, journal/recovery, batch operations, move apply) plus the desktop
app-state writers in `apps/desktop/src-tauri`. There is no `drafts.rs` under
`apps/desktop`: desktop "drafts" are the in-memory batch draft items
(`DraftItem` in `packages/ui/src/batch-item.ts`, queued in
`apps/desktop/src/vault-panel.tsx` and `packages/ui/src/editor.tsx`); they
reach disk only through the audited `Vault` batch path below, so they are
covered by the batch findings, not by a separate file. The Tauri-side
writers that do touch disk directly (vault list, server description, test
secret store, vault profile, recovery kit) are covered in section 4.

Overall the core is unusually careful: every note write stages next to its
target, syncs the staged file, re-checks the revision and metadata, renames
over the target, and syncs the parent directory; journal and recovery
writes follow the same rule; Windows replaces use write-through
`MoveFileExW`. The findings below are the gaps that remain. Severity counts
*power-loss / crash* scenarios only (process abort alone cannot lose synced
data; the `PKM_TEST_FAIL_SYNC` / `PKM_TEST_CRASH_AT` seams were used to
verify where they could).

## Summary

| Severity | Count | Fixed (with test) | Documented only |
| --- | --- | --- | --- |
| critical | 0 | 0 | 0 |
| high | 1 | 1 | 0 |
| medium | 2 | 0 | 2 |
| low | 7 | 1 | 6 |
| **total** | **10** | **2** | **8** |

Fixed:

- **F1 (high)** — `.frostflake/` creation in `write_types_file` was never
  synced in the vault root. Fixed with a `types_folder` sync point;
  regression test `a_failed_vault_folder_sync_refuses_to_create_the_types_file`
  (`crates/pkm-vault-fs/tests/objects.rs`), written failing-first.
- **F8 (low, grouped)** — desktop app-state writes left their staged `.tmp`
  file behind when the rename failed, and the profile was a bare
  non-atomic `fs::write`. Fixed with a shared `write_file_durably` helper
  (`apps/desktop/src-tauri/src/durable_file.rs`); tests
  `a_failed_save_leaves_no_staged_file_behind` (`vaults.rs`),
  `writes_replaces_and_leaves_no_temporary_file`,
  `a_failed_rename_removes_the_temporary_file`,
  `the_mode_is_applied_to_a_new_file` (`durable_file.rs`).

Everything else is documented-only, per the work rules (no honest
failing-first unit test exists for fsync-presence without a new fault seam,
or the fix is a larger refactor).

## 1. Vault core: correct patterns (no finding)

These were verified and need no change; they are listed so the gaps below
are not read as "nothing is synced".

- **Note edit** (`lib.rs:928-981`, `stage_note`/`commit_note`): staged file
  in the note's own directory, metadata copied, `sync_file("staged_file")`,
  revision + permissions + xattr/ADS fingerprint re-checked, rename over,
  `sync_directory_after("note_directory")`. Crash before rename: old note.
  Crash after rename without the directory sync: the sync failure is
  reported as `sync_failed` (`durable.rs:80-89`) instead of silent success.
- **Batch journal** (`batch.rs:403-409`): staged, `sync_file("journal_file")`,
  replace, `sync_directory_after("journal_directory")`. A torn journal is
  refused by checksum (`sealed.rs`), never trusted.
- **Recovery journal** (`recovery.rs:1258-1280`, `replace_file`): same
  pattern both platforms; `intent.json` sealed. The exchange/replace is
  followed by `sync_exchange` (both directories, `recovery.rs:1011-1016`)
  or a write-through move on Windows. `Applied` vs `Prepared` vs
  `NeedsReview` is decided from file identities and contents, not from a
  trust-me flag (`recovery.rs:1059-1163`); a crash on either side of the
  exchange reopens to a consistent report (test
  `recovery_survives_abrupt_process_exit_on_either_side_of_exchange`).
- **Moves** (`moves.rs:291-293`): `rename_no_replace`, then both directory
  syncs; a crash after the rename is finished by `resume_move` from the
  journaled plan.
- **Deletes** (`batch.rs:1673-1674`, `sync_replica.rs:439-440`):
  `remove_file` then directory sync.
- **Audit log** (`audit.rs:325`): append under lock with `sync_data()`
  before returning; a torn last line is ignored on read
  (`read_audit_log`, `audit.rs:331-343`). The intent record is synced
  *before* the write is allowed (`audited`, `audit.rs:205-208`).
- **Windows note replace** (`windows.rs:91-112`): staged in-folder,
  `FlushFileBuffers`, one `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)`;
  busy targets retried with bounded pauses (`busy.rs`, ~1.6 s). No
  directory flush exists on Windows (a read-only directory handle cannot
  be flushed); write-through renames take its place, as documented in
  `docs/windows.md`.
- **Rename-no-replace** (`rename.rs:15-42`): `renameat2(RENAME_NOREPLACE)`
  on Linux/Android, `renameatx_np(RENAME_EXCL)` on Apple, write-through
  `MoveFileExW` without `REPLACE_EXISTING` on Windows. Case-only renames
  are handled by identity comparison (`moves.rs:146-155`, test in
  `tests/moves.rs:261`).
- **Staging leftovers**: named staging files are dot-prefixed
  (`.pkm-staging-*`), excluded by the default sync rule
  (`crates/pkm-sync/src/excludes.rs`, `DEFAULT_EXCLUDES`), never listed or
  read as notes, and reported by `check_state`
  (`check.rs:133-156`; test `torn_staging_files_are_never_taken_for_committed_versions`).

## 2. Fixed findings

### F1 — high — `.frostflake/` creation not synced in the vault root

- **Where:** `crates/pkm-vault-fs/src/objects.rs:242-247` (`write_types_file`),
  before the fix.
- **Crash scenario:** first-ever `save_object_types` on a vault with no
  `.frostflake` folder: the folder is created, `types.json` is staged,
  synced, linked in, and the *types folder* is synced
  (`saved_types_directory`) — but the vault root itself is never synced, so
  the folder entry `.frostflake` has no durability guarantee. Power loss
  after the save reports success can drop the whole folder and the
  just-saved `types.json` with it; the next open finds no type definitions
  at all. Every sibling path syncs its parent (`config_folder` in
  `lib.rs:652`, `created_folder` in `typed.rs:471` and
  `attachments.rs:247`, `seed_folder` in `seed.rs:106`); this one did not.
- **Fix:** new sync point `types_folder` (`durable.rs` `SYNC_POINTS`);
  `sync_directory_after(&self.root, "types_folder")` right after a
  successful `create_dir`, which aborts the save (and never creates the
  file) when the sync fails, matching the `config_folder` contract.
- **Test (failing-first):**
  `a_failed_vault_folder_sync_refuses_to_create_the_types_file` in
  `crates/pkm-vault-fs/tests/objects.rs` — child process with
  `PKM_TEST_FAIL_SYNC=types_folder` (the established seam from
  `tests/edit_patches.rs`); before the fix the child saved successfully and
  the test failed at "the child must fail the folder sync"; after, the
  save is refused and no `types.json` appears. The pre-existing
  `saving_creates_the_types_file_and_its_folder_when_missing` still passes.

### F8 — low (grouped) — desktop app-state writes: staged temp not cleaned on error; one bare `fs::write`

- **Where (before):**
  - `apps/desktop/src-tauri/src/vaults.rs:150-162` (`Registry::save`):
    staged + synced + renamed, but a failed rename (or failed sync) left
    `.{pid}.tmp` behind; also no parent-folder sync after the rename.
  - `apps/desktop/src-tauri/src/secret_store.rs:99-125` (`write_private`,
    test keyring only): same missing cleanup, same fixed temp name per pid
    (two threads of one process could collide on `create_new`).
  - `apps/desktop/src-tauri/src/sync_setup.rs:159-180` (`save_server`):
    same missing cleanup; fixed temp name `server.json.tmp`.
  - `apps/desktop/src-tauri/src/lib.rs:1214-1216` (`create_vault` profile
    save): bare `std::fs::write` — a crash mid-write truncates the profile
    JSON in place; no sync at all.
- **Crash scenario:** for the first three, the old file stays whole (the
  rename is the commit), so the loss is clutter (`*.tmp` leftovers in app
  config), not corruption; on a full disk or a read-only config folder the
  leftover also survives every retry. For the profile, a power cut during
  `fs::write` leaves a torn `{…` profile, and `find_profile` then treats
  the vault as having a damaged/absent profile.
- **Fix:** new `apps/desktop/src-tauri/src/durable_file.rs` —
  `write_file_durably(path, bytes, mode)`: unique temp name in the target
  folder (pid + atomic counter), `create_new`, write, `sync_all`, rename,
  parent-folder sync on Unix (no-op on Windows, documented in the module);
  any error removes the temp file. All four sites switched; modes (0600
  for secrets/server description) preserved.
- **Tests:** `vaults::tests::a_failed_save_leaves_no_staged_file_behind`
  (target replaced by a directory so the rename fails; fails before the
  fix because `.vaults.json.<pid>.tmp` remained), plus
  `durable_file::tests::{writes_replaces_and_leaves_no_temporary_file,
  a_failed_rename_removes_the_temporary_file, the_mode_is_applied_to_a_new_file}`.
  Verified in the rig container (`scripts/desktop_rig.sh cargo test …`):
  14 tests passed. The host container has no glib/WebKitGTK, so the
  desktop crate cannot build here outside the rig (see `AGENTS.md`).

## 3. Documented-only findings

### F2 — medium — `TempDir`+hard-link creates leave a visible bare-UUID folder on crash, and fail on FAT/exFAT on Linux

- **Where:** `crates/pkm-vault-fs/src/batch.rs:1796-1804` (batch create,
  non-Windows), `crates/pkm-vault-fs/src/objects.rs:478-483` (`create_base`),
  `crates/pkm-vault-fs/src/seed.rs:112-117` (seed files).
- **Crash scenario:** each create builds the file inside a
  `cap_tempfile::TempDir::new_in` directory named by a bare UUID
  (no dot prefix), syncs the file, then hard-links it into place and syncs
  the note folder. A crash between `TempDir::new_in` and the hard link
  leaves `<vault>/<folder>/<uuid>/note` behind: a *visible* stray folder
  (not dot-hidden), not reported by `check_state` (which scans for
  `.pkm-staging-*` only, `check.rs:150`), and holding a synced copy of the
  note bytes. The note itself is never corrupted (the link is the commit),
  so this is clutter plus a possible surprise in listings/sync (the
  leftover is syncable: it is a normal folder with a `.md`-less file
  inside, so sync rules do not exclude it). Separately, on FAT/exFAT
  volumes on Linux the hard link fails outright (`EPERM`/`EXDEV`-style),
  so batch creates, `create_base`, and seeding fail there even though a
  same-folder rename would work; Windows already uses named staging for
  exactly this reason (`batch.rs:1789-1795`).
- **Recommended fix (not applied):** use `StagedFile::new_named` +
  `commit_new` on every platform (as attachments and conflict resolution
  already do, `attachments.rs:290-301`, `conflicts.rs:314-318`): the
  leftover becomes a dot-hidden `.pkm-staging-*.tmp` that sync excludes and
  `check_state` reports, and creates work on FAT. Not applied here because
  there is no crash hook in the create path to write an honest
  failing-first test against; the existing create/seed/base suites are the
  regression net for whoever makes the switch.

### F3 — medium — vector cache appends are never synced; rewrite renames without a parent sync

- **Where:** `crates/pkm-vault-fs/src/vector_store.rs:198-201` (`append`:
  seek + `write_all`, no sync before returning `Written`),
  `vector_store.rs:237-238` (`rewrite_locked`: `sync_all` then
  `fs::rename`, no parent-folder sync, temp cleaned only on error).
- **Crash scenario:** power loss after `append` returns can lose the
  appended records (they were never flushed); the torn tail is cut off on
  the next open (`vector_store.rs:185-189`), so the consequence is only
  re-embedding — the module already documents the file as derived data
  (`vector_store.rs:3-4`). The rewrite path loses only the rename (old
  file survives) in the worst case. No note data is at risk.
- **Recommended fix (not applied):** `file.sync_all()?` after the append
  write in `append`, and a parent-folder sync after the rename in
  `rewrite_locked`. Not applied: fsync presence has no honest unit-test
  signal without adding a fault-injection seam to this module; the
  power-cut scripts (`scripts/power_cut.py`) would be the place to prove
  it. Severity kept at medium only because the repair re-embedding cost is
  paid silently on every unlucky restart; data-loss impact is nil.

### F4 — low — `sync_location` syncs each created folder under one shared point name

- **Where:** `crates/pkm-vault-fs/src/sync_replica.rs:482-483`:
  `create_dir` then `sync_directory_after(&directory, "created_directory")`
  where `directory` is the *parent* — that part is right. The gap is
  subtler: when several levels are created in one call
  (`A/B/C/file`), each level syncs its own parent, which is correct; the
  residual risk is only that all levels share the `created_directory`
  point name, so `PKM_TEST_FAIL_SYNC=created_directory` cannot tell which
  level failed. No data-loss scenario beyond F1's class was found here —
  the syncs themselves are present and ordered root-ward-to-leaf correctly.
- **Why listed:** the shared point name weakens the fault tests, not the
  durability. **Recommendation:** per-level point names
  (`created_directory_0`, …) or a level suffix in the point. Documented
  only; no behavior change needed.

### F5 — low — desktop app-state renames are not write-through on Windows

- **Where:** `apps/desktop/src-tauri/src/vaults.rs` (`Registry::save`),
  `sync_setup.rs` (`save_server`), `secret_store.rs` (`write_private`) —
  all `std::fs::rename` after the F8 fix.
- **Crash scenario:** on Windows, `std::fs::rename` is `MoveFileEx` without
  `MOVEFILE_WRITE_THROUGH`; a power cut just after the rename returns can
  resurrect the old `vaults.json` / `server.json` (the rename is not
  guaranteed flushed), so e.g. a just-granted "allow editing" decision or a
  just-saved server description silently reverts. The target is never
  torn (rename atomicity holds), so impact is a stale config, not
  corruption. The vault core avoids this with write-through `MoveFileExW`
  (`windows.rs:97-112`); the desktop crate has no `windows-sys` dependency.
- **Recommendation (not applied):** add `windows-sys` (already in the
  workspace lockfile via `pkm-vault-fs`) as a Windows-only dependency of
  `pkm-desktop` and use `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)` in
  `write_file_durably`, mirroring `windows::replace_across`. Not applied:
  needs a new dependency edge and Windows CI (`windows` job) to verify;
  the helper's doc comment records the limitation.

### F6 — low — `probe_hard_links` and recovery prune leave no sync, and a nilpotent `remove_dir_all` error is swallowed

- **Where:** `crates/pkm-vault-fs/src/recovery.rs:253-269`
  (`probe_hard_links`: create probe, hard-link, remove both, no syncs —
  acceptable, it is a throwaway probe), `recovery.rs:374`
  (`let _ = self.state.remove_dir_all(&id)` in `abandon`), and
  `recovery.rs:441` (cleanup of an unpublished staging dir).
- **Crash scenario:** none for user data: `abandon` runs only after the
  live-note move failed, and a leftover record directory without a journal
  is ignored on load (`recovery.rs:571`: `NotFound` → `Ok(None)`), so the
  swallowed error at worst leaves an ignored folder. Flagged because the
  `let _ =` hides genuine IO errors (disk full) that a future maintainer
  might read as success.
- **Recommendation:** log or surface the removal failure as
  `RecoveryRequired` like the link-removal failure above it
  (`recovery.rs:369`). Documented only.

### F7 — low — audit `FileAuditLog::open_file` creates the log without syncing its parent folder

- **Where:** `crates/pkm-vault-fs/src/audit.rs:267-302`, `append` at
  `audit.rs:325` (`sync_data()` per record — correct for the data).
- **Crash scenario:** the very first append creates `audit.jsonl` in a
  folder whose entry is never synced; a power cut can lose the file's
  directory entry while its (synced) lines survive nowhere. Consequence:
  the audit history silently restarts empty — an accountability gap, not
  note loss. All record appends themselves are synced before the write
  they guard (`audit.rs:205-208`), so no unaudited write can slip through
  *while the file exists*.
- **Recommendation:** sync the parent folder once when `open_file` creates
  the file. Documented only (same fsync-test limitation as F3).

### F9 — low — batch journal staging leftovers in the *state* folder are invisible to `check_state`

- **Where:** `crates/pkm-vault-fs/src/check.rs:85` scans only
  `self.root` (the vault) for `.pkm-staging-*`; batch journal staging
  happens in the state directory (`batch.rs:404`, `StagedFile::new(&self.directory)`).
- **Crash scenario:** a crash between staging a journal write and its
  rename leaves `.pkm-staging-*.tmp` in the state folder forever; nothing
  reports it (the vault scan cannot see it), and `check_state.clean` can
  be `true` with garbage beside the journals. Harmless to correctness —
  journals are read by exact name (`batch.rs:388-401`) — but it defeats
  the "check after interruption" purpose for the state folder. The
  existing staging-leftovers test pins the current behavior
  (`tests/staging_leftovers.rs`: journal temp "exists" and is unreported).
- **Recommendation:** extend `staging_files` to the batch-store directory
  when a store is configured. Documented only (behavior change to a
  diagnostic surface; needs a test expectation update in
  `staging_leftovers.rs`).

### F10 — low — `SeedFile` stage name embeds the vault path (`seed-<path with dashes>`)

- **Where:** `crates/pkm-vault-fs/src/seed.rs:110`.
- **Crash scenario:** none for correctness (the name lives inside a unique
  `TempDir`, so it cannot collide across writes), but a crash leftover
  (F2) would carry the full vault-relative path in the file name inside
  the stray folder — mildly surprising when a user inspects the leftover.
  Listed for completeness; fold into the F2 fix if that switch is made.

## 4. Desktop drafts and app-state writers

As noted above there is no `drafts.rs`; the desktop's draft items are
in-memory (`packages/ui/src/batch-item.ts:11`, queued in
`vault-panel.tsx`/`editor.tsx`) and become durable only via
`Vault::apply_batch`, which is covered by section 1 (journaled, staged,
synced). The direct Tauri writers audited:

| Writer | Pattern before | After F8 |
| --- | --- | --- |
| `vaults.rs` `Registry::save` | staged+sync+rename, no cleanup/parent sync | `write_file_durably` |
| `secret_store.rs` `write_private` (test keyring) | staged+sync+rename, fixed temp name, no cleanup | `write_file_durably` (0600 kept) |
| `sync_setup.rs` `save_server` | staged+sync+rename (`server.json.tmp`), no cleanup | `write_file_durably` (0600 kept) |
| `lib.rs` profile save | bare `fs::write` | `write_file_durably` |
| `setup.rs` `KitDraft::save` (`pkm-mesh-native`) | `create_new` + write + `sync_all`, refuses overwrite | unchanged — correct as-is (no rename needed; a crash leaves a torn kit file the user simply re-saves; `sync_all` at the end covers durability) |
| `sync_setup.rs` Android `write_kit` | truncate-write + `sync_all` on a content URI | unchanged — SAF documents cannot be renamed; torn-write risk is inherent to the platform API and the kit is re-creatable |

Note the desktop crate's own `std::fs::rename` sites above were the only
non-core writers; everything note-related goes through `pkm-vault-fs`.

## 5. Windows semantics specifically

Verified sound in the core, worth recording because the audit asked:

- **Rename-over-existing:** never done with a bare rename. Replaces go
  through `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)` with bounded
  busy retries (`windows.rs:97-112`, `busy.rs`); the file being replaced
  is probed with `DELETE` access first (`check_replaceable`,
  `windows.rs:130-142`) so a held note fails *before* anything changes.
  Android/desktop named staging commits the same way (`staging.rs:91-96`).
- **No-replace moves:** `windows::rename_no_replace` omits
  `REPLACE_EXISTING`, so an existing target fails with `AlreadyExists`
  instead of being clobbered (`windows.rs:174-183`); on Linux the
  link-then-unlink fallback (`rename.rs:39-40`) is the only non-atomic
  window, and the caller's audit intent records the move for review.
- **Path length:** Windows paths are built from `GetFinalPathNameByHandleW`
  `\\?\` prefixes (`windows.rs:209-233`), so `MAX_PATH` does not apply to
  the core's renames; the desktop helper's `std::fs` paths can still hit
  `MAX_PATH` for deeply nested config folders (app-config paths are
  short in practice; not counted as a finding).
- **Case-insensitivity:** portable-name validation on Windows
  (`lib.rs:834-840`), case/Unicode collision refusal for creates and
  moves (`batch.rs:1839+`, `moves.rs:156-166`), and same-file identity
  checks for case-only renames (`moves.rs:146-155`). A case-only rename
  on a case-insensitive volume is a single rename of the same file
  object; `rename_no_replace` is *not* used to fail it (planning admits
  it when the target resolves to the source file itself).

## 6. Journal / recovery gaps (summary)

- Torn journal or intent: refused by SHA-256 seal (`sealed.rs:67-82`),
  surfaced as `damaged_state`, never replayed blindly. ✔
- Committed vs uncommitted: batch `Pending` entries carry the planned
  `after_revision` (+ link revisions, pin plan, broken links), so a replay
  after a crash can tell "applied then stopped" from "stopped before"
  per item (`batch.rs:940-1062`). Recovery decides from file identities,
  not markers alone (`recovery.rs:1087-1111`); the `applied` marker is
  written after the exchange is verified durable (`recovery.rs:1031-1057`).
  ✔ — with the two visibility gaps F6/F9 (leftover state-folder staging
  and ignored unpublished dirs are not *reported*, though they are also
  not *trusted*).
- One asymmetry worth knowing: recovery mode refuses moves and deletes
  outright (`MoveUnavailable`, `moves.rs:264-267`, `batch.rs:1558-1561`)
  because a recovered move/delete would have no displaced version to
  review. That is a deliberate, documented restriction, not a gap.

## 7. Verification run

- `cargo test -p pkm-vault-fs` (via `scripts/run_heavy.sh --wait`):
  all suites pass (82 lib tests + every integration suite), including the
  new `a_failed_vault_folder_sync_refuses_to_create_the_types_file` and the
  pre-existing `saving_creates_the_types_file_and_its_folder_when_missing`.
- Desktop: `scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh`
  with `npm ci && npm run build && cargo test --manifest-path
  apps/desktop/src-tauri/Cargo.toml --lib -- durable_file vaults
  secret_store sync_setup`: 14 passed, 0 failed (the host container has no
  glib-2.0, hence the rig; `apps/desktop/dist` was built inside the rig
  for `generate_context!`).
- Before/after: the F1 test failed before the fix (child saved
  successfully) and passes after; the F8 vaults test asserts no `.tmp`
  remains after a forced rename failure.

## 8. Recommended follow-ups (in order)

1. F2: switch batch-create / `create_base` / seed to named staging on all
   platforms (also unblocks FAT/exFAT vaults on Linux).
2. F3 + F7: sync the vector appends and the audit log's creating folder;
   prove with `scripts/power_cut.py`.
3. F5: write-through rename in the desktop helper via `windows-sys`.
4. F9: report state-folder staging leftovers in `check_state`.
5. F4: per-level folder sync point names for sharper fault tests.
