# New-features bug hunt — 2026-12-11

Property tests (proptest, seeds kept in `*.proptest-regressions`) and
targeted edge cases for the features merged on 2026-12-11: rename/move/
delete link planning (A), attachment import (B), vault seeding (C), and
`createNote` titles (D). Synthetic vaults only. Fixes are small and each
carries a test that was red before the fix (recorded below); larger
findings stay open with a minimal reproduction.

New test suites:

- `crates/pkm-retrieval/tests/bughunt_link_props.rs` (A, planner)
- `crates/pkm-vault-fs/tests/bughunt_moves.rs` (A, Vault integration)
- `crates/pkm-core/tests/bughunt_attachment_props.rs` (B, core planner)
- `crates/pkm-vault-fs/tests/bughunt_import_props.rs` (B, Vault import)
- `crates/pkm-vault-fs/tests/bughunt_create_props.rs` (D, titles)

Dev-dependencies added for the new suites: `proptest` and
`pkm-template` (vault-fs tests), `tempfile` was considered for pkm-core
but the vault-integration import tests live in pkm-vault-fs instead, so
pkm-core gained no new dependency. `Cargo.lock` updated.

## A. Rename/move/delete with link updates

### A1. Parentheses in Markdown link targets were percent-encoded by the planner — FIXED

- Repro (red run, proptest minimal case): vault `Plan.md`,
  `Research/a (draft).md`; `Plan.md` contains
  `[t](Research/a%20(draft).md)`. Renaming `Plan.md` away and back
  rewrote the link to `Research/a%20%28draft%29.md` — the round trip was
  not byte-identical.
- Cause: `encode_markdown` in
  `crates/pkm-retrieval/src/link_update.rs` encoded `(` and `)` as
  `%28`/`%29` whenever the original link contained a `%`. The syntax
  parser and Obsidian both accept literal parentheses when the target
  has no title part, and the planner's own candidate check (re-parse and
  resolve) passes either way, so the encoding was gratuitous churn: a
  rename-then-rename-back cycle changed bytes outside the moved note's
  own link text.
- Fix: stop encoding parentheses; space, `%`, `#`, `<`, `>` are still
  encoded. Links that were written with `%28`/`%29` by other tools
  still resolve (percent-decoding) and are simply not rewritten on a
  rename that does not touch them.
- Test: `rename_preserves_resolution_and_bytes` (proptest, kept seed
  `cc 68081fa2…`) plus
  `rename_then_back_restores_percent_encoded_markdown_link` (green
  before and after; pins `%20` style preservation).
  Red run recorded on the Bazzite desktop (run_heavy, 2026-12-11):
  `bughunt_link_props` 6 passed / 1 failed with the minimal case above;
  after the fix 7/7 passed.

### A2. Rename-then-rename-back is not byte-identical for path-styled wikilinks — OPEN (documented)

- Repro (proptest minimal case, kept seed in
  `bughunt_link_props.proptest-regressions`): notes `Spills.md`,
  `Research/Spill kit.md`, `Daily/Spills.md`,
  `Archive/2026/Spills.md`. `Spills.md` contains
  `[[Research/Spill kit#Steps|the steps]]`. Renaming `Spills.md` away
  and back rewrites that link to the bare form
  `[[Spill kit#Steps|the steps]]` on the way back: resolution is the
  same file, bytes outside the link span are untouched, but the link
  text differs from the original.
- Cause: each planner step preserves the style of the link as written
  in that step. A bare wikilink candidate is preferred when it resolves
  uniquely, so a full-path link can collapse to the bare name on the
  return trip (and vice versa). This is the planner's documented
  shortest-style handling, not corruption: no link changes meaning.
- Status: open, by design decision needed. The property suite asserts
  the weaker invariant (same resolution, identical non-link bytes)
  plus byte-for-byte cases where style is pinned (Markdown links,
  heading/block wikilinks, and the Vault-level round trip in
  `bughunt_moves.rs`, which passes byte-for-byte for its fixtures).

### A3. Delete does not report canvas file cards it breaks — OPEN

- Repro: `Research/Target.md` plus `Maps/Board.canvas` with a file card
  `"file":"Research/Target.md"`. `preview_batch` for deleting
  `Research/Target.md` returns no `broken_links` entry for the canvas,
  although the card stops showing any file.
- Cause: `plan_broken_links` in
  `crates/pkm-retrieval/src/link_update.rs` takes `_canvases` and
  `_all_paths` parameters and ignores both; `Vault::plan_delete` passes
  empty slices. The doc comment says canvas cards are "not listed". A
  move does rewrite canvas cards (shared planner), so delete reporting
  is asymmetric with move planning.
- Status: open. Fix shape: walk canvases in `plan_delete` /
  `plan_delete_after_delete`, resolve each card's `file` with the same
  exact-then-case-insensitive rule as `plan_canvas_updates`, and append
  a `BrokenLink` per card that showed the deleted file. Kept as a
  failing test (`delete_of_canvas_shown_note_reports_the_canvas_card`)
  to pin the expected behavior; it is `#[ignore]`d with a pointer
  here so the gate stays green while the gap is open — run it with
  `--ignored` to see it fail.

### A-verified (no bug found)

- Wikilinks `[[a]]`, `[[a|alias]]`, `[[a#heading]]`, `[[a^block]]`,
  embeds `![[a]]`, Markdown relative/vault-absolute/`%20`-encoded
  links with and without `.md`: resolution preserved across rename,
  style preserved, bytes outside link spans unchanged (proptest, 256
  cases).
- Links inside code spans, fenced blocks, HTML comments, and
  frontmatter values never change (`frontmatter_link_values_never_change`,
  inert-span assertions in the property).
