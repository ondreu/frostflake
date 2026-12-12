# Core panic hunt — pkm-core, pkm-vault-fs, pkm-sync family (2026-12-12)

Scope: `crates/pkm-core`, `crates/pkm-vault-fs`, and the sync crates
(`pkm-sync`, `pkm-sync-server`, `pkm-sync-keys`, `pkm-sync-setup`,
`pkm-sync-native`, `pkm-sync-web`). Method: audited every non-test
`unwrap`/`expect`/`panic!`/`unreachable!`, every slicing/indexing site
whose index derives from user data (vault files, note content,
frontmatter, filenames, sync payloads, host JSON), arithmetic on
host-supplied indices, and recursive matchers fed by synced files.
Reachable-from-user-input panics are fixed with a failing-first test
through the public API; internal invariants that cannot be reached
from such input are documented only.

Verification: `cargo test -p pkm-core -p pkm-sync -p pkm-vault-fs
-p pkm-sync-server` via `scripts/run_heavy.sh --wait` — all suites
pass. Each fixed finding's test panics (or hangs/overflows) on the
pre-fix code and passes after.

## Fixed (reachable)

### F1 — `comments::remove_comment` slices a forged anchor (Medium)
- `crates/pkm-core/src/comments.rs:349` (pre-fix): `source[anchor.clone()]`
  with no validation of the anchor or marker. `Comment` is built from
  host JSON (`CommentRef`/`CommentRequest` in `pkm-web` and the desktop
  app), so any offsets can arrive.
- Bad input: a comment whose `anchor_start_byte/anchor_end_byte` point
  past the end of the note or split a UTF-8 character; also a marker
  after the comment range (inverted removal range).
- Crash: slice panic in the web/desktop planner (and any vault
  `remove_comment` caller passing a deserialized `Comment`).
- Fix: validate marker and anchor with `source.get(..)` and reject an
  inverted removal range with `CommentError::InvalidRange`.
- Test: `remove_comment_refuses_forged_anchor_and_marker_offsets`
  (`crates/pkm-core/tests/comments.rs`).

### F2 — `table::set_cell` row overflow edits the header (Medium)
- `crates/pkm-core/src/table.rs:198` (pre-fix): `all.get(row + 1)`.
- Bad input: `row = usize::MAX` from host JSON (`table_cell_edit_json` /
  `TableEdit::SetCell`).
- Crash/wrong edit: debug overflow panic; in release the wrapped index
  selects row 0, silently editing the header cell.
- Fix: `row.checked_add(1)` → `TableError::OutOfRange`.
- Test: assertion added to `a_cell_edit_keeps_padding_alignment_and_line_endings`
  (`crates/pkm-core/src/table.rs` tests).

### F3 — `sheet::Sheet::set` unbounded padding from host indices (Medium)
- `crates/pkm-core/src/sheet.rs:223,241-244` (pre-fix): `column + 1`,
  `delimiter.repeat(missing)`, and a `rows.len()..row` loop.
- Bad input: `column`/`row` near `usize::MAX` (or merely huge) from host
  JSON (`cell_edit_json` in `pkm-web`/desktop): capacity-overflow panic
  in debug, wrap in release; a large-but-valid index allocates
  megabytes of delimiters / line endings from a tiny request.
- Fix: refuse indices beyond the vault layer's existing bounds
  (row > 1_000_000 or column > 10_000) when no existing cell is being
  set, returning `None` (no change, no allocation) — mirroring
  `Vault::set_cell` in `pkm-vault-fs`.
- Tests: assertions in `a_cell_edit_is_one_patch_that_keeps_every_other_byte`
  (`crates/pkm-core/src/sheet.rs` tests), including `cell_edit_json`.

### F4 — Sync server panics on client sequences past `i64::MAX` (Medium)
- `crates/pkm-sync-server/src/store.rs:2092,2096` (pre-fix):
  `to_sql`/`from_sql` used `expect`.
- Bad input: `GET /heads?after=18446744073709551615`, a `changes`
  checkpoint with `at_seq=u64::MAX`, any `after` > `i64::MAX` passed to
  `heads_page`. Authenticated network input reaches `to_sql` before any
  range check in `heads_page` and in the checkpoint lookup of `changes`.
- Crash: handler-thread panic on a crafted query.
- Fix: `to_sql` saturates at `i64::MAX` (comparisons stay correct:
  nothing is stored past the largest stored sequence); `from_sql`
  clamps a damaged negative stored value to 0. `pairing_messages`
  now uses `to_sql`/`from_sql` instead of wrapping `as` casts.
- Test: `client_supplied_sequences_past_i64_max_do_not_panic`
  (`crates/pkm-sync-server/tests/store.rs`) through `Store::heads_page`
  and `Store::changes`.

### F5 — Sync glob matcher overflows the stack / runs exponentially (Medium)
- `crates/pkm-sync/src/excludes.rs` `wild()`/`step()` (pre-fix):
  recursive matcher; `*` branches both ways with no memoization.
