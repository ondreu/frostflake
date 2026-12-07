# Lossless syntax tree for notes (`pkm-syntax`)

Status: **ready for a builder** (December 7). The design was reviewed by
Iris (her edits are applied) and scoped with the user. Phases A0 to A2 are
the builder's work package. Nothing here changes how notes are written:
every write stays a byte patch against the original bytes.

## Why

Markdown is currently read by several independent hand-written parsers,
each with its own idea of where code, frontmatter, and prose are:

| Parser | Where | Used for |
| --- | --- | --- |
| Block splitter | `pkm-core/src/blocks.rs` | Editor units (byte ranges, headings, list items, tasks) for desktop, web, and Android |
| Prose mask, frontmatter keys | `pkm-core/src/merge.rs` (`prose_mask`, `merge_frontmatter`) | Where the three-way merge may merge word by word |
| Metadata | `pkm-retrieval/src/metadata.rs` (`prose_lines`, `code_spans`, `frontmatter`, `tags`, `links`, `tasks`, `edit_frontmatter`) | Search, tags, tasks, bases, graph, backlinks, link updates on move, property edits |
| Inline renderer and properties | `packages/ui/src/units.ts` (`inline`, `properties`, `tableCells`) | The live preview (TypeScript, a separate implementation) |

They disagree. For example, `metadata::prose_lines` switches fenced code on
and off at any line starting with three backticks or tildes, whatever the
opening fence's character and length, and does not see fences inside
quotes. `merge::prose_mask` matches the fence character and length and looks
past quote markers. So a note can show a tag that the merge treats as code,
or the other way round. The bugs Iris found in the merge (word merges inside
`$$`, inside a fence in a quote, inside inline math) were this kind of bug.

What is missing is **one parser that every consumer shares**: a lossless
concrete syntax tree (CST). Not an AST printed back to Markdown: printing an
AST normalizes list markers, escapes, spacing, tables, and line endings, and
would break the byte-preservation guarantee. In a lossless tree every byte of
the note belongs to exactly one leaf token, so concatenating the leaves gives
back the input exactly, by construction. Edits stay byte patches; the tree
only says which bytes mean what.

The user agreed on December 7 that existing code can be reworked as needed,
sooner rather than later.

## What the tree is and is not

The tree **renders nothing**. It says which bytes of a Markdown note are what
(a heading, a table cell, a wikilink, a fenced block and its language), and
every renderer and editor reads that instead of parsing on its own.

- **Mermaid:** the tree marks a ` ```mermaid ` fence and its content range;
  Pele still draws it. A visual Mermaid editor is a separate, later feature
  that writes the fence content as one byte patch.
- **Canvas (`.canvas`) and Excalidraw:** separate file formats (JSON, and
  Excalidraw's Markdown wrapper with a JSON or compressed drawing block) with
  their own parsers (`pkm-core/src/canvas.rs`, `packages/ui/src/excalidraw.ts`).
  For an Excalidraw `.md` file the tree covers the Markdown wrapper
  (frontmatter, `%%` sections, the drawing fence); the drawing data stays
  with its own parser. Text cards inside a canvas are Markdown and use the
  tree.
- **Tables:** the tree gives rows and cells with exact ranges, which both the
  inline table in the preview and a later full-screen grid for Markdown
  tables (today the grid opens only CSV files) edit by cell patches.
  Formulas are a later feature with a formula engine in the core and a
  syntax of our own; the tree will mark it once that syntax is designed.
- **HTML embeds** (later): a fenced block with the info string `artefact`
  (` ```artefact `) holds HTML that the app shows in a sandboxed frame
  (no scripts or same-origin access by default, under the app's strict
  content security policy). To the tree it is a fence with a language, like
  Mermaid; nothing more is needed in phase A. Raw HTML elsewhere in a note
  stays HTML blocks and inline HTML, as in CommonMark.

Other apps' plugins are inspiration only for these later features; their
syntax and behavior are not copied.

## Phases

