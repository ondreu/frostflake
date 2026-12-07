# Lossless syntax tree for notes (`pkm-syntax`)

Status: design for review (Iris and the user), December 7. Phase A is a
self-contained work package that another agent can build. Nothing here
changes how notes are written: every write stays a byte patch against the
original bytes.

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
or the other way round. Each feature added (tables, tasks, properties,
callouts, date links, canvas links) adds another place that can disagree.
The bugs Iris found in the merge (word merges inside `$$`, inside a fence in
a quote, inside inline math) were this kind of bug.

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
  Pele still draws it. A visual Mermaid editor (user request, December 7;
  inspiration: the Volcanic Obsidian plugin) is a separate feature that
  writes the fence content as one byte patch.
- **Canvas (`.canvas`) and Excalidraw:** separate file formats (JSON, and
  Excalidraw's Markdown wrapper with a JSON or compressed drawing block) with
  their own parsers (`pkm-core/src/canvas.rs`, `packages/ui/src/excalidraw.ts`).
  For an Excalidraw `.md` file the tree covers the Markdown wrapper
  (frontmatter, `%%` sections, the drawing fence); the drawing data stays
  with its own parser. Text cards inside a canvas are Markdown and use the
  tree.
- **Tables:** the tree gives rows and cells with exact ranges, which both the
  inline table in the preview and a full-screen grid for Markdown tables
  (today the grid opens only CSV files) edit by cell patches. Formula lines
  and formula text in cells, in the syntax of the spreadsheet plugin chosen
  later, are tokens of the table node; **evaluating** formulas is a separate
  formula engine in the core (planned after phase A), not part of the parser.
- **HTML embeds:** the tree marks HTML blocks and inline HTML (in scope
  already). Rendering them is a separate, security-sensitive feature
  (a sandboxed frame without scripts or same-origin access by default,
  under the app's strict content security policy).

## Phase A: the tree (the work package)

### Deliverables

1. A new crate `crates/pkm-syntax` in the workspace:
   - `parse(source: &str) -> Tree`. Never fails and never panics; anything it
     does not recognize is text.
   - A lossless tree: nodes with a kind, a byte range, and children; leaf
     tokens cover every byte (markers, whitespace, line endings, and text
     are tokens too).
   - Queries the consumers need (see **API**).
   - A compact JSON export of the tree, or of a byte range of it, for the
     web and Android UI.
   - Builds for `wasm32-unknown-unknown` with no I/O, no threads, and no
     system time.
2. `pkm-core::blocks::blocks` reimplemented as a projection of the tree,
   with `crates/pkm-core/tests/blocks.rs` passing. Any test whose expected
   output changes because the old splitter was wrong goes in a list in the
   PR with the reason, for review; no test is deleted.
3. A WASM export in `pkm-web` (`pkm_syntax`, the same C ABI and status
   convention as `pkm_blocks`) and its TypeScript wrapper in
   `apps/web/src/core.ts`, with a case in `scripts/web_core_abi.mjs`.
4. Tests and tools (see **Acceptance**), and a section in
   `docs/verification.md`.

Out of scope for phase A: moving the other consumers onto the tree
(phase B), HTML rendering in the product, the Tiptap editor, incremental
reparsing (the API must allow it later; see **Design constraints**), and YAML
semantics beyond top-level keys.

### What it parses

Positions are UTF-8 byte offsets into the original source, BOM included.

- **Document level:** a UTF-8 BOM; YAML frontmatter (`---` on the first line,
  closed by `---` or `...`), with top-level entries as nodes: key, value,
  comment lines, and the byte range of each, so a property edit and the
  per-key merge can target one entry. Block scalars (`|`, `>`) and flow
  values stay one value node; YAML meaning stays in `pkm-retrieval`
  (`yaml-rust2`).
- **CommonMark 0.31.2 blocks:** paragraphs, ATX and setext headings,
  thematic breaks, block quotes, bullet and ordered lists with tight/loose
  information, fenced and indented code (info string as a node), HTML blocks
  (all seven kinds), link reference definitions, blank lines.
- **GFM:** tables (header, delimiter row, rows, cells with byte ranges,
  escaped pipes), task list items (the checkbox byte), strikethrough,
  autolink literals.
- **Obsidian and common extensions:** wikilinks and embeds
  (`[[note#heading^block|alias]]`, `![[...]]`, with target, heading, block,
  and alias ranges), tags (`#tag/sub`, the rules `metadata::tags` uses
  today: not a heading, not `#123`), comments (`%% ... %%`, inline and
  block), highlights (`==text==`), callouts (`> [!type]+ Title`), block IDs
  (`^id` at the end of a block), inline fields (`key:: value`, which the
  preview shows today), footnotes (references and definitions), and math
  (`$...$`, `$$...$$`, block and inline).
- **CommonMark inlines:** code spans, emphasis and strong emphasis (the
  delimiter-run algorithm), links and images (inline, full, collapsed, and
  shortcut references), autolinks, raw HTML, entities, backslash escapes,
  and hard and soft line breaks.
- **Line endings:** LF, CRLF, and lone CR are tokens of their own and are
  never changed. Tabs follow CommonMark's column rules.

Where Obsidian and CommonMark disagree, the tree follows what Obsidian shows,
because these vaults are Obsidian-compatible; each such case is listed in the
crate's documentation with a test.

### API

A sketch; the builder may change names, not capabilities.

```rust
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
    pub fn to_json(&self, range: Option<std::ops::Range<usize>>) -> String;
}

// Queries the consumers in phase B need, built on the tree:
pub fn frontmatter(tree: &Tree) -> Option<FrontmatterNode>;   // entries with ranges
pub fn links(tree: &Tree, source: &str) -> Vec<Link>;         // wikilinks, embeds, Markdown links
pub fn tags(tree: &Tree, source: &str) -> Vec<Tag>;            // with ranges
pub fn tasks(tree: &Tree, source: &str) -> Vec<Task>;
pub fn headings(tree: &Tree, source: &str) -> Vec<Heading>;
/// Byte ranges where text is prose (word merges and inline tags allowed):
/// not code, math, HTML, comments, frontmatter, table syntax, or link targets.
pub fn prose_ranges(tree: &Tree) -> Vec<std::ops::Range<usize>>;
```

`Kind` separates node kinds (Document, Frontmatter, FrontmatterEntry,
Heading, Paragraph, List, ListItem, Quote, Callout, Table, TableRow,
TableCell, Fence, IndentedCode, HtmlBlock, MathBlock, Comment, Footnote...,
and inline kinds) from token kinds (Text, Marker, Whitespace, LineEnding,
Escape, Entity...).

### Design constraints

- **Lossless by construction.** Tokens tile the source with no gaps or
  overlaps; there is no "print" step that could differ.
- **No new runtime dependencies in `pkm-core`'s path** without review:
  `pkm-syntax` should depend on nothing beyond `std` (or `unicode-*` crates
  already in the workspace). Parser crates may be dev-dependencies for
  differential tests.
- **Linear time.** No input may take super-linear time, including the
  pathological cases in CommonMark's `test/pathological_tests.py` (deep
  nesting, many unclosed brackets or emphasis markers, long backtick runs).
  Limit nesting depth (for example 128); deeper text is text.
- **Ready for incremental reparsing later:** block structure must allow
  reparsing from the start of the enclosing top-level block after a patch.
  Phase A only documents how; it does not build it.
- **Deterministic.** The same bytes give the same tree on every platform,
  in native code and WASM (the merge depends on it).
- **Shared by every app.** The UI gets the tree through the host (desktop
  command, WASM on web and Android); TypeScript must not grow a second
  parser.

### Build or wrap

Two ways to build phase A; the builder decides after a one-day spike and
records why in this file:

1. **Own parser** (preferred if the spike shows wrapping is awkward): a
   hand-written block parser plus the CommonMark inline algorithm, producing
   the tree directly.
2. **Wrap `pulldown-cmark`** (event offsets, GFM, math, wikilinks, footnotes,
   YAML metadata blocks), filling the gaps between event ranges with tokens
   and adding the remaining extensions (tags, `%%` comments, highlights,
   callouts, block IDs, inline fields, frontmatter entries) in a second
   pass. Cheaper, but the spike must show that its ranges are exact for
   nested containers (quotes inside lists) and that the extensions fit
   without re-scanning text in ways that can disagree with it.

Either way the acceptance below applies.

### Acceptance

All with synthetic notes in English; nothing from a real vault.

1. **Lossless:** for every test input and every fuzz input, the tokens tile
   the source exactly, and every node's range equals the union of its
   children's. Property tests (proptest) and a `cargo fuzz` target; CI runs
   the property tests, and the fuzz target runs for at least 30 minutes once
   before review, with the result recorded.
2. **CommonMark conformance:** the spec examples of CommonMark 0.31.2 and the
   GFM extensions (tables, task lists, strikethrough, autolinks), compared
   through a test-only HTML renderer. Target: every example passes; any
   exception is listed with the reason (for example an intentional Obsidian
   difference).
3. **Obsidian fixtures:** at least 60 synthetic cases for the extensions
   above, including their interactions (a wikilink in a table cell, a tag in
   a callout, `%%` around a fence, math inside a list, a fence inside a
   quote inside a list, CRLF throughout, a BOM with frontmatter).
4. **Agreement cases:** every case in the current tests of `blocks.rs`,
   `merge.rs` (`prose_mask` cases), `metadata.rs` (tags, links, tasks,
   frontmatter), and `units.ts` (`inline`) expressed as a tree test, so
   phase B starts with the expected answers. Where today's parsers disagree,
   the test states which answer is right and why.
5. **Differential:** on generated documents, block structure and link
   destinations agree with `pulldown-cmark` (dev-dependency) except in listed
   extension cases.
6. **Performance:** a 1 MB synthetic note parses in under 50 ms natively and
   under 150 ms in WASM in Chromium on the session machine; the pathological
   cases each finish in under 100 ms; record the numbers. `pkm_web.wasm`
   (1.28 MB today) grows by at most 200 KB.
7. **Editor parity:** `blocks()` on the tree passes the existing tests, and
   `scripts/web_checks.sh` and `scripts/desktop_checks.sh` pass unchanged.
8. `scripts/check.sh` passes; results in `docs/verification.md` and the dated
   history in `plan.md`.

### Hand-off notes for the builder

- Read `AGENTS.md` first (English everywhere; push to `origin/main` only
  after `scripts/check.sh` passes; record verification runs).
- Work only in `crates/pkm-syntax`, `crates/pkm-core/src/blocks.rs` (the
  projection), `crates/pkm-web` (one export), `apps/web/src/core.ts`,
  `scripts/web_core_abi.mjs`, the docs, and the workspace `Cargo.toml`.
  Other work continues on `main` in parallel (sync setup in the desktop and
  web apps); rebase often, and do not change other consumers in phase A.
- Commit in small steps that each pass `scripts/check.sh`.

## Phase B: moving consumers onto the tree (after phase A)

In this order, each with its old tests kept and the agreement cases from
phase A as the expected answers:

1. `pkm-retrieval::metadata` (`tags`, `links`, `tasks`, `frontmatter`,
   `relative_targets`, `edit_frontmatter`) on the tree's queries; search,
   tasks, bases, graph, backlinks, and link updates follow automatically.
2. `pkm-core::merge`: `prose_mask` from `prose_ranges`, frontmatter merges
   from the frontmatter entries. Bump `MERGE_ALGORITHM`, because the masks
   change.
3. The preview: `units.ts` `inline` and `properties` replaced by tree data
   from the host; tables from table nodes.
4. Remove the old parsers.
5. Later: incremental reparsing for the editor, and the Tiptap editor on
   the tree.

## Open questions

- Build or wrap (decided by the spike above).
- Which Obsidian behaviors to match where they differ from CommonMark; the
  builder lists each one found, and the user and Iris confirm.
- Whether the frontmatter entry layer should also cover nested YAML keys
  (needed for nested properties in bases), or top-level keys only for now.