- Bad input: a crafted pattern in the synced `.frostflake/sync.json`
  (read up to 1 MiB, synced from any device sharing the vault), e.g.
  `*a*a*a*a*a*a*a*a*b` against a 200-char filename component: exponential
  time; a 10 000-`*` pattern recurses 10 000 deep and overflows the stack.
- Fix: iterative two-pointer matcher with last-star backtracking
  (same semantics: `*` any run, `?` exactly one char).
- Test: `a_many_star_pattern_from_sync_settings_neither_hangs_nor_overflows`
  (`crates/pkm-sync/src/excludes.rs` tests) via `SyncRules`/`syncable`.

### F6 — Batch replay panics on a damaged journaled pinned base (Low)
- `crates/pkm-vault-fs/src/batch.rs:993,1026` (pre-fix):
  `pinned_base.expect("journaled pinned base")` where `pinned_base` is
  `base.parse().ok()` of the base string stored in the batch journal.
- Bad input: a damaged or hand-edited batch journal whose pinned base
  is not a revision, replayed through `apply_batch` after an
  interrupted move/delete. (The journal file itself is checksum-sealed,
  so this needs state-file damage/tamper or a future format bug —
  hence Low — but a panic is still the wrong answer for damaged state.)
- Fix: an unparseable journaled base reports the pin file as a link
  conflict (`.frostflake/pinned.json`) instead of panicking; the move /
  delete outcome is otherwise unchanged.
- Test: `a_replay_with_a_damaged_journaled_pinned_base_reports_a_conflict`
  (batch tests) — crafts the journal through `BatchStore::save` exactly
  like the existing interrupted-move replay tests, then replays via
  `Vault::apply_batch`.

### F7 — Resume link updates trust journal/request byte ranges (Low)
- `crates/pkm-vault-fs/src/moves.rs` `apply_link_updates` +
  `apply_edits` (pre-fix): only `end <= len` and revision were checked;
  `replace_range(start..end)` then panicked on inverted, out-of-bounds,
  non-boundary, or overlapping ranges. On a fresh move the requested
  updates are equality-checked against the plan, so this needs a
  crafted journal matched to a resent request (hash-matched replay) —
  hence Low — but the resume path must not panic on damaged state.
- Fix: validate every update (in bounds, `start <= end`, char
  boundaries, sorted non-overlapping) and refuse with
  `VaultError::InvalidBatch`; also `updates.first()` instead of
  `updates[0]`. Refused updates already surface as link conflicts on
  the resume path.
- Test: `a_replay_with_forged_link_ranges_reports_conflicts_instead_of_panicking`
  (batch tests) — forges ranges to 10 000..10 001 keeping expected
  revisions, journales a Pending entry, replays via `apply_batch`, and
  asserts both linking notes are reported as conflicts and unchanged.

### F8 — `Vault::read_range` context overflow (Low)
- `crates/pkm-vault-fs/src/note_info.rs:143,146` (pre-fix):
  `start + 1` and `last + context_lines` with a caller-supplied
  `context_lines` (MCP caps it at 20, but the public API does not).
- Bad input: `context_lines = usize::MAX` through the public API.
- Fix: saturating arithmetic (whole note).
- Test: assertion added to `ranges_are_line_aligned_with_context`
  (`crates/pkm-vault-fs/src/note_info.rs` tests).

## Documented only (unreachable from user/network input)

Counts from a non-test sweep of the seven in-scope crates; examples per
site, with the reason each class is unreachable. No churn made.

- `crates/pkm-core/src/blocks_edit.rs:135,147` — `index_of` expect and
  `utf16_at` expect. Units and byte offsets come from `blocks(source)`
  over the same source; every range is a block boundary by
  construction. Host-supplied `BlockId`s go through `find_unit`, which
  returns `StaleUnit` instead.
- `crates/pkm-core/src/attachments.rs:169` — `note_path.unwrap()` sits
  behind `note_path.and_then(rfind)` in the same match; `Some` index
  implies `Some` path.
- `crates/pkm-core/src/tasks_query.rs:802` — `self.next().unwrap()`
  inside `while let Some(token) = self.peek()`; parser is single-threaded
  and `peek`/`next` are consistent.
- `crates/pkm-core/src/canvas.rs` — `Reader` recursion is depth-capped
  (`MAX_DEPTH = 128`); all slices use spans recorded by the same parse
  of the same text (`object_pieces` stops at the opening brace, which
  is never whitespace). Duplicate/unknown node ids return `CanvasError`.
- `crates/pkm-core/src/table.rs`, `table_recalc.rs`, `blocks.rs`,
  `transaction.rs`, `compare.rs`, `merge.rs`, `sheet.rs` parsing,
  `conventions.rs` date/name slicing — indices are recomputed from the
  source being sliced (line starts, `find` results on ASCII separators,
  ASCII-guarded date shapes) or range-checked (`source.get(..)`,
  `is_char_boundary`) before use; `plan_table_edit` validates every
  row/column against the parsed table before indexing. Date slicing in
  `tasks_query::date_parts` is safe because the `-` bytes at fixed
  positions are char boundaries.
