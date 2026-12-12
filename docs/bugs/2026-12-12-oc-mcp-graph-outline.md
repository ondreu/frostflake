# MCP `backlinks` and `outline` tools — 2026-12-12 (iris/oc-mcp-graph-outline)

Implemented the read-only graph and structure tools proposed as #1 and #2 in
`docs/design/mcp-tool-gaps.md` (audit date 2026-12-12) over existing core APIs.
No core changes; no new storage, index, or format.

## Tools added

Both are `read_only_hint = true`, `open_world_hint = false`, never removed by
capability gating (available read-only and writable), and respect the vault
read scope (a missing/invalid/out-of-scope note fails exactly like
`read_note`, `note_not_found`).

### `backlinks`

- Input: `path` (existing Markdown note), `kind` (`incoming` default,
  `outgoing`, `unresolved`, `all`), `limit` (1–500 per kind, default 100).
- Output: `{path, revision}` plus one `{links, count, truncated}` object per
  requested kind.
  - `incoming`: `Vault::backlinks` (`crates/pkm-vault-fs/src/note_info.rs`) —
    links from any note (including self-links) resolving to `path`, each with
    its `link_context` block context, sorted by path then position, exactly as
    `read_note`'s `include_backlinks` reports them. Fetches `limit + 1` so
    `truncated` is honest.
  - `outgoing`: `Vault::note_metadata` links with `resolved_path` present
    (kind/target/heading/block/alias/byte range + `resolved_path`).
  - `unresolved`: the same links with no resolution — broken wikilinks,
    embeds and relative Markdown links.
- Non-Markdown paths (`.csv`, `.canvas`) return `not_a_note`, matching the
  other note tools.

### `outline`

- Input: `path`, `include_blocks` (default false).
- Output: `{path, revision, headings, frontmatter}` (+ `blocks` when asked).
  - `headings`: from `pkm_syntax::parsed::with_parsed(..).headings()` —
    `level`, plain `title`, `start_byte`/`end_byte`, and `block_id`
    (`{start, end, hash}`, the editor's `BlockId`, via
    `pkm_core::blocks_edit::BlockId::of`) of the containing
    `pkm_core::blocks::blocks` unit. ATX and setext headings both appear;
    headings inside code fences, comments or frontmatter never appear (the
    syntax tree has no heading node there). A heading whose containing block
    cannot be found is dropped (should not happen; blocks tile the note).
  - `frontmatter`: `null` when absent, else `{start_byte, end_byte, keys,
    valid, error}` from `pkm_retrieval::metadata::frontmatter`; `keys` are the
    top-level mapping keys in source order, empty when the YAML is invalid or
    not a mapping (`valid: false`, `error` carries the parse message).
  - `blocks` (only with `include_blocks: true`): every block in source order
    — `kind` (`BlockKind::name()`), `start_byte`, `end_byte`, `block_id`.
- New direct dependency: `pkm-syntax` in `crates/pkm-mcp/Cargo.toml`
  (+ one `Cargo.lock` line), so the tool parses with the shared cached syntax
  tree instead of a second parser.

## Deviations from `docs/design/mcp-tool-gaps.md`

The design sketches are one-liners (`path, kind? -> [{path, anchor, byte
range}]`; `path -> [{level,title,byte range,block_id?}]`); the implemented
shapes above are the concrete choices:

1. `backlinks` wraps each kind in `{links, count, truncated}` instead of a
   flat `[{path, anchor, byte range}]` list, and additionally returns the
   note's `revision` (every other note read returns it). `limit` is per kind,
   clamped 1–500 default 100, with `truncated` reporting overflow — the
   design named no limit. Incoming links reuse the `Backlink` shape of
   `read_note`'s `include_backlinks` (including `link_context`), rather than
   a new `{path, anchor, byte range}` triple. Sorted by path and position, as
   `Vault::backlinks` already sorts.