| Phase | What | Who |
| --- | --- | --- |
| A0 | Build-or-wrap spike, decision record, no production changes | Builder |
| A1 | Tree core, CommonMark and GFM, `blocks()` as a projection, minimal WASM export | Builder |
| A2 | Obsidian extensions, fixture matrix, hardening, fuzzing, performance | Builder |
| B | Consumer queries and moving consumers onto the tree; old parsers removed | Main session (or the builder, if the user decides) |

If A0 chooses an own parser instead of wrapping, A1 and A2 are re-estimated
and split before work starts; the builder reports back rather than
improvising a parser.

## Phase A0: build or wrap (spike)

Default: **wrap `pulldown-cmark`** (CommonMark, GFM tables, task lists,
strikethrough, autolinks, HTML, footnotes, math, byte-range events), filling
the gaps between its ranges with tokens and adding the remaining Obsidian
syntax as a layer over its text ranges. An own parser is chosen only if the
spike shows that pulldown's ranges or extension points cannot meet the
invariants below; then the builder writes an estimate per component (block
parser, inline parser, GFM, extension layer, test HTML renderer, fixtures,
fuzzing, WASM) and stops for review.

Timebox: one day if the probe corpus and scripts exist, otherwise two. The
spike must show, with a probe corpus checked into `crates/pkm-syntax/spike/`:

- exact byte ranges for quotes inside lists, lists inside quotes, fences
  inside either, tables with escaped pipes, code spans, inline and reference
  links, images, HTML blocks, autolinks, entities, footnotes, and math;
- that pulldown's ranges can be filled with marker, whitespace, trivia, and
  line-ending tokens without gaps, overlaps, or ambiguity;
- that the extension layer runs only inside pulldown's text ranges, with the
  precedence below, and never parses Markdown again or rescans regions whose
  meaning pulldown already decided;
- that `%%` comments and math, which can hide or change Markdown meaning, fit
  without disagreeing with pulldown's block structure;
- identical trees natively and in WASM, with the same limits and fallbacks;
- size and time within the budgets in **Acceptance**.

Record in this file: the decision and why, the pulldown version, license,
enabled options, and the CommonMark and GFM versions it implements.

## Phases A1 and A2: the tree

### Deliverables

1. A new crate `crates/pkm-syntax` in the workspace:
   - `parse(source: &str) -> Tree`: never fails, never panics.
   - The tree (see **Tree contract**), generic navigation, and top-level
     frontmatter entries.
   - A range-scoped JSON export with a schema version, for smoke tests now
     and the UI later.
   - Builds for `wasm32-unknown-unknown` with no imports: no I/O, threads,
     time, randomness, or environment.
2. `pkm-core::blocks::blocks` reimplemented as a projection of the tree (A1),
   with `crates/pkm-core/tests/blocks.rs` passing.
3. A minimal export in `pkm-web` (`pkm_syntax`, the same C ABI and status
   convention as `pkm_blocks`) with a WASM smoke test (size, no imports,
   native and WASM trees equal). The TypeScript wrapper in
   `apps/web/src/core.ts` comes in phase B with its first consumer.
4. Tests and tools (see **Acceptance**), and a section in
   `docs/verification.md`.

### Out of scope for phase A

Consumer queries (`links`, `tags`, `tasks`, `headings`, `prose_ranges`,
frontmatter editing helpers), moving any consumer except `blocks()`, the UI
JSON schema beyond a versioned range export, the TypeScript wrapper, nested
YAML keys, HTML rendering, incremental reparsing, the Tiptap editor, the
formula engine, the Markdown-table grid, `artefact` rendering, and the visual
Mermaid editor. `MERGE_ALGORITHM` does not change in phase A.

### Tree contract

Invariants, each checked by property tests:

- Every byte is in exactly one leaf token; tokens are sorted,
  non-overlapping, and cover `0..source.len()`.
- Each node's range equals the union of its descendants' ranges; no node
  crosses its parent; leaves have no children.
- All ranges are on UTF-8 character boundaries.
- Offsets are `u32`; the tree uses no floats.

Unknown and malformed input: `parse` never fails, and never invents meaning.
Unbalanced fences, unclosed `%%` or math, broken frontmatter, unsupported
syntax, and input past a limit become `Unknown` or `Text` nodes, which
consumers treat conservatively (the merge, for example, treats `Unknown` as
not prose).