- Duplicate basenames in different folders: a bare link that would
  start resolving elsewhere after the move is rewritten to the full
  path; a link that already resolved elsewhere is reported as a
  problem (`would_resolve_elsewhere`) instead of being silently
  repointed (proptest resolution check).
- Case-only rename needs no edits and breaks nothing
  (`case_only_rename_needs_no_edits_and_keeps_links`).
- Unicode names and CRLF/BOM notes keep their bytes outside edited
  spans; BOM survives a Vault move and the moved note's own relative
  links keep resolving (`bughunt_moves.rs`).
- Delete reports exactly the resolving inbound links, excluding code
  spans, the deleted note's own outbound links, and links that resolve
  to a same-named note elsewhere (`delete_reports_exactly_the_links_that_break`,
  `delete_reports_broken_links_and_deletes_only_at_revision`).

## B. Attachment import

### B1. Collision suffix could push a name at the length limit over it — FIXED

- Repro: import `aaaa…a.png` (251-char stem, 255 UTF-16 units total —
  accepted) when that name is already taken. The planned
  `aaaa…a 1.png` is 257 units: over the portable segment limit on
  every platform, so the write failed with a raw filesystem error
  instead of a clean plan.
- Cause: `unique_attachment_path` in
  `crates/pkm-core/src/attachments.rs` appended ` 1` before the
  extension without checking the resulting length.
- Fix: truncate the stem (char boundary, no trailing dot/space) so
  stem + suffix fits `MAX_SEGMENT_UTF16` (255).
- Test: `import_very_long_name_at_limit_then_collision_stays_valid`
  (red before the fix — the import errored; green after).
  Also covered by the `unique_path_never_collides` property, which now
  additionally asserts the planned name passes
  `check_attachment_name`.

### B-verified (no bug found)

- Every `attachmentFolderPath` form: `/` (root), `./` (beside the
  note), `./sub` (note subfolder), named vault-relative, missing
  `.obsidian/app.json`, malformed JSON, non-string value — missing or
  malformed falls back to `Attachments/`; traversal/hidden values are
  refused (`obsidian_folder_every_form`, `plan_attachment_folder_forms`,
  `import_with_malformed_or_missing_app_json_uses_default_folder`).
- Collisions: `name 1.ext` sequence, case-insensitive filesystems
  simulated via the portable key (`Pixel.PNG` blocks `pixel.png`),
  NFC/NFD unicode collision (`café.png` vs `cafe\u{301}.png`).
- Refused names: traversal/separators, hidden (`.*`), empty, reserved
  Windows names (`CON`, `con.png`, `NUL.txt`, `aux`, `COM1`, `lpt9`),
  trailing dot/space, leading space, `:`, `< > " | ? *`, control
  chars, >255 UTF-16 units (incl. emoji counting).
- Import never overwrites (exact bytes verified per file), never
  follows a symlinked target folder (refused, nothing written outside
  the vault), and a symlinked candidate name counts as taken.

### B2. A hostile `attachmentFolderPath` refuses the whole import — DOCUMENTED (intended)

- `{"attachmentFolderPath": "../x"}` (and hidden variants) make
  `obsidian_attachment_folder` return `InvalidName`, which the Vault
  propagates: the import writes nothing. Malformed JSON instead falls
  back to the default folder. The asymmetry is deliberate (a readable
  but escaping setting is a vault-config error, not a missing one);
  recorded here because the core doc comment says "anything else names
  no folder". No code change.

## C. Vault seeding — SKIPPED (not on main)

`pkm_objects::seed::seed_plan` and `Vault::seed` do not exist on
`origin/main` (`iris/t6-seeding` is unmerged). Per task scope, C is
skipped; revisit when the seeding branch merges.

## D. createNote titles

### D-verified (no bug found beyond A/D notes below)

- Forbidden characters `/ \ : * ? " < > |` become `-`; `# ^ [ ]` and
  controls become spaces; runs of whitespace collapse.
- Leading dots/spaces and trailing dots/spaces are trimmed; `...`,
  `***`, blank, and `/`-only titles are refused `invalid_title` with
  nothing written (plain and template paths alike).
- Reserved titles (`CON`, `nul.md`, `COM1`) gain the `_` prefix;
  very long titles truncate to 120 bytes at a char boundary without a
  trailing dot/space and land on a portable path.
- Titles that sanitize to the same file name (`a/b`, `a-b`, `a\b`,
  `A-B`) refuse `exists` on the second create; the first file's bytes
  are untouched. The heading keeps the caller's title as written.
- Folder traversal in the `folder` argument (`../evil`, `.obsidian`,
  `a//b`) refuses `unsafe_path`.
- Templates with missing variables keep unknown `{{name}}` literal
  (daily-template semantics) while `{{title}}`/`{{date}}`/`{{time}}`
  render — pinned by
  `create_note_template_missing_variables_are_kept_literal`.
- Property: `file_name_part` output (plus `.md`) always passes
  `portable::check_segment`, and is idempotent, over arbitrary UTF-8
  titles (proptest, 256 cases).

### D1. Emoji-only titles are refused — DOCUMENTED (intended)

- `create_note("😀🎉", …)` refuses `invalid_title` because the rule
  requires at least one alphanumeric character. Nothing is written.
  Obsidian allows emoji-only file names; whether to relax the rule is
  a product decision. Pinned by
  `create_note_emoji_only_title_is_refused_cleanly`.

## Gate

- Full checks on the final commit: GitHub Actions `check.yml` on
  `iris/bughunt-new` (run recorded in the task report) — all six jobs
  (check, web, desktop, docker, windows, supply-chain).
- Focused suites were also run on the Bazzite desktop through
  `scripts/run_heavy.sh` during the hunt; red runs for A1 and B1 are
  quoted above.