- `crates/pkm-vault-fs/src/batch.rs` `unreachable!`s (543, 788, 979,
  1071, 1106, 1397, 1818–1821) — dispatch invariants over the internal
  `Prepared`/`BatchOperation` enums after the save, not over file
  contents. `batch.rs:341` lock expect: `lock_with(true)` returns
  `Some` whenever it succeeds (it only returns `None` for a missing
  file when `create` is false). `batch.rs:940,1076…` journal entry
  indexing: the journal length is validated against the request
  (`invalid batch journal`) before indexing.
- `crates/pkm-vault-fs/src/moves.rs:201,239` — map insert-then-get and
  an explicit `base.is_none()` rejection precede the expects.
  `moves.rs:423,447` `updates[0]`: groups are built by pushing into
  `or_default()` entries, so a group is never empty.
- `crates/pkm-vault-fs/src/daily.rs:130` — `page.last()` under
  `more = selected.len() > limit >= 1`, so the page is non-empty.
- `crates/pkm-vault-fs/src/staging.rs:63,90` — `name.take()` on a
  `Named` staging file whose name is set at construction and taken
  exactly once at commit/replace.
- `crates/pkm-vault-fs/src/vector_store.rs:186` — `length - header.length`
  behind `decode_header` (CRC-checked library header in
  `pkm-retrieval`); a short/torn file fails the header decode and takes
  the rewrite path instead. Vector cache files are app-private derived
  data, never parsed for trust.
- `crates/pkm-vault-fs/src/linux_metadata.rs:83` — `names[..length]`
  where `length` is the `flistxattr` result bounded by the buffer the
  kernel was given.
- `crates/pkm-sync/src/engine.rs:1172,1233` — `current.expect("in flight
  means present")`: `in_flight` is only `Some` when a local revision
  was found at that path, and `current` is re-read from the same local
  map immediately before (`current.or_else(|| local.get(&at))`).
  `engine.rs:1508` — a collision loser by construction has another
  live file at the same folded key (the winner). `engine.rs:2002` —
  key just listed from the same map. `engine.rs:2110` — every `Change`
  variant supplies bytes or inherited/tombstone content by construction.
- `crates/pkm-sync/src/envelope.rs:129,285` — the current epoch is in
  the ring by `with_current`/`set_current` construction (reads use
  `key()` → `EnvelopeError`); the 8-byte length slice comes from
  `split_at(LENGTH)` on a successfully decrypted payload, and a forged
  huge length is rejected by the `length > rest.len()` check before
  `sealed_len` is evaluated. `sealed_len(usize::MAX)` itself would
  overflow, but no caller passes an unbounded length: `seal` checks
  `CHUNK_SIZE` first and `open` checks `MAX_BLOB` first.
- `crates/pkm-sync/src/naming.rs:32` — `free_numbered` iterates
  `(2..)` over an in-memory taken-set smaller than any realistic count;
  exhausting it needs 2^64 taken names.
- `crates/pkm-sync/src/ids.rs`, `pkm-sync-keys` hex parsers — length and
  ASCII-hex checked before slicing; `wrapping.rs` wrap decode checks
  `WRAP_OVERHEAD` bounds before slicing.
- `crates/pkm-sync-server/src/store.rs:1637` — `blob_path` always joins
  vault/bucket/name suffixes, so a parent exists. `body_of` (2101)
  serializes a `Version` of strings/ids/enums — serialization cannot
  fail for these types. Stored `sequence` values reaching `to_sql`
  from the DB are counted up from 0 in `apply_push`; saturation (F4)
  covers the theoretical overflow. (`from_sql` clamping a negative
  stored value to 0 is the F4 fix; a corrupted DB returning sequence 0
  is a data-integrity error the operator sees as missing history, not
  a panic.)
- `crates/pkm-sync-native` — `transport()` expects the CA file was
  checked at load (`config.rs:36`, `service.rs:805`): settings are
  validated when loaded and `transport` is only built from a validated
  `SyncConfig`. Thread-spawn expects (add `service.rs:289,294,299`,
  `setup.rs:466`) are process-resource failures, not data-driven.
  `service.rs:280` `vault.view().expect(...)`: a freshly opened vault
  always has a view.
- `crates/pkm-sync-web` — `unreachable!`s at 696/925/994 are
  exhaustive-match arms over internal enums after validation, not data.

## Summary

- Fixed (reachable): 8 findings — Medium: F1 comments anchor, F2 table
  row overflow, F3 sheet padding, F4 sync-server sequences, F5 glob
  recursion/exponential. Low: F6 journaled pinned base, F7 resume link
  ranges, F8 `read_range` context overflow.
- Documented-only: the internal-invariant sites listed above (invalid
  host input is already turned into typed errors on those paths).