Limits, each with a test of what happens past it:

- source size: at most `u32::MAX` bytes (larger input is one `Unknown`
  node);
- nesting depth: 128 (deeper content is text in its enclosing node);
- node count: a documented cap with the same text fallback.

Kinds: the builder writes the full, stable `Kind` list in this file before
A1 ends, split into node kinds (Document, Frontmatter, FrontmatterEntry,
Heading, Paragraph, List, ListItem, TaskMarker, Quote, Callout, Table,
TableRow, TableCell, Fence, FenceInfo, IndentedCode, HtmlBlock, MathBlock,
Comment, FootnoteDefinition, and inline kinds) and token kinds (Text, Marker,
Whitespace, LineEnding, Escape, Entity, and others). Names do not change
after A1 without a schema version bump. The JSON export carries
`SYNTAX_TREE_VERSION`.

API sketch (the builder may change names, not capabilities):

```rust
pub const SYNTAX_TREE_VERSION: u32 = 1;
pub struct Tree { /* arena of nodes; u32 offsets */ }
pub struct NodeId(u32);

pub fn parse(source: &str) -> Tree;

impl Tree {
    pub fn root(&self) -> NodeId;
    pub fn kind(&self, node: NodeId) -> Kind;
    pub fn range(&self, node: NodeId) -> std::ops::Range<usize>;
    pub fn children(&self, node: NodeId) -> impl Iterator<Item = NodeId>;
    pub fn parent(&self, node: NodeId) -> Option<NodeId>;
    /// The deepest node containing `offset`, and its ancestors.
    pub fn path_at(&self, offset: usize) -> Vec<NodeId>;
    /// Leaf tokens in order; their ranges tile `0..source.len()`.
    pub fn tokens(&self) -> impl Iterator<Item = NodeId>;
    pub fn frontmatter(&self) -> Option<NodeId>;
    /// Versioned JSON of the nodes inside `range`, at most `max_bytes`.
    pub fn to_json(&self, range: std::ops::Range<usize>, max_bytes: usize) -> Result<String, TooLarge>;
}
```

### What it parses

Positions are UTF-8 byte offsets into the original source, BOM included.

- **Document level:** a UTF-8 BOM; YAML frontmatter (see **Frontmatter**).
- **CommonMark 0.31.2 blocks:** paragraphs, ATX and setext headings,
  thematic breaks, block quotes, bullet and ordered lists (tight or loose),
  fenced code with its info string, indented code, HTML blocks (all seven
  kinds), link reference definitions, blank lines.
- **GFM** (spec 0.29-gfm): tables (header, delimiter row, rows, cells with
  exact ranges, escaped pipes, code spans in cells, optional outer pipes),
  task list items, strikethrough, autolink literals, footnotes.
- **CommonMark inlines:** code spans, emphasis and strong emphasis, links and
  images (inline, full, collapsed, and shortcut references), autolinks, raw
  HTML, entities, backslash escapes, hard and soft line breaks.
- **Obsidian syntax and common extensions** (precise forms in the fixture
  matrix):
  - wikilinks and embeds: `[[note]]`, `![[note]]`, aliases (`|alias`),
    heading and block subpaths (`#Heading`, `#^id`), links to attachments and
    `.canvas` files, escaped pipes and brackets;
  - tags: `#tag`, nested `#area/topic`, Unicode; not `#123`, not a heading
    marker; today's `metadata::tags` rules are the reference;
  - comments: `%%...%%` inline and across lines;
  - highlights: `==text==`, nesting with emphasis, code, and links;
  - callouts: `> [!type]`, `> [!type]+`, `> [!type]-`, nested callouts, and
    titles with Markdown, links, or tags;
  - block IDs: `^id` at the end of a block;
  - custom task states: any one character in `[ ]` at the start of a list
    item (`[ ]`, `[x]`, `[-]`, `[/]`, `[?]`...), as `metadata::tasks` reads
    them today;
  - inline fields: `[key:: value]` and `(key:: value)` (Dataview syntax that
    the preview and `metadata::tasks` read today; marked as ecosystem
    syntax, not core Obsidian);
  - math: `$...$` and `$$...$$`, block and inline, escaped dollars,
    currency-like text, a lone `$` as text.
