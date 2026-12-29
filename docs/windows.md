# Windows: durable writes, recovery, and paths

Status as of December 9, 2026 (branch `claude/windows-durability`). The core,
`pkm-mcp`, and the desktop cross-build for `x86_64-pc-windows-gnu`; nothing
had run on Windows before this work. This document lists every Linux
assumption in the write, rename, journal, recovery, lock, and scan paths,
the Windows design that replaces them, the decisions made without the user,
what ran under Wine, and the checklist for a first run on a real Windows VM.

Wine is not Windows. Every result below marked "Wine" shows that the code
calls the Windows API correctly and that Wine's emulation agrees; NTFS
semantics (write-through, sharing modes, alternate data streams, POSIX
rename, power loss) need the real-Windows checklist at the end.

## Audit: Linux assumptions and their Windows counterparts

Files are under `crates/pkm-vault-fs/src` unless named otherwise.

| Assumption | Where | Linux | Windows (this branch) |
| --- | --- | --- | --- |
| fsync of a directory makes a rename or link durable | `durable.rs` `sync_directory_after` (notes, journals, creates, moves, conflicts, sync writes) | `open(".")` + `fsync` | A directory opened for reading cannot be flushed (`FlushFileBuffers` needs write access; Wine and Windows both return `ERROR_ACCESS_DENIED`). Skipped; every rename that makes a change visible is a write-through `MoveFileExW` instead. The `PKM_TEST_FAIL_SYNC` injection points still fire. |
| Rename over an existing file is atomic | `staging.rs` `replace` (note saves, batch journals, sync writes, conflict resolution) | `rename` (or `linkat` of an `O_TMPFILE`) | `MoveFileExW(MOVEFILE_REPLACE_EXISTING \| MOVEFILE_WRITE_THROUGH)` on the staged file's full `\\?\` path (`windows.rs` `replace`). |
| Rename over a file that is open elsewhere succeeds | every replace | yes (the old inode lives on) | No, unless every handle shares delete and the volume does POSIX renames. Our own handles to the note are closed before the replace (`lib.rs`, `conflicts.rs`, `sync_replica.rs`); other processes' handles are retried (below). Under Wine, `std::fs::rename` over a file this process held open failed with `ERROR_ACCESS_DENIED`. |
| Anonymous temp file (`O_TMPFILE`) committed with `linkat` | `staging.rs`, replacements and new files; a replacement is linked under a hidden `.pkm-staging-<random>.tmp` name and renamed at once | used | No `O_TMPFILE`; hard links do not exist on FAT/exFAT. Windows always stages under a hidden `.pkm-staging-<random>.tmp` name in the target folder (as Android does) and creates new notes with a rename that never replaces. |
| Rename that never replaces (`renameat2(RENAME_NOREPLACE)`) | `rename.rs` (moves, sync renames, conflict copies, creates on Windows) | one syscall; link + unlink fallback | `MoveFileExW(MOVEFILE_WRITE_THROUGH)` without `MOVEFILE_REPLACE_EXISTING`: one atomic call that fails with `ERROR_ALREADY_EXISTS` (`windows.rs` `rename_no_replace`). The link + unlink fallback (which can leave both names after a crash) is no longer used on Windows. |
| `RENAME_EXCHANGE` of the staged and live note | `recovery.rs` (`PKM_TEST_RECOVERY_STATE`) | used | No atomic exchange on Windows. Implemented with a hard link and `MoveFileExW` (see **Recovery** below). Volumes without hard links (FAT, exFAT) are refused with `recovery_unavailable` before anything is written. |
| `flock`-style advisory locks | `batch.rs` journal lock, `audit.rs` append, `vector_store.rs`, `pkm-mesh-native`, `pkm-sync-native` | `std::fs::File::lock` = `flock` | `std::fs::File::lock` = `LockFileEx` over the whole file, which is mandatory: other handles cannot read a locked range. The lock files hold no data, so only the audit log is affected: `read_audit_log` retries a lock violation (`audit.rs`). |
| A reader never fails because a writer holds the file | note reads, scans | true | Antivirus scanners, the search indexer, backup and sync clients open files for a moment, sometimes without `FILE_SHARE_DELETE`. Replaces and no-replace renames retry `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`, `ERROR_ACCESS_DENIED`, and `ERROR_USER_MAPPED_FILE` with pauses of 5, 10, 20, 40, 80, 160, 320, 500, 500 ms (ten attempts, about 1.6 s; `busy.rs`), then report the last error. |
| Inode and device identify a file | `recovery.rs` `FileId`; `sync_replica.rs` and `tag_tree.rs` scan stamps | `st_dev`, `st_ino`, `st_ctime` | `FILE_ID_INFO` (volume serial and 128-bit file ID), falling back to `GetFileInformationByHandle` (64-bit index) on FAT (`windows.rs` `file_id`); `FILE_BASIC_INFO.ChangeTime` stands in for `ctime` (`windows.rs` `identity`). Scan stamps now carry both, so an edit that keeps size and modification time is seen (`later_scans_see_edits_that_keep_size_and_modification_time` failed under Wine before this). |
| Owner, mode, and extended attributes are copied to the staged file and checked before commit | `linux_metadata.rs` | `fchown`, `fsetxattr`, refuse setuid/capabilities | Attributes hidden, system, archive, not-content-indexed and every alternate data stream up to 1 MiB (for example `Zone.Identifier`) are copied and checked again before the replace (`windows.rs` `copy_metadata`, `verify`). Read-only notes are refused on every platform. Explicit (non-inherited) ACLs are not copied: the staged file inherits the folder's ACL. |
| Symbolic links are never followed inside the vault | `lib.rs` `location`, `attachments.rs`, scans | `O_NOFOLLOW`, `open_dir_nofollow` | `cap-std` opens with `FILE_FLAG_OPEN_REPARSE_POINT`. Symbolic links and junctions are reparse points; whether a junction to a folder outside the vault is refused like a symbolic link is on the real-Windows checklist. Unix-only symlink tests are `#[cfg(unix)]`. |
| Paths are case-sensitive | creates, moves, scopes | ext4 is | NTFS is case-insensitive by default (per-folder case sensitivity exists). Creates and moves refuse a name that differs only by case or Unicode form inside one folder (`case_collision`); the same name in another folder is allowed. They check that existing folders on a new path are spelled as on disk. Case-only renames of the same file are allowed. |
| A path component is any byte string without `/` and NUL | every vault path | true | `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9` (with any extension), names ending in a dot or space, `< > : " \| ? *`, control characters, and `:` (alternate data streams, `C:foo`) are refused by one rule on every platform (`pkm_core::portable`, below). |
| Path length | every vault path | 4096 bytes, 255 per name | `cap-std` opens relative to directory handles, and the Windows calls here use the `\\?\` path from `GetFinalPathNameByHandleW`, so `MAX_PATH` (260) does not apply. A segment over 255 UTF-16 units is refused everywhere. |
| `\\?\` prefixes | `attachments.rs` `external_path` (desktop `openExternal`) | none | `std::fs::canonicalize` returns `\\?\C:\…`; containment is checked on two canonical paths, so the prefix is harmless there. Whether the shell opener accepts a `\\?\` path is on the checklist. |
| Modification time granularity | scan stamps, sync | nanoseconds | NTFS 100 ns, FAT 2 s, exFAT 10 ms. Stamps also compare file ID and change time on Windows (NTFS and ReFS), so granularity does not hide edits there; on FAT-family volumes a same-size edit within 2 s of the last one can be missed until the next change (documented, not fixed). |
| Directory handle can be opened as a file | `pkm-sync-server` store, `pkm-sync-native`, `pkm-mesh-native` | yes | No (`ERROR_ACCESS_DENIED`). `pkm-sync-server` flushed a directory unconditionally; now `#[cfg(unix)]` like the others. |
| `fsync` works on a read-only handle | desktop `vaults.rs` (known vaults list) | yes | No: `FlushFileBuffers` needs write access. The known-vaults list could never be saved on Windows (`ERROR_ACCESS_DENIED`, reproduced under Wine); the staged file is now opened for writing. |
| Removing the old file before a rename is harmless | `pkm-mesh-native/src/config.rs` | not done | It was done on Windows (`remove_file` then `rename`), so a crash between them left no settings file. `std::fs::rename` replaces on Windows, so the removal is gone. |