2. `outgoing` is defined as links resolving to *any existing vault file*
   (notes, sheets, attachments), because `note_metadata` resolution is
   file-based (`resolved_path` may name a `.csv` or attachment); the design's
   "to a note in the vault" wording is approximated by that. `unresolved`
   likewise only covers links the metadata layer extracts (wikilinks,
   embeds, and relative Markdown links with a known extension; external URLs
   and `#anchor`-only links are not note links and never appear in either
   kind).
3. `outline` returns headings nested under `headings`, frontmatter as a
   sibling object, and blocks only on request (`include_blocks`), rather than
   one flat mixed list. Heading range covers the full heading source (setext
   includes the underline line); `block_id` is always present on headings
   (design had it optional). Frontmatter exposes key names plus validity —
   not values — so no property values leak beyond what a caller could read
   with `read_note`, while still answering "which keys does it have".
4. Scope note: `Vault::backlinks` visits in-scope notes only, and
   `note_metadata` fails out-of-scope, so both tools are read-scope filtered
   as the design's Privacy column requires; outgoing targets that resolve to
   an out-of-scope *file* still show their resolved path (resolution is
   against `list_files`, matching `read_note`'s metadata behaviour).

## Tests

- New unit tests in `crates/pkm-mcp/src/main.rs`:
  - `backlinks_reports_incoming_outgoing_and_unresolved_read_only` — both
    tools advertised `read_only_hint`; incoming finds 3 links to
    `Research/Spills.md` (wikilink, relative Markdown link, cross-folder
    wikilink); outgoing 2 / unresolved 1 (`[[Missing]]`) for the linking
    note; `kind: all` returns all three objects; missing note is
    `note_not_found`.
  - `outline_reports_headings_blocks_and_frontmatter_read_only` — ATX, ATX
    with closing hashes, and setext headings (3), `# Not a heading` inside a
    fence excluded; `block_id.hash` is 16 hex digits; heading byte range
    slices exactly `# Title`; frontmatter keys `["tags", "title"]`, no
    `blocks` unless requested; with blocks, `frontmatter`/`heading`/
    `list_item` kinds present; missing note is `note_not_found`.
- Fixes made while finishing the previous worker's uncommitted edits:
  removed a dead `want` closure in `backlinks`; fixed the outline test's
  level assertions (`Value` vs integer tuple mismatch — the test did not
  compile); ran `cargo fmt -p pkm-mcp` (new code was unformatted); tightened
  one hedged smoke assertion (outgoing on the smoke note is exactly empty).
- Verification runs (this checkout, via `scripts/run_heavy.sh --wait`):
  - `cargo test -p pkm-mcp`: 69 passed, 0 failed.
  - `cargo clippy -p pkm-mcp --all-targets --locked -- -D warnings`: clean.
  - `cargo fmt -p pkm-mcp -- --check`: clean.
  - `python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'`: passed
    ("MCP smoke test passed") — exercises both new tools over stdio against a
    BOM/CRLF note (`backlinks` all-kinds: incoming/outgoing empty, unresolved
    `[[Research]]`; `outline` with blocks: `# Today` heading, list-item block).
  - `python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}'
    target/debug/pkm-mcp '{vault}'`: passed (all suites) — covers the
    writable tool-set assertion.
- `scripts/smoke_mcp.py` tool-set: `"backlinks"` and `"outline"` added to both
  the read-only set (line 118) and the writable expected set (line 320),
  matching the 55 implemented `#[tool]` routes minus gating. No other smoke
  script asserts an exact tool set (`smoke_mcp_http.py` only checks subsets).
- Not run: full `scripts/check.sh` (the accepted gate for this branch is CI
  on the exact commit; the runs above cover the touched crate plus the MCP
  smoke harness). Recovery-mode smoke variant not run; it reuses the same
  `smoke()` body and tool sets.

Branch: `iris/oc-mcp-graph-outline`. Committed locally only; not pushed.