- **Line endings:** LF, CRLF, and lone CR are tokens of their own and are
  never changed. Tabs follow CommonMark's column rules.

### Where Obsidian differs from CommonMark

The tree follows Obsidian for these, each with fixtures:

| Text | CommonMark | Tree |
| --- | --- | --- |
| `#tag`, `#area/topic` | text | tag |
| `[[Note]]`, `![[Note]]` | text | wikilink, embed |
| `%%...%%` | text | comment |
| `==...==` | text | highlight |
| `> [!note]` | block quote | callout |
| `^id` at a block's end | text | block ID |
| `[key:: value]`, `(key:: value)` | text | inline field (ecosystem) |
| `$...$`, `$$...$$` | text | math |
| `[^1]` | text (GFM: footnote) | footnote |
| `- [-]`, `- [/]` | text (GFM: only `[ ]` and `[x]`) | task with a custom state |
| frontmatter | thematic break and text | frontmatter |

Any further difference the builder finds is added to this table with a
fixture and confirmed by the user and Iris.

### Precedence

1. Frontmatter is recognized only on the first line (after a BOM), closed by
   `---` or `...`; its content is opaque YAML apart from top-level entries.
2. Fenced and indented code, HTML blocks, math blocks, and `%%` block
   comments are block-level and exclude every inline extension inside them.
3. A callout is a quote whose first line has the callout marker; otherwise
   it is a quote.
4. Code spans exclude everything inside them. Wikilinks and embeds are
   recognized before Markdown links.
5. Tags and inline fields appear only in prose: not in frontmatter, code,
   HTML, comments, link targets, or math.
6. Block IDs are trailing block syntax and never tags or text.
7. Task states are recognized only at the start of a list item;
   checkbox-like text elsewhere is text.
8. `%%` inside code is text; an HTML comment `<!-- -->` stays HTML.

### Frontmatter

Top-level entries only in phase A. A `FrontmatterEntry` has its key range,
value range, and comment ranges. Nested mappings, sequences, block scalars,
and flow collections are one opaque value node; `yaml-rust2` in
`pkm-retrieval` keeps owning YAML meaning. Nested entries come in phase B
only if property editing or bases need them, and a nested edit is never
simulated by splitting a value node. Tests: nested mapping, nested sequence,
block scalar, flow collection, duplicate top-level keys, `...` close, BOM
with frontmatter, CRLF frontmatter, and a value containing `---`.

### Determinism

The merge needs every device to see the same tree:

- no hash-map iteration order, randomness, time, locale, environment,
  platform paths, or locale-sensitive case mapping in tree construction;
- traversal and output ordered by byte offset;
- the same limits, fallbacks, and precedence on every target;
- pulldown's version and features pinned, the same on every target;
- a canonical tree hash, equal natively and in WASM over the whole corpus;
- incremental reparsing (later) must keep these rules.

### Acceptance

All with synthetic notes in English; nothing from a real vault.

1. **Lossless and no panics:** property tests (proptest) for every invariant
   in **Tree contract**, in CI; a `cargo fuzz` target checking no panic and
   the invariants, with a short corpus run in CI and one run of at least 30
   minutes before review, its result recorded.
2. **CommonMark and GFM:** every CommonMark 0.31.2 example and every GFM
   0.29-gfm extension example passes through a test-only HTML renderer.
   A deviation is allowed only as an Obsidian case in the table above, with a
   fixture and a reason.
3. **Fixture matrix,** with a minimum of five cases per extension and per
   interaction: frontmatter (the cases in **Frontmatter**), fences in quotes
   and lists, tables with escaped pipes and code spans, wikilinks in tables,
   tags in callouts, comments around fences, math in lists and callouts,
   block IDs, inline fields, custom task states, footnotes, CRLF throughout,
   and a BOM. Each fixture names its source (Obsidian's documentation or a
   current test).
4. **Agreement cases:** every case in the current tests of `blocks.rs`,
   `merge.rs` (including the `$$`, fence-in-quote, and inline-`$` bugs),
   `metadata.rs`, and `units.ts` (`inline`), at commit `2bb0bda` or later,
   written as tree tests, so phase B starts with the expected answers. Where
   today's parsers disagree, the test says which answer is right and names
   the old parser's bug.
