# Desktop + MCP bug hunt — 2026-12-12 (iris/desktop-explore, from origin/main 02606da6)

Exploratory hunt on Linux: `pkm-mcp` built from current main on the Bazzite
desktop (`scripts/run_heavy.sh --wait cargo build -p pkm-mcp`, exit 0) and
driven over stdio against synthetic vaults, two processes sharing one
`PKM_TEST_RECOVERY_STATE` / `PKM_BATCH_STATE` directory (the AGENTS.md
recovery flow, desktop+MCP's shared core). The Tauri window rig
(`scripts/desktop_rig.sh scripts/desktop_checks.sh`) was started once but
its `npm ci` cannot reach the registry from the desktop host right now
(`EAI_AGAIN` on registry.npmjs.org — host DNS is broken, verified in the
container's npm debug log); the desktop window behaviour below is therefore
covered by code reading plus the shared-core probes, and the `desktop` CI
job is the window gate for this SHA. Known/assigned items skipped: web
WEX-01/02 (editor never-lose-text), empty-note keystroke (fixed), UI shell
redesign (Codex).

## DEX-01 — Recovery-mode lock wait fails instead of waiting [fixed, medium]

Reproduction (two writers sharing one recovery state, the documented
desktop+MCP setup): writer A holds the batch-state lock past the 2 s
bounded-wait deadline; writer B's next write must queue behind A.

Expected: B waits and then proceeds (the bounded wait exists so the UI
thread is not blocked forever, not so writes fail).

Actual: `BatchStore::lock_with` with `bounded_lock_wait` (recovery mode)
converted the post-deadline `TryLockError::WouldBlock` into an io error.
`VaultError` maps `WouldBlock` to `vault_busy`, so a slow concurrent write
surfaced as an error and the edit was refused — in the desktop this is the
"vault busy" failure path, in MCP a failed tool call. No text was lost
(the write was refused before touching bytes), but a normal concurrent
desktop+MCP session under load could spuriously fail saves.

Fix (`crates/pkm-vault-fs/src/batch.rs`): past the deadline, fall through
to the blocking `lock()` — the same lock the non-recovery path takes.
Regression test `bounded_lock_waits_past_the_deadline_until_the_holder_releases`:
RED on the old code (`Error: Kind(WouldBlock)`, FAILED in 2.02 s), GREEN
after the fix.

Severity: medium. No corruption; a loud refusal under concurrency. Fixed
here because the patch is 7 lines.

## DEX-02 — Recovery gate blocks edits only after an interrupted exchange [no bug, verified]

Hypothesis checked: a first successful recovery-mode edit leaves an
unacknowledged Applied record, so the next edit to the same note would be
refused until someone acknowledges it (which would strand the desktop
editor, whose `onRecovery` only shows a link to the Recovery panel).

Result: no bug. `ensure_reviewed` lets Applied records through (marking
them applied) and refuses only Prepared/NeedsReview records — i.e. an
exchange interrupted by a crash. Probe: two sequential MCP edits in
recovery mode both applied, two Applied records listed, acknowledge still
works. `scripts/crash_mcp.py` passes all 9 crash points on this SHA
(`recovery_prepared`, `recovery_exchanged` included).

## DEX-03 — move/delete refused in recovery mode is surfaced consistently [no bug, verified]

`apply_move`/`apply_delete` refuse with `MoveUnavailable` in test-recovery
mode (documented: "moves are not available in test-recovery mode"), and
`plan_delete` refuses with `delete_unavailable`. The desktop harness works
around it with a separate batch-state session for moves
(`desktop_window.mjs`). Consistent on both hosts; no change.

## Areas covered, all passing on this SHA

- Two MCP processes, one vault, one recovery state: same-revision reads;
  stale second edit refused as `conflict` with `current_revision`, disk
  bytes unchanged; recovery record visible from the other process;
  second edit after the first applied record succeeds.
- External edit while open: stale save refused, external bytes kept.
- BOM+CRLF note and BOM-only file: edits preserve BOM and CRLF byte-exact.
- 1 MB note: read + single-byte edit applied, size correct.
- Non-UTF-8 note: `read_note` answers `invalid_note_encoding`, file
  untouched, search over the vault does not crash.
- CR-only line endings: read back verbatim; task in a CR-only file is
  listed with correct text.
- Move: preview lists canvas-card and Markdown-link updates; bare
  `[[Shared]]` stays bare (A2 decision), `[md](Shared.md)` recomputes to
  `Moved/Shared.md`, canvas `file` card rewrites; empty `link_updates`
  refused as `links_changed` with nothing written; replay of the same
  `batch_id` returns the identical outcome; moved note keeps CRLF.
- Same-name disambiguation: moving `A/Plan.md` rewrites `[[Plan]]` in the
  note that resolved to it to `[[MovedPlan]]`, and leaves the other
  note's `[[Plan]]` (resolving to `B/Plan.md`) untouched.
- Own relative links: moving `Sub/Note.md` to `Sub/Deep/Note.md`
  recomputes its sibling, attachment and parent links against the new
  folder.
- Delete: dry run lists all four inbound links (wikilink, heading,
  Markdown, embed) without writing; apply removes the note and reports
  the same broken links.
- Pinned notes: pin a moved note, rename again — the pin entry follows;
  delete removes the pin entry.
- Canvas duplicate JSON keys (same key, different values): `edit_canvas_card`
  patches the effective (last) occurrence; bytes show `CHANGED`/`99` at the
  last `text`/`x`, first occurrences untouched. Matches JSON-reader
  semantics; no silent no-op.
- Tasks: `query_tasks` (`not done` + `description includes`) finds the
  open task; `list_tasks` pagination walks 6 tasks in pages of 2 with
  cursors; bogus and empty cursors answer `invalid_cursor`.
- Attachment-shaped names already on disk (`a b.pdf`, `CON.pdf`,
  `trail .png`, emoji names): listed with kinds, no crash. Import-side
  name validation (`check_attachment_name`, unique-name truncation past
  the 255-unit limit) read-verified; B1 from the 2026-12-11 hunt holds.
- Version history without sync: the `list_note_versions` /
  `read_note_version` tools are not offered (correct `no_history`
  posture); with sync they are gated behind the rounds lock on both
  hosts (code-read; a live two-device sync-server run was out of budget
  for this hunt — see below).
- Seeded vault: `seed_plan` shape read-verified (types, templates, bases,
  daily template, starter notes); `Vault::seed` refuses a non-empty
  folder before writing.
- Crash points: `scripts/crash_mcp.py` 9/9 passed on this SHA.

## Not covered / deferred

- Live desktop window drive (typing, recovery panel click-through):
  blocked by the desktop host's broken DNS for npm (rig `npm ci` →
  `EAI_AGAIN`); the `desktop` CI job on this SHA is the window gate.
- Two-device sync-server pending-conflict round trip through desktop+MCP
  (`list_pending_conflicts` / `resolve_pending_conflict` /
  `list_note_versions` on a synced vault): code-read only — both hosts
  hold the rounds gate and scope-filter records identically; engine
  tests (`a_pended_conflict_survives_a_restart_and_resolves_each_way`,
  `pending_conflict_sides_appear_as_versions`) cover the core. A live
  server run is the natural follow-up if the CI desktop/sync jobs ever
  disagree.
- Attachment import through the real desktop drop path: read-verified
  (`import_paths` refuses symlinks/non-regular files before reading);
  note that it reads the full file bytes before the vault-side size
  check — the metadata pre-check (64 MiB) bounds this in practice.
  Minor; not fixed here.
