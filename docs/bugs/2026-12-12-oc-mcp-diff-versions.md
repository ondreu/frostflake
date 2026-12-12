# MCP `diff_versions` tool (2026-12-12)

## Tool

`diff_versions` (read-only) is a new MCP tool in `crates/pkm-mcp/src/main.rs`.
It diffs two retained note versions, or one retained version against the
note's current text, and returns a unified diff:

- Input: `path`, `revision_a`, optional `revision_b`. Omitting
  `revision_b` diffs `revision_a` against the note's current text and
  returns the current revision as `revision_b`.
- Output: `path`, `revision_a`, `revision_b`, `identical`, `diff`.
  The diff is a unified diff with 3 lines of context per hunk: `--- a/<path>` /
  `+++ b/<path>` header, `@@ -a[,n] +b[,n] @@` hunk headers, `-` removed,
  `+` added, ` ` unchanged lines. Identical sides yield an empty `diff`
  and `identical: true`.
- Errors, by code: `no_history` (vault does not sync), `version_not_found`
  (unknown revision), `note_not_found` (path has no note on disk),
  `too_long` (more than `pkm_core::compare::MAX_COMPARE_LINES` 20_000
  lines together). CRLF and a leading BOM are not compared, matching
  `pkm_core::compare::compare_lines`.
- The tool stays registered without a sync replica (unlike
  `list_note_versions` / `read_note_version`, which are removed then):
  without history it answers the typed `no_history` error. It is
  `read_only_hint = true` and offered in both write modes; it writes
  nothing and is never audited, like the other history reads. The
  description states the diff is line-based and loses the exact byte
  offsets `edit_note` needs.

This closes gap #3 in `docs/design/mcp-tool-gaps.md` ("version diff
(Frostflake can read both versions but has no diff tool)", ranked #5 in
the top 10): an agent that could already read two versions with
`list_note_versions` + `read_note_version` now gets the change between
them in one call, as a prerequisite for explain/undo-style tools.

## History source used

Per `docs/design/mcp-tool-gaps.md` §4 (`diff_versions`: "uses history
reads", effort S, no new core work), the tool reuses the existing
history path — no new storage, index, or format:

- `pkm_vault_fs::Vault::read_note_version(&dyn HistorySource, path, revision)`
  for both sides. In production the source is `McpHistory(Option<Replica>)`:
  `SyncService` (server sync, `--sync`) or `MeshService` (mesh, `--mesh`),
  exactly as `list_note_versions` / `read_note_version` already do.
  With no replica it answers `HistoryError::NoHistory`, surfaced by the
  vault façade as `no_history`.
- The current-text side (when `revision_b` is omitted) is
  `Vault::read_note(path)`, whose returned revision is reported as
  `revision_b`.
- The line comparison reuses `pkm_core::compare::compare_lines`
  (`Side::Same` / `Note` / `Copy`), the same compare the conflict-copy
  review uses; `unified_diff` in `crates/pkm-mcp/src/main.rs` only
  formats those lines into hunks with 3 lines of context. Its
  `MAX_COMPARE_LINES` cap becomes the typed `too_long` error instead of
  a silent refusal.

Tests drive the same façade through a test-only `FakeHistory`
`HistorySource` (`#[cfg(test)]` `history_override` on `Server`), so no
replica is needed to exercise the tool end to end; production code is
unchanged by the override.

## Tests

`scripts/run_heavy.sh --wait -- cargo test -p pkm-mcp` — **72 passed,
0 failed**, including the four new tests in `crates/pkm-mcp/src/main.rs`:

1. `unified_diff_marks_changed_lines_with_three_lines_of_context` —
   exact diff text for a one-line change (3 context lines, truncated
   at the end of the note), identical texts → empty string, CRLF/BOM
   ignored, pure addition at the end, pure deletion at the start,
   two far-apart changes → two hunks, and over-limit lines → `None`.
2. `diff_versions_is_read_only_and_offered_without_sync` — the tool is
   registered with and without writes and without a sync replica,
   carries `read_only_hint = true`, and its description names the
   unified diff and the `no_history` / `version_not_found` codes.
3. `diff_versions_answers_no_history_without_a_sync_source` — a vault
   with no replica answers `no_history` as a structured error.
4. `diff_versions_diffs_two_revisions_and_current_text` — two retained
   revisions via the fake history (header, `-`/`+`/` ` lines, both
   revisions echoed), revision vs current text (`revision_b` filled
   with the current revision, only the appended line added), identical
   sides → `identical: true` with an empty diff, an unknown revision →
   `version_not_found`, a missing note → `note_not_found`, and the
   file on disk byte-identical afterwards (read-only).
5. `diff_versions_too_long_texts_are_refused_by_code` — texts over
   `MAX_COMPARE_LINES` together answer `too_long` instead of a diff.

`scripts/smoke_mcp.py` now expects `diff_versions` in both the
read-only and the write tool sets, and asserts that on the smoke
vaults (which never sync) a call with the just-read revision answers
the typed `no_history` error and leaves the note's bytes unchanged.
The smoke script was not run in this session (it needs a built server
plus the full smoke rig; the unit tests above cover the tool end to
end, and the dispatcher runs the gate on the exact commit).

Note on the first run: the build failed in `aws-lc-sys` with
"Disk quota exceeded" writing compiler temporaries under the system
temp directory (the /var/home quota), unrelated to this change. The
tests were re-run with `TMPDIR` pointed at a directory inside this
checkout, through the same `scripts/run_heavy.sh --wait` wrapper, and
passed.

## Deviations

- The gap table sketches `path, rev_a, rev_b? -> unified diff + changed
  blocks`. Shipped: a plain unified diff only, no changed-block list —
  the diff text already carries the changes line by line, and block
  ids need the stable block addressing the sequencing notes defer.
- The previous worker's uncommitted edits did not compile: a missing
  type annotation on the `vault_result` error path in `diff_result`,
  and three tests moving `result.structured_content` before borrowing
  it in the assert message. Fixed in the new code only (explicit
  `Err::<serde_json::Value, _>`, `.as_ref()` in the asserts).
- One test expectation was wrong, not the code: the "missing note"
  case was asserted as `version_not_found` (comment: "ghost revision
  is unknown to the fake history first"), but the actual answer is
  `note_not_found` — the vault refuses the history read for a path
  with no note on disk, so the current-text read is never reached.
  The assertion and comment now state that. The tool description
  already promised `note_not_found` for a note that no longer exists,
  which this matches.
- Nothing else changed: no core, vault-fs, sync, or format changes;
  `list_note_versions` / `read_note_version` only switched to the new
  `history_source()` accessor, which returns the same `McpHistory`
  source in production.