5. **Independent reference:** block structure and link destinations on
   generated documents agree with `comrak` (dev-dependency only) when the
   tree wraps pulldown, or with pulldown when it does not; extension cases
   are excluded and listed.
6. **Determinism:** the canonical tree hash is identical natively and in
   WASM for the whole corpus (fixtures, spec examples, BOM, LF, CRLF, lone
   CR, tabs, Unicode, entities).
7. **Editor parity:** `blocks()` on the tree passes the existing tests, and
   new tests compare both unit ranges and content ranges with the old
   splitter on the fixture corpus; every difference is listed with the old
   splitter's bug. `scripts/web_checks.sh` and `scripts/desktop_checks.sh`
   pass unchanged.
8. **Performance and size,** release build on the session container (record
   the CPU), warm and cold runs, peak memory recorded: a 1 MB synthetic note
   under 50 ms natively and under 150 ms in WASM in Chromium; a 1 MB note of
   pathological constructs (CommonMark's `pathological_tests.py` cases) and
   the depth-limit input each under 100 ms natively. `pkm_web.wasm`
   (1,279,973 bytes raw today) grows by at most 200 KB raw, measured with
   `wc -c` on the release build; the module has no imports.
9. **JSON export:** schema version, stable field order, range-scoped output,
   and a size cap that refuses rather than truncates.
10. **No second parser:** TypeScript gains no Markdown parsing in phase A.
11. `scripts/check.sh` passes for every pushed commit; results in
    `docs/verification.md` and the dated history in `plan.md`.

## Phase B: moving consumers onto the tree

In this order, each keeping its old tests, with the phase A agreement cases
as expected answers:

1. Consumer queries in `pkm-syntax`: `links`, `tags`, `tasks`, `headings`,
   and `prose_ranges` (sorted, merged, conservative: `Unknown`, unclosed
   fences or math, comments, and depth-limited input are not prose).
2. `pkm-retrieval::metadata` on the queries (`tags`, `links`, `tasks`,
   `frontmatter`, `relative_targets`, `edit_frontmatter`); search, tasks,
   bases, graph, backlinks, and link updates follow. Move tests: links inside
   code, comments, frontmatter, HTML, and table cells are never rewritten;
   `append_task` and `set_frontmatter` still plan one byte patch; no consumer
   writes tree output back as Markdown.
3. `pkm-core::merge`: `prose_mask` from `prose_ranges`, frontmatter merges
   from entries, using byte ranges only (never node IDs or arena order).
   `MERGE_ALGORITHM` is bumped in its own commit; older mesh peers refuse to
   sync, as designed.
4. The preview: the TypeScript wrapper and the UI JSON schema; `units.ts`
   `inline`, `properties`, and `tableCells` replaced by tree data from the
   host, through range-scoped queries rather than whole-tree payloads.
5. The old parsers removed.
6. Later features on the tree: incremental reparsing, the Tiptap editor, the
   Markdown-table grid, table formulas, `artefact` embeds, and the visual
   Mermaid editor.

## Working rules for the builder

- Read `AGENTS.md` first: English everywhere; run `scripts/check.sh` before
  every push to `origin/main` (the only remote branch) and verify the remote
  revision; record verification results; add a test that fails without the
  fix for every bug fixed.
- File ownership while the main session works on sync setup in parallel:
  the builder owns `crates/pkm-syntax/**`, `crates/pkm-core/src/blocks.rs`,
  `crates/pkm-core/tests/blocks.rs`, and this file. Shared files, changed in
  small separate commits: the workspace `Cargo.toml` and `Cargo.lock`,
  `crates/pkm-core/Cargo.toml`, `crates/pkm-web/**` (one export),
  `docs/verification.md`, and `plan.md` (append dated lines only). Every
  other file belongs to the main session. Rebase before each push.
- Commit in small steps that each pass `scripts/check.sh`.
- At the A0 decision, and if any acceptance target cannot be met, stop and
  report with evidence instead of lowering the target.