## Design

One public API: `Vault` and its methods are unchanged; every difference is
behind `cfg(windows)` in `staging.rs`, `rename.rs`, `durable.rs`, `lib.rs`,
`batch.rs`, `sync_replica.rs`, `audit.rs`, and the new `windows.rs` (all FFI,
through `windows-sys` 0.61, already in the lock file through `cap-std`).
Every `unsafe` block carries a comment on why it is sound.

A save on Windows:

1. Read the note (`load_note`), apply the edit, refuse a read-only note.
2. Create `.pkm-staging-<random>.tmp` with `create_new` in the note's
   folder, write the bytes, copy attributes and alternate data streams, and
   `FlushFileBuffers` it (`staged_file`).
3. Close our handle to the note.
4. Read the note again: the revision must still be the expected one, and its
   permissions, attributes, and streams must match the staged file.
5. `MoveFileExW(staged, note, MOVEFILE_REPLACE_EXISTING |
   MOVEFILE_WRITE_THROUGH)`, retrying sharing violations for about 1.6 s.

A crash before step 5 leaves the old note and a hidden staging file;
after step 5 returns, the new note is on disk. A torn staging file is never
read as a note or a journal: notes and journals are only read by their own
names, hidden names are never listed, scanned, or synced, and
`Vault::check_state` lists leftover staging files beside notes for cleanup
(`tests/staging_leftovers.rs`). Batch journals use the same staged replace
and are sealed with a checksum, so even a torn journal at its own name would
be refused as `damaged_state`, never trusted.

