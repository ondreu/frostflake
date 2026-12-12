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

### A2. Rename-then-rename-back is not byte-identical for path-styled wikilinks — FIXED (2026-12-12)

- Repro (proptest minimal case, kept seed in
  `bughunt_link_props.proptest-regressions`): notes `Spills.md`,
  `Research/Spill kit.md`, `Daily/Spills.md`,
  `Archive/2026/Spills.md`. `Spills.md` contains
  `[[Research/Spill kit#Steps|the steps]]`. Renaming `Spills.md` away
  and back rewrote that link to the bare form
  `[[Spill kit#Steps|the steps]]` on the way back: resolution is the
  same file, bytes outside the link span are untouched, but the link
  text differs from the original.
- Cause: when the moved note's own outbound path-styled link still
  resolved to the same file after the move, the planner emitted no
  edit (correct for that step), but on the return trip the link was
  rewritten to the bare name because a bare candidate is preferred
  whenever it resolves uniquely — so a full-path link collapsed to
  the bare name on the way back, and vice versa when a bare link had
  to be escalated to a path on the way out.
- Fix (December 12 decision: a link keeps the form it was written
  in): `candidates` in `crates/pkm-retrieval/src/link_update.rs`
  returns only the full path for a path-styled wikilink — never
  shortened — and for a bare wikilink the destination's suffixes
  shortest-first (bare name, then `Folder/Name`, …, full path last),
  so an escalation forced by ambiguity writes the shortest
  unambiguous path. The planner's re-parse-and-resolve check picks
  the longest correct candidate when the short ones resolve
  elsewhere.
- Tests: the property now asserts byte identity for the round trip,
  except for links the outward trip itself escalated from bare to
  path in the moved note (same-folder competitor moved away and
  back): by the decision they come back in the path form they had
  after the outward trip, and the property asserts exactly that
  exemption and nothing else. Named tests:
  `path_styled_wikilink_round_trip_is_byte_identical` (the seed
  repro, byte-exact) and
  `bare_link_escalates_to_shortest_unambiguous_path` (suffix, not
  full path). Red runs on the Bazzite desktop (run_heavy,
  2026-12-12): the strengthened property already passed 256 cases
  before the fix except the documented collapse; the two named
  tests were added with it — the suffix test failed first with
  `[[Archive/2026/Sub/Kit]]` where `[[Sub/Kit]]` was expected, and
  passed after. After the fix: `bughunt_link_props` 10/10,
  `link_update` 4/4.

### A3. Delete does not report canvas file cards it breaks — FIXED (2026-12-12)

- Repro: `Research/Target.md` plus `Maps/Board.canvas` with a file card
  `"file":"Research/Target.md"`. `preview_batch` for deleting
  `Research/Target.md` returned no `broken_links` entry for the canvas,
  although the card stops showing any file.
- Cause: `plan_broken_links` in
  `crates/pkm-retrieval/src/link_update.rs` took `_canvases` and
  `_all_paths` parameters and ignored both; `Vault::plan_delete` passed
  empty slices. The doc comment said canvas cards were "not listed". A
  move does rewrite canvas cards (shared planner), so delete reporting
  was asymmetric with move planning.
- Fix (December 12 decision, symmetric with move): `plan_broken_links`
  walks the canvases it is given, resolves each card's `file` with the
  same exact-then-case-insensitive rule as `plan_canvas_updates`
  (first in sort order among case variants), and appends a
  `BrokenLink` per card that showed the deleted file — `path` and
  `target` as for a note link, `link` the file's JSON string literal
  as written, span that literal. `Vault::plan_delete` and
  `plan_delete_after_delete` collect every canvas and every file path
  on the walk (the deleted path is re-added after the delete, as for
  note links). The web FFI request gained optional `canvases` and
  `all_paths` (web `planBrokenLinks` and the browser host pass the
  vault's canvases and paths); desktop and MCP already render
  `broken_links` generically and needed no shape change.
- Tests: `delete_of_canvas_shown_note_reports_the_canvas_card`
  un-ignored (Vault level, preview), plus
  `delete_reports_canvas_file_cards_pure_planner` (exact and
  case-differing cards reported; a card showing another file is not;
  spans are the file literals). Red run on the Bazzite desktop
  (run_heavy, 2026-12-12): both failed before the fix — the pure
  planner returned only the note link, `[Daily/A.md Target]`, where
  the two canvas entries were expected; the Vault preview returned
  no canvas entry. After the fix: `bughunt_moves` 3/3.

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