New notes and moves: staged the same way (for creates) and renamed with
`MoveFileExW(MOVEFILE_WRITE_THROUGH)`, which fails when the target exists.

### Recovery

The Linux recovery store keeps the displaced version of a note by exchanging
the staged file and the live note with `renameat2(RENAME_EXCHANGE)`. The
Windows port (`recovery.rs`, `windows.rs`, behind `cfg(windows)`) has no
exchange; it works like this:

1. Prepare: the proposal is written to the record directory as `staged.md`,
   copied with the note's attributes and streams, and flushed. The sealed
   intent records the note's file ID (volume serial and 128-bit ID, not a
   name), the base and proposed revisions, and the metadata fingerprint. The
   record is then published with a no-replace rename. Status: **Prepared**.
2. Apply: the note is re-verified (revision, file ID, link count 1, metadata),
   the record directory gets a hard link to the live note (`exchange.md`,
   `CreateHardLinkW`; the record now keeps the original file object), and
   `windows::replace` runs `MoveFileExW(MOVEFILE_REPLACE_EXISTING |
   MOVEFILE_WRITE_THROUGH)` from `staged.md` over the live path, with busy
   retries. On failure the record's link to the note is removed first, and
   then the record. If the link cannot be removed, the record is kept as
   Prepared for review and `recovery_required` is reported. Wine refuses
   that removal while another handle holds the note without delete sharing;
   real NTFS allowed it in the CI `windows` job, so there a held note leaves
   no record behind.
3. After the move the live note has the staged file ID, and the record holds
   the displaced version through its hard link. Status: **Applied**, marked
   as Linux does.

Startup: a Prepared record is one whose live note still has the original file
ID (the proposal is not yet moved); an Applied record is one whose live note
has the staged file ID. Other states keep the existing review path.

### Pruning

Candidate selection and removal rules are now one implementation for both
platforms: age and `keep_per_path`, `applied` or acknowledged `needs_review`,
write scope, audit, quarantine, the second evidence check, and the decision to
move a changed record back. Only file identity differs: Linux keeps the
record's directory handle open across the quarantine rename; Windows closes it
first and reloads the record from the quarantine name.

Before removing a record, Windows opens every file of the record with delete
access (`check_replaceable`), which retries sharing violations for about
1.6 s. A file still held is not a prune error: no file is deleted, the record
stays in place and its id is listed in the new `PruneReport.held` field, and
the next pass tries again. A sharing violation that appears during the removal
itself leaves the record in quarantine; `restore_quarantined` brings it back on
the next pass. `held` is always empty on Linux, where an open file can be
removed. The desktop panel reports held records and asks the user to retry.

Known deviations from the sketch above, found while porting:

- The hard link is made at apply, not at prepare. A link made at prepare
  left two names on the note after an abandoned record, and every later edit
  was refused (link count 2). A crash between the link and the move can
  still leave the record's link on the note until the record is acknowledged;
  this is accepted and noted here.
- Acknowledging a Prepared record removes any leftover `exchange.md` link.
- Pruning closes the record's handle before the folder is moved aside on
  Windows, then loads and checks the record again from the moved folder, as
  Linux does through its open handle. The quarantine rules themselves are
  shared.
- No atomic exchange means one window Linux does not have: if another
  program replaces the note after the final check and before the move, the
  move overwrites that version, and the record keeps only the version it
  checked. On Linux the exchange moves whatever is at the path into the
  record, so a last-instant external replacement survives there. The window
  is the time between the check and `MoveFileExW`, a few milliseconds without
  busy retries.

Without hard links (FAT-family volumes, or a link that fails as unsupported),
`open_with_recovery` probes the state directory and returns
`recovery_unavailable` before writing anything. The state directory must be on
the vault's volume. The POSIX mode check does not apply on Windows; the state
directory inherits its ACL.

Tests: `windows_prepared_record_survives_crash_before_move`,
`windows_displaced_version_is_reviewable_after_crash_at_move`,
`windows_held_note_is_retried_then_refused_without_partial_state`,
`windows_volume_without_hard_links_refuses_recovery`,
`windows_record_binds_file_ids_not_names`, and
`windows_startup_reads_applied_from_file_id`,
`windows_failed_move_with_a_held_link_leaves_a_reviewable_record`, and
`windows_prune_removes_an_acknowledged_record` (Windows-only, in
`crates/pkm-vault-fs`). The pruning rule tests
(`pruning_keeps_new_quiet_and_unreviewed_records`,
`pruning_refuses_future_times_and_restores_changed_or_interrupted_records`,
`recovery_records_and_pruning_follow_scopes_and_are_audited`) now run on both
platforms. `pruning_skips_a_held_file_then_removes_it_on_the_next_pass` uses a
test seam so the held-file rule runs everywhere;
`windows_prune_skips_a_file_held_without_delete_sharing` also holds the actual
record link with `FILE_SHARE_DELETE` missing (the seam makes refusal
deterministic because real NTFS may still allow that link's removal). The
cross-platform test cannot compile against the pre-fix code: `PruneReport.held`
did not exist, and removal aborted on a held file. Not all of the older tests
were shown to fail without their fix; see `docs/verification.md`. Crash points
are injected with `PKM_TEST_CRASH_AT` in a child process, as on Linux.

## Decisions made without the user

| Decision | Chosen | Alternatives and why not |
| --- | --- | --- |
| Atomic replace call | `MoveFileExW(MOVEFILE_REPLACE_EXISTING \| MOVEFILE_WRITE_THROUGH)` | `ReplaceFileW`: keeps ACLs, streams, and the file ID, but may rename the old file aside before the new one is in place (`ERROR_UNABLE_TO_MOVE_REPLACEMENT_2`), so a crash or failure can leave no file at the note's path, and it has no write-through. `SetFileInformationByHandle(FileRenameInfoEx, POSIX_SEMANTICS)` (what `std::fs::rename` tries first): replaces files open with shared delete, but no write-through, and Windows 10 1709+/NTFS only. |
| Directory flush | none on Windows | Open the folder with `GENERIC_WRITE \| FILE_FLAG_BACKUP_SEMANTICS` and flush it: undocumented for directories, needs write access to the folder itself. |
| Busy files | retry about 1.6 s, then fail | Wait indefinitely (a file held for good would hang a save); fail at once (antivirus scans would fail saves at random). |
| Alternate data streams | copy streams up to 1 MiB each, refuse larger | Refuse every note with streams (downloaded notes carry `Zone.Identifier`, so many saves would fail); drop them silently (loses data, unlike the Linux path that keeps xattrs). |
| ACLs | not copied | Copy the DACL with `GetSecurityInfo`/`SetSecurityInfo`: needs privileges for owners and SACLs, and vault notes normally inherit the folder's ACL. |
| Staging on Windows | always named (`.pkm-staging-*.tmp`), like Android | `cap-tempfile` names (`.tmp<random>`): not recognized by `check_state`. |
| Scan stamps | open each file to read file ID and change time | Size and mtime only: misses edits that keep both. `cap-std`'s `symlink_metadata` opens the file on Windows anyway, so the cost is one more handle per scanned file whose stamp is checked. |
| Portable names | refused on every platform for scopes, attachments (and `openExternal`), creates, and move targets; on Windows also for sync writes | Refuse only on Windows: a vault edited on Linux could then hold names its Windows devices cannot write. Refuse for reads of existing notes too: would hide files that already exist on Linux vaults. |
| Recovery store | Ported with a hard link to the original and a write-through `MoveFileExW` (see **Recovery**); refused with `recovery_unavailable` on volumes without hard links | Copy the displaced version instead of linking it (would work on FAT, but a copy is a new file: records could no longer bind to the original file ID, and a late write through an open handle would be lost); keep recovery Linux-only (refused on Windows). Crash behavior on real NTFS still needs the VM checklist. |
| CI | see **CI** below | |

## Portable path rule

`pkm_core::portable::check_relative_path` (and `check_segment`,
`is_reserved_name`) refuse, on every platform: empty paths and segments, `.`
and `..`, absolute paths (`/x`, `\x`, `C:/x`), drive-relative paths (`C:x`),
UNC and device paths (`//server/share`, `\\?\…`), backslashes, control
characters, `< > " | ? *`, `:` (alternate data streams), names ending in a
dot or a space, reserved device names (`CON`, `PRN`, `AUX`, `NUL`,
`CONIN$`, `CONOUT$`, `COM0`–`COM9`, `LPT0`–`LPT9`, and `COM`/`LPT` with
superscript digits, with any extension: `nul.md`, `Con.tar.gz`), and
segments over 255 UTF-16 units. Used by folder scopes (MCP and desktop),
attachment reads and `external_path` (`openExternal`), batch creates and
move targets (`unportable_path`), and on Windows by note locations and sync
writes.

## Wine results

Run on December 9, 2026 in the session container (Ubuntu 24.04, Wine 9.0
from the distribution, mingw-w64 13.2, Rust 1.97), on the branch's final
code, with

```bash
apt-get install -y wine64 gcc-mingw-w64-x86-64
rustup target add x86_64-pc-windows-gnu
WINEPREFIX=$HOME/.wine-frostflake \
CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER=scripts/wine_runner.sh \
  cargo test --target x86_64-pc-windows-gnu --no-fail-fast -p <crate>
```

`scripts/wine_runner.sh` gives the test binary a small environment: Wine 9
aborted at start (`free(): invalid pointer`) with the container's full
environment.

| Crate | Passed | Failed | Notes |
| --- | --- | --- | --- |
| pkm-core | 105 | 0 | 2 ignored (benchmarks) |
| pkm-vault-fs | 128 | 1 | `vector_store::a_held_lock_skips_persistence_without_blocking`: `File::unlock` after a blocking `LockFileEx` returns `ERROR_LOCK_VIOLATION` in Wine (`fixme:file:NtLockFile I/O completion on lock not implemented yet`). Wine bug; needs a real Windows run. Includes the new `windows::tests` (5). |
| pkm-mcp | 15 | 0 | |
| pkm-sync, -native, -keys, -setup, -web, -server | 16, 37, 8, 7, 4, 62 | 0 | The sync server is not a Windows target; it ran anyway. |
| pkm-pairing | 7 | 0 | |
| pkm-mesh | 74 | 0 | |
| pkm-mesh-native | 35 | 1 → 0 | `the_state_folder_is_found_from_the_settings_file` used `/srv/a.mesh` as an absolute path, which is drive-relative on Windows; the test now uses a platform-absolute path (the code was right). |
| pkm-mesh-iroh | — | — | Cannot link under mingw: `iroh-relay`'s debug DLL exports more than 65,535 symbols (`export ordinal too large`). A toolchain limit of `x86_64-pc-windows-gnu`, not a test result; `cargo check` passes and an MSVC build is not limited. Needs a real Windows run. |
| pkm-retrieval, -profile, -formula, -syntax, -image, -embed, -web | 78, 16, 69, 43, 8, 0, 28 | 0 | |
| pkm-desktop (`apps/desktop/src-tauri`) | 15 | 0 | Built with a placeholder `dist/` and `WebView2Loader.dll` copied next to the test binary. |

Failures Wine found in our code, each fixed on this branch with a test that
failed under Wine before the fix:

- Desktop known-vaults list flushed a read-only handle (`ERROR_ACCESS_DENIED`):
  `vaults_are_remembered_with_their_kind_and_order`.
- Scans missed an edit that kept size and modification time:
  `later_scans_see_edits_that_keep_size_and_modification_time`.
- Case-only rename refused as `exists`:
  `targets_scopes_and_batch_shape_are_checked` (moves).
- Typed create through `Meetings` when `meetings` exists landed in
  `meetings`: `a_folder_named_like_a_missing_one_is_not_duplicated`; on
  every platform also `a_create_through_a_folder_spelled_differently_on_disk_is_refused`.
- A rename over a note this process still held open failed
  (`notices_external_save_after_staging` was a test artifact; the save paths
  now close their own handles first).

The CI `windows` job (real NTFS) then found one failure Wine passed:

- The audit log was opened append-only, and on Windows an append-only
  handle has neither read nor write-data access, so `LockFileEx` refused
  it and every audited write was rejected as `audit_unavailable` (five
  `move_files` tests). The log is now opened for writing and each append
  seeks to the end under the lock; `audit::tests::two_logs_on_one_file_append_after_each_other`
  fails without the fix on Windows.

On the recovery branch (`claude/windows-recovery`, run 48368720042 on
`6704d42`), the CI `windows` job found one more difference from Wine:

- `windows_failed_move_with_a_held_link_leaves_a_reviewable_record`
  expected that a note held without delete sharing keeps the record's link
  to it from being deleted. Wine refuses that deletion; real NTFS deleted the
  link, so the rollback removed the record and the test's other branch never
  ran. The code was right on both. The test now forces the refusal with a
  test seam (`LINK_REMOVAL_REFUSED`, like `refuse_hard_links`), and it still
  fails without the link-first rollback (checked under Wine).

What Wine cannot show: NTFS write-through and crash atomicity, POSIX rename
semantics, sharing modes of real antivirus and indexer processes,
alternate data streams (Wine reports none; the stream half of
`metadata_copy_keeps_attributes_and_streams` skipped itself), junctions,
`FILE_ID_INFO` on ReFS and FAT, and `\\?\` paths in the shell opener.

## CI

A `windows` job in `.github/workflows/check.yml` runs on `windows-latest`
(MSVC toolchain, NTFS) on every push to `main` and on demand:
`cargo test --locked -p pkm-core -p pkm-vault-fs -p pkm-mcp`, with
`core.autocrlf false` so fixtures keep their bytes, and a 15-minute limit.
It is the first real-Windows run of the durable-write tests (including the
alternate data stream copy and the lock test Wine cannot run). Its result on
this branch is recorded in `docs/verification.md`: the first run (`812c0af`)
found the audit-log lock failure above; after the fix (`803b5f3`) it passed
in 12 minutes on a cold cache (251 passed, 0 failed), so with a warm cache it
stays well under the 15-minute limit. `pkm-mesh-native` and the desktop are
not in the job, to keep it under that limit.

## Checklist for a real Windows VM (Iris)

Run on a Windows 11 VM (NTFS system drive), with Windows Defender real-time
protection on (it is one of the processes the busy retries exist for). Record
each step as passed or failed in `docs/verification.md` with the commit, and
which steps Iris ran.

1. Toolchain: install Rust (`x86_64-pc-windows-msvc`), Git with
   `core.autocrlf false`, Node 22 and Python 3 (for the MCP harnesses), and
   check out the commit under test.
2. `cargo test --locked -p pkm-core -p pkm-vault-fs -p pkm-mcp`: all pass,
   including `windows::tests` (replace, no-replace rename, sharing retries,
   attributes and `Zone.Identifier` stream copies; the stream half printed
   "no alternate data streams" under Wine and must run here) and
   `vector_store::tests::a_held_lock_skips_persistence_without_blocking`
   (fails under Wine only, see above).
3. Same on a FAT32 or exFAT USB stick or VHD as `TEMP` (`set TEMP=E:\tmp`):
   saves, creates and moves work without hard links; scans still see edits.
   Note any failure of `FILE_ID_INFO` fallbacks.
4. Desktop: `cargo test` in `apps/desktop/src-tauri` (15 tests), then build
   and start `pkm-desktop.exe`, create a synthetic vault, add it, restart the
   app: the vault list is remembered (the read-only flush bug).
5. Synthetic vault, desktop and `pkm-mcp --allow-write` on it at once:
   edit the same note from both; byte preservation outside the edited range
   (BOM, CRLF, no final newline); an edit made in Notepad between two saves
   is reported as a conflict, not overwritten.
6. Hold a note open in a program without delete sharing (PowerShell:
   `$f=[IO.File]::Open("note.md","Open","Read","Read")`): a save fails after
   about 1.6 s with `permission_denied` and the note is unchanged; after
   `$f.Close()` the next save succeeds. Repeat with the file open in Word or
   Notepad++ and record what each does.
7. Downloaded note (`Zone.Identifier` stream present; check with
   `Get-Item note.md -Stream *`): after a save the stream is still there.
   Hidden attribute set on a note: still hidden after a save.
8. Case-only rename through MCP `apply_batch` move (`Plan.md` to `plan.md`):
   applied, the name on disk changes case, links updated. A create of
   `Meetings/x.md` beside an existing `meetings` folder is refused
   (`equivalent_folder_exists`).
9. Names: creates and moves to `nul.md`, `CON/x.md`, `a.md:s`, `x.md.`,
   `C:x.md`, `//server/share/x.md` are refused (`unportable_path`); a folder
   scope `--read-scope aux` is refused at start.
10. Junctions and symbolic links: `mklink /J Link C:\Windows` and
    `mklink /D Link2 C:\Windows` inside the vault (the second needs developer
    mode): listing, search, attachments and `openExternal` never enter
    them; reads of `Link/win.ini` fail.
11. Attachments: open a PDF with a path longer than 260 characters through
    the desktop (`openExternal` with a `\\?\` path): record whether the
    default app opens it.
12. Crash between staging and replace: run `pkm-mcp` (debug build) with
    `PKM_TEST_CRASH_AT=staged` and an edit; after the abort, the note has its
    old bytes, a `.pkm-staging-*.tmp` is left, `pkm-mcp VAULT --check` lists
    it under `staging_files`, and the next edit succeeds. Same with
    `PKM_TEST_CRASH_AT=batch_pending` and `batch_applied` for a batch, then
    replay the batch: one receipt, no duplicate note.
13. Power loss: in a Hyper-V or QEMU VM, run `scripts/crash_mcp.py`-style
    repeated saves and hard-reset the VM (Hyper-V "Turn Off", or QEMU
    `system_reset`) 10 times mid-run; after each boot every note is the old
    or the new version, never empty or torn, and `--check` reports at most
    leftover staging files.
14. Recovery (`PKM_TEST_RECOVERY_STATE` on a private folder on the vault's
    NTFS volume): desktop and `pkm-mcp --allow-write` on one synthetic vault;
    an edit returns a recovery ID, and the record shows the displaced
    version. With `PKM_TEST_CRASH_AT=recovery_prepared` and then
    `recovery_exchanged` (debug build), the note is the old or the new
    version after the abort, and the record reports Prepared or Applied and
    can be acknowledged. With a note held open as in step 6, the edit fails
    with `permission_denied` and leaves no record. Prune an acknowledged
    record. Repeat the open on a FAT32 or exFAT stick: both clients refuse
    to start with `recovery_unavailable` and write nothing.
15. Append-only handles: `cargo test -p pkm-mesh-native` and
   `cargo test -p pkm-sync-server`. The audit log failed on real NTFS
   because an append-only handle cannot be locked, and Wine did not notice.
   The mesh state log had the same pattern (`set_len` to cut a torn record,
   `sync_all`) and now opens for writing at its end on Windows, like the
   audit log; `a_record_torn_by_a_crash_is_cut_off_when_opening` covers it
   but is not in the CI job (time limit), so it has only run under Wine.
16. Delete the VM's synthetic vaults and build output when done.
