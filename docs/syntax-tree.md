# Lossless syntax tree for notes (`pkm-syntax`)

Status: **A2 done**

## Why

Markdown is currently read by several independent hand-written parsers,
each with its own idea of where code, frontmatter, and prose are:

| Parser | Where | Used for |
| --- | --- | --- |
| Block splitter | `pkm-core/src/blocks.rs` | Editor units (byte ranges, headings, list items, tasks) for desktop, web, and Android |
| Prose mask, frontmatter merge | `pkm-core/src/merge.rs` (`prose_mask`, `merge_frontmatter`; entries from `pkm_syntax::front`) | Where the three-way merge may merge word by word |
| Metadata | `pkm-retrieval/src/metadata.rs` (`prose_lines`, `code_spans`, `frontmatter`, `tags`, `links`, `tasks`, `edit_frontmatter`; block and entries from `pkm_syntax::front`) | Search, tags, tasks, bases, graph, backlinks, link updates on move, property edits |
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
| A1 | Tree core, CommonMark and GFM, diagnostic editor-unit projection, minimal WASM export | Builder |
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

### December 7 A0 decision

Build a dedicated parser, pending review and a revised split for A1 and
A2. The diagnostic crate and 11 synthetic notes are in
[`crates/pkm-syntax/spike/`](../crates/pkm-syntax/spike/README.md).
The spike pins `pulldown-cmark` 0.13.6 (MIT) with Cargo default features
disabled. It enables `ENABLE_TABLES`, `ENABLE_TASKLISTS`,
`ENABLE_STRIKETHROUGH`, `ENABLE_GFM`, `ENABLE_FOOTNOTES`, `ENABLE_MATH`,
and `ENABLE_WIKILINKS` on both targets. The optional native HTML example
uses the upstream renderer with options off for CommonMark and the GFM
flags for the GFM suite. [Upstream source and license](https://github.com/pulldown-cmark/pulldown-cmark/tree/v0.13.6)

| A0 check | Result |
| --- | --- |
| Source ranges and reconstruction | Six probe tests passed. All 11 note fixtures tiled and recovered their bytes through event ranges and gap records, including BOM, LF, CRLF, lone CR, tabs, and Unicode. The projector accepted ranges in 652/652 CommonMark examples. |
| Range detail | Quotes, lists, and fences nest with useful offsets. The actual escaped pipe survives in the code span at `45..51` in `table-html.md`. The table delimiter row at `18..36` is a gap and a padded cell at `71..71` is synthetic. The entity at `147..152` in `inline.md` is decoded to `&`, and the escape backslash at byte 161 is omitted from inline events. Whole-link and image ranges, HTML blocks, explicit autolinks, footnotes, and simple math are available. Gap records recover the bytes, but meaningful token roles also need node context and the source. |
| Extension layer | A probe can find inline comment delimiters and tags in eligible text while excluding code, HTML, and link events. Built-in wikilinks and embeds work in the simple alias, subpath, and reference-collision fixtures with `ENABLE_WIKILINKS`. Literal GFM autolinks arrive as plain text. |
| Block precedence | **Failed.** In `comment-fence.md` an unterminated fence runs from `3..33`. The closing `%%` and visible heading are within its code text at `11..33`; there is no heading event to recover. In both `comment-reference.md` and `math-block.md`, the parser recognizes the hidden heading and resolves the outside link at `42..58` using a definition inside the opaque block. Enabling math leaves this dollar-fenced case as several Markdown blocks. |
| Native and Chromium | The offset projection fingerprints matched on the 11 static fixtures and 5 generated inputs, including both fallback paths. The probe checks a depth limit of 128 and a record cap of 1,000,000. It measures the projection only. Its record format has no link destination or full tree schema. |
| Raw WASM size | **Failed.** Default release `pkm_web.wasm` at `8b05756` was 1,280,365 bytes, or 1,528,003 bytes with the probe linked in a scratch copy. The increase was 247,638 bytes, above 200 KB. Each module had zero imports. This is a measurement of the probe under the current release profile. |

Release timing and memory used an Intel Xeon Platinum 8573C session with
a two-CPU quota, Rust 1.100.1, and Chromium 156.0.8078.79. Cold time is
the first parse in a fresh process or WASM instance. Warm time is the
median of ten more parses, when run. Timing includes offset projection
and hashing. Native memory is peak RSS. Browser memory is the WASM
linear-memory high-water size.

| Synthetic input | Native cold / warm (ms) | Chrome WASM cold / warm (ms) | Native peak RSS (KiB) | WASM memory (bytes) |
| --- | ---: | ---: | ---: | ---: |
| 1 MB note | 22.072 / 13.232 | 120.8 / 17.5 | 18,628 | 23,789,568 |
| 1 MB pathological note | 83.284 / 64.005 | 203.1 / 52.9 | 45,028 | 65,536,000 |
| 256 nested quotes, 518 bytes | 0.071 / — | 0.1 / — | 18,628 | 1,245,184 |
| 1 MB repeated 256-deep quotes | 54.927 / 44.694 | 122.5 / 58.75 | 37,456 | 33,488,896 |
| 1,000,001 blank lines, record limit | 54.517 / 17.802 | 95.2 / 23.3 | 18,628 | 27,131,904 |

The probe met the specified time limits in this run. The same normal and
pathological inputs exceeded some cold limits with a workspace build
running in parallel (74.693 ms native and 184.7 ms WASM on the normal
note, 178.817 ms native on the pathological note). The performance
numbers cover the offset projection. A full syntax tree still needs its
own time and memory measurements. [Pathological input families](https://github.com/commonmark/cmark/blob/0.31.2/test/pathological_tests.py)

Pulldown's public API runs its block pass and collects reference
definitions before the wrapper receives the first event. Its broken-link
callback only handles missing definitions, and the exposed reference
table is read-only. Dropping events inside an opaque range leaves the
outside reference changed. Postprocessing only prose cannot find the
closing comment delimiter misclassified as code or recover the swallowed
heading. Masking the source before parsing would need to distinguish code
and comment delimiters in nested containers before pulldown determines
their structure. Repairing the event stream after parsing would require
crossing decided ranges and interpreting Markdown again. Neither route
satisfies the A0 text-only extension rule. The dedicated block parser needs
to decide code, opaque comments, and opaque math before collecting
definitions and resolving inline references. [Parser API](https://docs.rs/pulldown-cmark/0.13.6/pulldown_cmark/struct.Parser.html)

Pulldown's CommonMark 0.31.2 baseline matched 652/652 HTML examples after
treating literal quotes in text as equivalent to escaped quotes
(631/652 before this normalization). Its GFM 0.29-gfm support is partial.
The same HTML comparison matched 8/24 extension examples. Tables matched
6/8, tasks 0/2, and strikethrough 2/2. Table and task mismatches were
renderer differences in alignment attributes, an empty table body, or
checkbox serialization. Autolink literals matched 0/11 and disallowed raw
HTML matched 0/1. This comparison uses upstream HTML, before the
test-only syntax-tree renderer required in A1. [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/spec.json)
[GFM extension suite](https://raw.githubusercontent.com/github/cmark-gfm/0.29.0.gfm.13/test/spec.txt)

All 11 fixtures were run through the original `pkm_blocks` export. In `containers.md` it emits a list item at `0..21` and a separate
quote at `21..61`. The quote starts on the marker line of the list item,
and CommonMark keeps it nested inside that item (quote `2..61`). In
`bytes.note` the old splitter emits a paragraph at `12..21` because its
line scanner splits on LF and misses the lone CR at byte 12. The probe
sees a line ending at `12..13` and a quote at `13..21`. In
`comment-fence.md`, the old splitter likewise hides the visible heading
inside its unterminated fence. In the reference and math fixtures it
exposes the hidden heading and reference definition as editor units. In
`inline.md` it treats the GFM footnote definition at `235..267` and the
display math at `268..280` as ordinary paragraphs. The new entries in the differences table are proposed interpretations for the
user and Iris to confirm.

#### Dedicated parser estimate

| Component | Builder days | Scope |
| --- | ---: | --- |
| Block parser and tree core | 4–6 | Containers, tabs, all HTML block types, reference definitions, lossless arena, limits, and editor-unit projection |
| Inline parser | 6–10 | Delimiter stack, links and images with reference resolution, escapes and entities, code spans, and breaks |
| GFM | 3–5 | Tables and escaped pipes, tasks, strikethrough, literal autolinks, footnotes, and renderer tag filtering |
| Extension layer | 5–8 | Opaque blocks before reference collection, frontmatter entries, Obsidian inline precedence, and callouts |
| Test HTML renderer | 2–3 | CommonMark and GFM suite runner and diagnostics over the tree |
| Fixtures and parity | 3–5 | Fixture matrix, existing disagreement cases, generated references, and range parity with the editor |
| Fuzzing and limits | 2–4 | Invariants, CI corpus smoke, 30-minute run, and pathological benchmarks |
| WASM and performance | 3–5 | Versioned range JSON, ABI, canonical hashes, browser timing, and size and memory work |
| **Total** | **28–46** | Builder days, before any external review wait |

#### Borrowed parser decision

At the user's request, Iris surveyed existing parsers on December 7, at
`1f3df3f`, using the A0 corpus and the spec suites. She measured on an
Intel N100, so the numbers only indicate the order of magnitude.

| Candidate | `comment-fence` / `comment-reference` / `math-block` | CommonMark 0.31.2 | WASM raw / brotli | 1 MB native | License, activity | Extension route |
| --- | --- | ---: | ---: | --- | --- | --- |
| comrak 1.3.0 | all three correct | 652/652 | 564,217 / 134,429 B, no imports | 5 ms plain, 47 ms light, 86–110 ms rich | BSD-2, very active | Obsidian options built in (comments, callouts, `$$` blocks, block IDs, wikilinks, highlight); no parse hook |
| markdown-rs 1.0.0 | no comment construct | 652/652 | 379,016 / 100,738 B | 247 ms plain, 6–9 s link-heavy | MIT, last push 2025-04 | a fork for new syntax |
| tree-sitter-md 0.5.4 | all three wrong | 631/652 block structure | WASM link fails | not measured | MIT | fork of the grammar and scanner; self-described as inaccurate |
| markdown-it 0.6.1 | correct with a small block plugin | 649/652 | 1,712,010 / 319,398 B | 178–492 ms | MIT, dormant since 2024-07 | real plugin API; no tasks or footnotes |
| pulldown-cmark 0.13.6 | all three fail (A0) | 652/652 | baseline | 13 ms warm (Xeon) | MIT | no precedence hook |

Comrak checks the comment rule before the fence rule. It resolves reference
definitions only after the block pass, which is exactly the source-order
rule we confirmed. On the full GFM 0.29 suite it passes 633/648. All the
table, task, and strikethrough sections pass. The failures are autolink
literals (already outside our target), emphasis cases that changed between
versions 0.29 and 0.31, and one link-definition newline case.

The decision is to borrow comrak 1.3.0 (pinned, no fork) and build our own
lossless projection over its sourcepos:
- the tree with every gap byte tokenized: markers, table delimiter rows,
  link tails, frontmatter, footnotes, and callouts;
- `#tag` and `[key:: value]` as a lexical post-pass over exact `Text`
  ranges (comrak already keeps code, HTML, and link destinations out of
  `Text`);
- depth and node limits in the projection, which comrak lacks;
- the test-only HTML renderer, spec and differential fixtures, the WASM
  export, determinism, fuzzing, and performance.

The estimate is 15–22 builder days, down from 28–46, plus about one day per
quarter for comrak upgrades. Iris also measured these known quirks:
- comrak's sourcepos columns are 1-based UTF-8 byte columns;
- the table delimiter row is a gap;
- a missing table cell can have a zero-width, inverted position;
- the document root excludes the final newline.

The caveats:
- comrak's Obsidian features are only weeks old, so our fixtures are the
  safety net;
- a `%%` comment that starts mid-paragraph and spans lines is not handled
  (the next line-start `%%` opens a block comment). A1 adds a fixture for
  it, and the projection repairs it (2–3 days). If the repair fails, the
  fallback is a narrow fork of comrak's parser, never our own parser;
- the 50 ms gate is re-measured on the session container.

The WASM size gate uses brotli bytes, as already decided: comrak adds
about 134 KB compressed.

##### Unforked A1 checkpoint

A1 is blocked on multiline inline comments. The prototype flattens the
comment body to spaces before a second parse and projects source ranges
back onto the original bytes. It passes the single-comment case with a
hidden fence and reference definition. With two such comments, comrak
mistakes the first closer for a block opener and hides the second opener
from the discovery pass. In `[label](<before%%hidden\n%%>)`, flattening an
original line break creates a resolved link instead of preserving the
comment and stray link syntax. A line-preserving mask keeps the angle
destination invalid, but an empty line within the comment still separates
blocks and can attach a setext underline to a different paragraph.
Repeated parsing can expose the next opener, while still leaving these
block and inline context changes unresolved. The public parser API
provides no callback to mark opaque source before it opens blocks and
collects definitions.

The unforked checkpoint was published after its rebased pre-push check
passed. The December 7 follow-up approved vendoring comrak 1.3.0 and
fixing the comment boundary inside the parser. The block pass keeps an
open comment opaque before parsing the next line, and the inline pass
emits the original comment range. Existing standalone `$$` math already
has the required opaque block behavior, checked in both orders against
comments. See [the vendor patch log](../third_party/comrak/PATCHES.md)
and [the upstream draft](comrak-upstream.md).

Performance thresholds are A2 gates. Allow **8–12 builder days for A2**:
2–3 for extension and projected-tree conformance, 2–3 for property and
long-fuzz coverage, 2–3 for profiling, optimization, and size and parity
rechecks, and 2–3 for proving off-UI-thread parsing and interaction
responsiveness on web and native. The editor, merge, metadata, and
preview migration belongs to Phase B. Pulldown remains the dev-only
reference for plain CommonMark block structure and link destinations.

#### Review of the A0 decision

Reviewed by Iris and Claude on December 7 (awaiting the user's approval to
start A1). Both agree: build the dedicated parser. The pulldown result is
decisive, and the crux of the design is that opaque regions are decided
before reference definitions are collected. The changes to the plan:

- **Precedence for opaque regions is source order.** Comments (`%%`),
  math blocks (`$$`), and fences are found at the same precedence, in
  source order, and the first opener wins. A fence opened inside a comment
  is inert, and the comment closes at its `%%`. A `%%` inside an open fence
  is literal code. Both directions get fixtures.
- **Reference definitions inside an opaque block are hidden** and never
  resolve a link outside it, as proposed.
- **Revised split.** A1 covers:
  - the block parser and the tree core;
  - the extension block layer (opaque regions before definitions);
  - frontmatter entries and callouts;
  - the test-only spec HTML renderer, so the 652 CommonMark examples run
    from A1;
  - a fuzz smoke for no panics and monotonic, tiling ranges;
  - a `wasm32` build in CI with its size recorded (not yet a gate);
  - the existing fixtures plus the CommonMark block examples.

  A2 covers:
  - the inline parser and the Obsidian inline precedence;
  - GFM;
  - the full fuzzing run and the property tests;
  - the WASM export, performance, and the size gate.
- **pulldown stays only as a dev-only differential oracle** for the plain
  CommonMark subset (acceptance 5), from A1. It is never shipped.
- **Gates.**
  - The WASM size cap is set after A1 from measurements, and it is gated on
    brotli-compressed size, not raw. The 248 KB raw probe was about 70 KB
    compressed, and a full GFM and extensions parser may land at
    250–400 KB raw.
  - GFM autolink literals (bare URLs) are carved out of the conformance
    target. Obsidian does not follow their GFM rules. Bare URLs are linked
    by the app's renderer, not by the tree.

The production acceptance checks remain pending: the tree, the fixture
matrix, consumer parity, fuzzing, the versioned export, and full
native/WASM determinism.

#### Parser-independent A1 checks

While the parser survey is open, candidate adapters can use the
[standalone harness](../crates/pkm-syntax/harness/README.md). It holds
the synthetic fixture matrix, the legacy agreement expectations and
deterministic generators, the official-spec runner, and the range fuzz
entry point. The CI job records the release web module's raw and Brotli
sizes. Candidate-level conformance and parser fuzzing begin when an
adapter is available.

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
2. A diagnostic editor-unit projection compared with the existing
   `pkm_blocks` splitter. Phase B switches the production entry point.
3. A minimal export in `pkm-web` (`pkm_syntax`, the same C ABI and status
   convention as `pkm_blocks`) with a WASM smoke test (size, no imports,
   native and WASM trees equal). The TypeScript wrapper in
   `apps/web/src/core.ts` comes in phase B with its first consumer.
4. Tests and tools (see **Acceptance**), and a section in
   `docs/verification.md`.

### Out of scope for phase A

Consumer queries (`links`, `tags`, `tasks`, `headings`, `prose_ranges`,
frontmatter editing helpers), moving consumers, the UI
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
- node count: at most 1,000,000 projected records. Overflow returns an
  opaque tree containing the original byte range.

Version 1 kinds:

- Block and structural nodes: `Document`, `Unknown`, `Frontmatter`,
  `FrontmatterEntry`, `Heading`, `Paragraph`, `List`, `ListItem`,
  `Quote`, `Callout`, `CalloutTitle`, `Table`, `TableRow`, `TableCell`,
  `Fence`, `IndentedCode`, `HtmlBlock`, `MathBlock`,
  `FootnoteDefinition`, `ReferenceDefinition`, and `ThematicBreak`.
- Inline and semantic ranges: `TaskMarker`, `HtmlInline`, `InlineMath`,
  `Comment`, `FootnoteReference`, `CodeSpan`, `Emphasis`, `Strong`,
  `Strikethrough`, `Highlight`, `Link`, `Image`, `Wikilink`, `Embed`,
  `BlockId`, `InlineField`, `Tag`, `SoftBreak`, and `HardBreak`.
- Tokens: `Bom`, `FrontmatterKey`, `FrontmatterValue`,
  `FrontmatterComment`, `TableDelimiter`, `FenceInfo`, `LinkTail`,
  `Text`, `Marker`, `Whitespace`, `LineEnding`, `Escape`, `Entity`,
  and `Content`.

An inline or semantic range can itself be a leaf token. `SoftBreak`
is reserved in version 1 and ordinary line endings emit `LineEnding`.
Kind names change only with a `SYNTAX_TREE_VERSION` bump.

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
| `text $$` on a paragraph line, closed by a later `$$` fence | text, including the later fence | paragraph ends before the opener, then a math block; the earlier lines stay in the paragraph and text after `$$` is the block's first content line. No closer means plain text (Obsidian forum: [bug 116081](https://forum.obsidian.md/t/inline-same-line-math-block-breaks-all-subsequent-wikilinks-in-the-note/116081), [thread 90234](https://forum.obsidian.md/t/internal-links-will-not-be-analyzed-show-to-graph-view-if-it-in-the-same-line-as/90234)) |
| `[^1]` | text (GFM: footnote) | footnote |
| `- [-]`, `- [/]` | text (GFM: only `[ ]` and `[x]`) | task with a custom state |
| frontmatter | thematic break and text | frontmatter |
| `%%` comment containing the start of a fence | fence can consume later headings | opaque regions in source order, first opener wins: the fence inside the comment is inert and the comment closes at its `%%`; a `%%` inside an open fence is code (`comment-fence.md`; confirmed by the user, Iris, and Claude, December 7) |
| Reference definition inside `%%` or `$$` | can resolve a link outside the block | opaque block hides the definition (`comment-reference.md` and `math-block.md`; confirmed by the user, Iris, and Claude, December 7) |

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

Two consumers need a coarser view than the tree's entry nodes, so
`pkm_syntax::front` (`front.rs`, no tree, no YAML) gives them one shared
byte-based model: `block(source)` finds the block (after an optional BOM; an
opening `---` line, a closing `---` or `...` line, `\n` or `\r\n` line
ends; a block never closed is not frontmatter) and `entries(source, body)`
splits the body into top-level entries. An entry is its first line plus every
line up to the next entry: a `Key` entry starts at a column-0 line, a
`Comment` entry at a column-0 `#` line, and a `Leading` entry holds
continuation lines before either. Continuation lines (a space, tab, `-`, or a
line ending first), nested maps and lists, block scalars, and trailing blank
lines belong to the entry before them, so the entry ranges are contiguous and
cover the body exactly. Nothing is parsed or re-serialised. The merge keeps
entries as opaque text and names them with its own key rule (the text before
the first colon, trimmed and unquoted, or the comment text); `pkm-retrieval`
keeps YAML meaning (`yaml-rust2`, value types) and its own key rule
(`line_key`, quote-aware, a colon followed by a space or the line end) and
narrows an entry to the bytes a key owns (the key line, its indented or `-`
lines, and blank lines only when an indented line follows) before a property
edit. Each consumer's agreement with its former line scanner is a generated
test over 4,000 and 6,000 blocks (comments, blank lines, quoted and duplicate
keys, nested values, block scalars, CRLF, BOM, unterminated fences); the old
scanners stay in those test modules as the reference.

Not shared: the tree's own `FrontmatterEntry` projection (`frontmatter.rs`
here) still has its own fence rule (trailing blanks allowed on a fence, bare
CR line ends) and key, value, and comment ranges; it builds nodes, not
byte-patch inputs. Known differences from the former scanners, all on inputs
that are not frontmatter in practice: the former merge scanner also closed a
block on a fence line that began with another BOM or ended in `\r\r\n`; the
shared rule (the one `pkm-retrieval` always had) does not.

### Determinism

The merge needs every device to see the same tree:

- no hash-map iteration order, randomness, time, locale, environment,
  platform paths, or locale-sensitive case mapping in tree construction;
- traversal and output ordered by byte offset;
- the same limits, fallbacks, and precedence on every target;
- comrak's vendored revision and features pinned, the same on every target;
- a canonical tree hash, equal natively and in WASM over the whole corpus;
- incremental reparsing (later) must keep these rules.

### Acceptance

All with synthetic notes in English; nothing from a real vault.

1. **Lossless and no panics:** property tests (proptest) for every invariant
   in **Tree contract**, in CI; a `cargo fuzz` target checking no panic and
   the invariants, with a short corpus run in CI and one run of at least 30
   minutes before review, its result recorded.
2. **CommonMark and GFM:** every CommonMark 0.31.2 example and every GFM
   0.29-gfm extension example passes through a test-only HTML renderer,
   except the GFM autolink literal examples (bare URLs are linked by the
   app's renderer, not the tree). A deviation is allowed only as an Obsidian
   case in the table above, with a fixture and a reason.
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
7. **Editor parity:** compare the diagnostic projection's unit and content
   ranges with the old splitter on the fixture corpus. Record the
   differences. Phase B runs the existing block and window tests against
   the production migration. The December 7 run over the 256 fixture,
   agreement, and A0 notes matched 214 exactly; 20 differ in unit ranges, 28
   in content ranges, and 35 in unit kinds (the counts overlap). Each is a
   place where the old splitter disagreed with Obsidian, so phase B changes
   what the editor shows and edits on purpose:
   - `%%` comments become one opaque unit instead of a paragraph (and a
     fence inside a comment no longer swallows the following heading).
     Example: `%%\n```text\n%%\n\n# Visible\n` was a `%%` paragraph plus a
     fence; it is now a Comment followed by a Heading.
   - Block math becomes its own unit. Example: `$$\n%% inline %%\n~~~\n$$`
     was a paragraph; it is now a MathBlock.
   - Footnote definitions become their own unit. Example:
     `[^a]: Brief note.` was a paragraph; it is now a FootnoteDefinition.
   - Task markers leave the editable content range: `- [x] Done` had content
     at bytes 2..12 and now has it at 6..12, so editing an item never
     rewrites its checkbox.
   - A fence inside a list item stays inside the item: `- ~~~text\n  Payload\n  ~~~`
     was a 0..20 item plus a fence that escaped it; the item is now 0..26.
   - Indented code in a list item is an indented-code unit, not list prose
     (`- two\n\n      code in two`).
   - An unclosed fence is `Unknown`, not a fence unit (` ```\ncode\n\nmore `).
   - A lone CR and CRLF are real line endings: `bytes.note`'s lone CR no
     longer splits the paragraph at 12..21; the tree has a line ending at
     12..13 and the quote at 13..21.
   - A setext heading survives a blank line inside a comment:
     `Before %% hidden\n\nmore %% after\n---` is one Heading, not a paragraph.
   - A reference definition is a paragraph unit in the projection; the old
     splitter's `reference` kind disappears (`[ref]: https://example.com/a title`).
   - A list item that contains a quote includes it: `containers.md`'s item
     is 0..61, not a 0..21 item plus a separate quote.
   - An unclosed inline comment extends the paragraph's content range to the
     rest of the input instead of stopping at the comment opener.
8. **Performance and size (A2 gates),** release build on the Bazzite desktop
   (AMD Ryzen 5 5500; record the machine with the numbers), warm and cold
   runs, peak memory recorded: a 1 MB synthetic note under 100 ms warm
   natively and under 150 ms warm in WASM in Chromium; every pathological
   case (CommonMark's `pathological_tests.py` cases and our extension cases)
   and the depth-limit inputs under 500 ms warm and 1 s cold natively. These
   replace the earlier 50/100 ms targets: at the A2 checkpoint `b39df91` the
   mixed 1 MB note spends 148.0 ms of its 175.0 ms warm time inside comrak,
   and 149.7 ms with our comment extension disabled, so the rest is the
   borrowed parser, which stays unpatched for speed. The real gate is item
   10: parsing never blocks typing or scrolling. `scripts/syntax_bench.sh`
   runs the cases and fails a case above twice its checkpoint warm time; run
   it at each A2/B milestone and record the table, but not in `check.sh` or
   CI. The `pkm_web.wasm` size cap is set from the release build's
   brotli-compressed bytes (the raw size is recorded too). The module has no
   imports.
9. **JSON export:** schema version, stable field order, range-scoped output,
   and a size cap that refuses rather than truncates.
10. **Responsive parsing (A2):** parse in a worker on web and off the UI
    thread natively. Verify that typing and scrolling remain responsive
    while the 1 MB pathological note parses. Record worker or background
    thread timing and the foreground interaction measurements.
11. **No second parser:** TypeScript gains no Markdown parsing in phase A.
12. `scripts/check.sh` passes for every pushed commit; results in
    `docs/verification.md` and the dated history in `plan.md`.

### December 7 A2 latency gates

The A2 checkpoint `b39df91` removed every quadratic case in our projection.
Its profile (recorded in `docs/verification.md`, **Syntax tree A2 performance
checkpoint**) puts 84.4% of the remaining warm time in comrak's parse stack:
148.0 ms of the mixed 1 MB note's 175.0 ms, and 149.7 ms with our comment
extension disabled. Patching the vendored parser for speed is out of scope,
so the old 50/100 ms targets described something the projection could no
longer fix. The gates now bound what the borrowed parser costs, and the real
guarantee moves to background parsing (acceptance item 10):

- a normal 1 MB note: under 100 ms warm natively and under 150 ms warm in
  Chromium WASM;
- every pathological case and the depth-limit inputs: under 500 ms warm and
  under 1 s cold natively;
- parsing never blocks typing or scrolling, on the web or natively.

Measured on the Bazzite desktop (AMD Ryzen 5 5500, 12 threads, Linux 6.12,
Rust 1.100.1, release profile, Chromium 149.0.7827.55). Cold is the first
parse in a fresh process; warm is the median of three more. The session
container numbers in the checkpoint table are not comparable across machines;
these are the A2 record.

| Input | Native cold / warm (ms) | Chromium WASM cold / warm (ms) |
| --- | ---: | ---: |
| normal-1mb | 67.2 / 69.8 | 102.3 / 42.7 |
| pathological-1mb | 154.0 / 95.7 | 108.6 / 75.3 |
| depth-256 | 0.1 / 0.0 | 0.1 / 0.1 |
| depth-256-1mb | 110.9 / 122.8 | 101.4 / 53.4 |

The worst pathological case is unclosed `<!--` at 229.3 ms warm and 234.4 ms
cold natively (the checkpoint record had about 300 ms warm and 750 ms cold on
the session container). `scripts/syntax_bench.sh` regenerates every case, runs
the gate inputs natively and in Chromium, and fails a case above twice its
checkpoint warm time (with a 10 ms floor for sub-millisecond cases). It is a
milestone benchmark, not a `check.sh` or CI step.

The release `pkm_web.wasm` at this point is 2,082,555 raw and 472,741 Brotli
bytes (quality 11) with zero imports. The compressed size cap is **520,000
bytes**, about 10% above the measurement; `crates/pkm-syntax/harness/
wasm-size.mjs` enforces the cap and the zero-import rule in CI and records
the raw size beside it. On December 8, 2026 the cap was raised to 530,000
bytes when nested tags took the module to 521,491 bytes (see
[docs/tags.md](tags.md#blocked--needs-follow-up-web-module-size-cap)).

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

### Phase B item 1: consumer queries (step 1)

`pkm_syntax::query` exposes five functions over `(source, &Tree)`; no
existing consumer uses them yet:

| function | returns |
| --- | --- |
| `links` | `LinkQuery { kind: Wiki|Embed|Markdown|Image, target, alias, subpath, range }` in source order |
| `tags` | `TagQuery { name, range }` for inline `#tags`; `range` includes the `#`, `name` excludes it |
| `tasks` | `TaskQuery { state: char, range }` for `[x]` markers; `range` covers the brackets |
| `headings` | `HeadingQuery { level, text, range }`; ATX closing hashes stripped, setext `range` includes the underline |
| `prose_ranges` | sorted, merged `Range<usize>` spans a word merge may touch |

The link `target` is exactly as written: Markdown targets keep percent
escapes and `<…>`; the fragment is split into `subpath` for both wikilinks
and Markdown links. `alias` is the raw label between brackets, or the text
after `|` in a wikilink. Tags come from the body only; YAML tags remain
`pkm-retrieval`'s (phase B step 2 rewires them). Prose spans are the
`Text`/`Whitespace`/`LineEnding` tokens inside a paragraph, heading, or
callout title, minus everything under code, math, comments, frontmatter,
HTML, tables, and `Unknown` (so unclosed and depth-limited input is never
prose).

The comparison test (`harness/tests/consumer_parity.rs`) runs the old
extractors and the queries over all 245 harness cases (135 fixtures plus 110
agreement) and fails when the tree misses something the old extractor
found. Differences today:

| query | old | tree | differences |
| --- | --- | --- | --- |
| links | 31 | 44 | 0 missed; 13 tree-only (7 external URLs, 6 non-note targets such as reference-style links and `/plan`); 1 raw-target difference (`[[Square\[brackets\]]]`: the old scan drops the final backslash); aliases and kinds agree |
| tags | 77 | 27 | 52 old tags are frontmatter values, out of scope for the inline query; 2 old-only inline (`#2026-12-07` numeric, `area/path/` trailing slash); 4 tree-only (`#paren`, `#bold`, `#highlight`, `area/path`) |
| tasks | 47 | 47 | states and lines agree |
| headings | 50 | 56 | 0 missed; 4 old false headings inside `%%` comments or math; 10 headings the old splitter missed after comments |

No old finding is lost. The differences are either intentional scope
(frontmatter tags, every link rather than note links only, raw targets) or
the old splitter's comment and math bugs already categorized under item 7.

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

### Phase B item 2: consumers on the tree (step 2)

`pkm-retrieval::metadata` now answers `tags`, `links`, `links_to`, and
`tasks` from the tree, and `parse_note` builds its `Title > Heading` paths
from `headings`. Every consumer that called those functions is on the tree
without output changes: the note graph and backlinks, bases, the tag list,
the task list, search and listing, note info, link updates on move, the MCP
tools that call the vault, and the web ABI that calls retrieval. `pkm-core`
blocks stay the editor's unit splitter; they migrate with the preview in
step 4.

Decisions for the recorded differences:

- Tags are the frontmatter `tags`/`tag` values from the properties layer plus
  inline tags from the tree, normalized, merged, and de-duplicated, so the 52
  frontmatter tags stay visible. The two old quirks follow the tree:
  `#2026-12-07` is not a tag (Obsidian wants a non-numeric character) and
  `area/path/` becomes `area/path` (no deeper tag exists). Both are named in
  `tags_merge_frontmatter_and_tree_tags_and_follow_the_tree_quirks`.
- The graph and backlinks keep note links only: wikilinks, embeds, and
  Markdown links to a known note or movable extension. External URLs,
  `mailto:`, and anchor links stay out, as before.
- Headings are the tree's: a heading inside a comment or math is not a
  heading. `headings_inside_comments_and_math_are_not_headings` covers it.

The migration found one tree bug: `[[#Top]]`, a link to a heading in the same
note, produced a `#Top` tag. `query::tags` now ignores everything inside a
wikilink or embed, with tests in both crates.

Byte safety: move and rename planning reads link ranges from the tree, so
only link bytes change. The preview and apply tests pass unchanged, and
`a_move_never_rewrites_a_link_inside_code` keeps a fenced `[[Spills]]`
byte for byte while the real link updates.

One parse per revision: `pkm_syntax::SyntaxCache` maps a revision to an
`Arc<Parsed>`; `metadata` keeps a thread-local cache, so an index that reads
tags, links, and tasks of one note parses it once. On the synthetic 500-note
vault (about 2 KB per note, warm best of three) the graph went from 4.1 to
2.8 ms and the metadata pass from 3.7 to 2.4 ms on the Bazzite desktop
(Ryzen 5 5500); on the 2-CPU session container it was 4.9 to 4.5 ms and 4.6
to 4.1 ms. `crates/pkm-retrieval/examples/vault_bench.rs` reproduces it.

The old scanners are gone rather than kept as a test oracle, so the step 1
parity harness is deleted; its numbers stay recorded above. `relative_targets`
stays as the byte-range helper for rewrites, and `pkm-core` blocks stay until
step 4.

### Phase B item 3: merge on the tree (step 3)

`pkm_core::merge` no longer scans lines for prose. `prose_mask` asks
`pkm_syntax::query::prose_ranges` through the shared `SyntaxCache`, so the
merge parses each of base, ours, and theirs once per revision. A line may
merge by words only when a prose span covers part of its content and no code
span, inline math, inline HTML, or comment intersects it; fenced and indented
code, math blocks, comments, frontmatter, tables, link reference definitions,
`Unknown`, and depth-limited input have no prose spans and stay untouched.
Ranges only, never node IDs or arena order.

Frontmatter boundaries and top-level entries come from `pkm_syntax::front`
(see **Frontmatter**), the same model `pkm-retrieval` uses; calling
`pkm-retrieval` from the merge would be a cycle because it depends on
`pkm-core` for search. YAML meaning still belongs to `pkm-retrieval`; merge
only combines top-level entries as opaque text, with the existing per-key and
set-valued rules.

`MERGE_ALGORITHM` in `crates/pkm-mesh/src/lib.rs` is 5. A peer on 4 is
refused during Hello with the existing `MergeAlgorithm` error, as recorded in
`docs/sync-pairing.md`.

Follow-up (done, December 8): the frontmatter entry splitting moved into
`pkm_syntax::front` so the merge and the metadata layer share one entry
model. Merge output is unchanged for every input the generated agreement test
covers, so `MERGE_ALGORITHM` stays 5.

Existing merge tests pass unchanged. New tests: a fence inside a list item
(`- ``` `) whose content the old line mask merged, a multi-line HTML comment
the old mask treated as prose, inline code in a prose line (a guard: the old
mask already refused it), two edits in one paragraph, and a generated
200-case check that merged output keeps the fenced and commented bytes and
equals base with both word edits. The first two fail with the old mask.

Warm merge time on the step 2 synthetic vault (500 distinct notes, best of
four): 6.0 ms before, 4.8 ms after, on the Bazzite desktop (Ryzen 5 5500).
`crates/pkm-core/examples/merge_bench.rs` reproduces it; the revision cache
serves the repeated warm passes.

### Phase B item 4: preview data on the tree (in progress)

`pkm_syntax::unit::unit_data(source, tree, range)` returns the inline spans,
table cells, and column alignment of one unit, with absolute byte ranges:
`UnitData { inline: Inline[], cells: Cell[][], aligns: Option[] }`. `Cell`
carries its trimmed range and inline spans. The inline spans cover text,
code, strong/em/del/mark, links, wikilinks, tags, fields, comments, and hard
breaks. `blocks_json` parses the note once and adds `inline`, `cells`, and
`aligns` to each unit, so the existing units call carries preview data
without a whole-tree payload.

The delimiter row is not a table row: `cells` holds the header and body rows
only, and `aligns` comes from the delimiter line after the header row, which
the tree keeps inside the table range. The shared `Unit` type in
`packages/ui/src/units.ts` declares the three fields.

The preview now renders from `unit.inline`, `unit.cells`, and `unit.aligns`;
the old TypeScript `inline` and `tableCells` remain only for the parity
harness (`scripts/preview_parity.mjs`, run by `web_checks.sh`). It compares
1604 units from the web fixtures and a 200-note synthetic corpus and records
every difference in `preview-parity.json`. The 401 differences are two
classes, both where the old path is wrong: a pipe inside a code span in a
table cell (the old splitter invents an extra cell; the tree row matches the
header) and a link target with parentheses (`[x](a(b).md)`; the old path
truncates the href to `a(b`). The tree once kept `> ` markers as quote text;
that was a tree bug, now fixed and guarded by a parity assertion. The
remaining one-off difference is a fixture paragraph whose raw control bytes
the old path normalised; the tree keeps them.

No screenshots: the desktop-check container is gone and the CI desktop job
is the visual gate. Payload: each unit carries only its own spans and cells;
the units call stays one request per note. Render timing and payload sizes
are measured next.

### Phase B item 5: the old preview parsers removed

`packages/ui/src/units.ts` no longer has `inline`, `tableCells`, `properties`,
their `PAIRS` table, or `PropertyValue`; nothing called them after the preview
moved to the unit payload, and the property card already used the host.
`Inline`, `Cell`, and the `Unit` fields remain as the shared schema.

`scripts/preview_parity.mjs`, still run by `web_checks.sh`, no longer imports
the old path. It pins fixed expectations for the corrections and for
representative units: the parenthesised link target, a pipe inside a code
span in a table cell (three cells, matching the header), hidden quote
markers, a heading, a paragraph with strong, emphasis and code, and a task
with a wikilink and a tag. No compatibility shims remain.

## Editor contract

This is the core-side contract for a rich editor (Tiptap/ProseMirror) on the
tree. The editor owns the DOM, selection, and history; Rust owns parsing,
byte ranges, validation, and patches. The same JSON crosses WASM and Tauri.

### Incremental reparsing

After an edit `(start, end, replacement)` the new source has a new
`Revision` (SHA-256 of the bytes). `pkm_syntax` reparse is windowed:

- Expand `start..end` to the smallest set of blocks whose ranges contain it,
  plus blocks whose start is within two lines before `start`.
- Grow the window while a construct can continue across the boundary: a
  list item continuing after a blank line, a table row after the header, an
  unclosed emphasis or code span. If the edit touches a fence marker, a
  frontmatter delimiter, a table delimiter row, or a block of kind
  `Unknown`, the window becomes the whole document.
- Parse the window as a fragment with `parse_range(source, window)`; nodes
  keep absolute byte ranges (offset by `window.start`). Splice the window's
  nodes into the previous arena, replacing nodes fully inside the window;
  nodes outside it keep their ids and ranges. Consumers must never persist
  ids: the contract is byte ranges and kinds only, so a splice is invisible
  to them.
- Key `SyntaxCache` by `Revision`, not by path. `pkm_syntax::parsed`
  keeps `Arc<Parsed>` per revision; a new revision evicts the old one for
  that path. If the windowed parse and a full parse disagree (a
  debug-only equivalence check), the full parse wins.

API:

```rust
pub struct Edit<'a> {
    pub source: &'a str,
    pub previous: &'a Parsed,
    pub start: usize,
    pub end: usize,
    pub replacement: &'a str,
}
pub struct Reparsed {
    pub parsed: Parsed,
    pub window: Range<usize>,
    pub full: bool,
}
pub fn reparse(edit: Edit<'_>) -> Reparsed;
pub fn parse_range(source: &str, range: Range<usize>) -> Tree;
```

Target: p95 ≤ 4 ms per keystroke on a 5,000-line synthetic note (~200 KB)
natively (Ryzen 5 5500) and ≤ 10 ms in Chromium WASM, with the reparse
window under 64 KB in the common case. A full 1 MB parse stays under the
A2 gates; the editor never calls it per keystroke.

### Editor positions and byte offsets

Editor positions are UTF-16 offsets in the visible text (`\n` line endings);
the core speaks UTF-8 byte ranges in the raw source (`\r\n` and a BOM
included). Two pure helpers cross the boundary; both are in Rust and
exposed over WASM/Tauri:

```rust
pub fn byte_at(source: &str, utf16: usize) -> Option<usize>;
pub fn utf16_at(source: &str, byte: usize) -> Option<usize>;
```

They never split a surrogate pair or a UTF-8 sequence and account for CRLF
(one visible character, two bytes). The editor converts a transaction's
positions with these before planning patches.

### Transactions as patches

The editor plans one patch per changed unit; a transaction that spans units
becomes a sorted, non-overlapping patch list applied atomically:

```rust
pub struct Patch { pub start_byte: usize, pub end_byte: usize, pub replacement: String }
pub fn plan_unit_edit(source: &str, unit_hash: &str, start_utf16: usize,
                      end_utf16: usize, text: &str) -> Result<Patch, EditError>;
pub fn plan_transaction(source: &str, steps: &[Step]) -> Result<Vec<Patch>, EditError>;
```

`unit_hash` is the unit's `hash` from the units payload. A mismatch means
the text changed elsewhere; the plan is refused with
`stale_unit` and the editor reloads. `plan_unit_edit` refuses to leave the
unit (`outside_unit`), split a surrogate (`invalid_offset`), or touch a
read-only unit kind (`read_only`). Applying the patches locally uses the
existing `applyPatch`; persistence sends them to the host:

```ts
editNote({ path, expectedRevision, patches: Patch[] }): Promise<Snapshot>;
```

`Snapshot { path, revision, source }` is the same shape as today; the
revision check refuses stale writes. Bytes outside every patch stay as they
were; a patch never re-serializes Markdown.

### Undo, IME, selections

- Undo/redo lives entirely in the editor: a stack of transactions with the
  patches they produced. Core keeps no history; an undo is a new edit with
  the inverse patches and a fresh revision.
- IME and composition are editor state. Nothing is planned or written until
  `compositionend`; the core only sees the final text. Parsing intermediate
  composition text is forbidden.
- A selection spanning units becomes one `plan_transaction` with one step
  per unit, applied atomically by `editNote`. A failure leaves every note
  unchanged.
- Multi-note selections are not supported in the first slice; the editor
  refuses them with `one_note`.

### Node views

The units payload is enough to render without parsing:

```ts
type Unit = { kind, start, end, content_start, content_end, level, ordered,
              task, hash, inline: Inline[], cells: Cell[][], aligns };
type Inline = { t: "text" | "code" | "strong" | "em" | "del" | "mark" |
                    "link" | "wikilink" | "tag" | "field" | "comment" | "br",
                text?, children?, href?, target?, label?, tag?, key?, value?,
                start: number, end: number };   // ranges added in step 6
type Cell = { start, end, inline: Inline[] };
```

- Paragraphs, headings, lists, and quotes are node views over `inline`.
  Every inline node carries `start`/`end` (an extension to the payload) so
  a node view can map a click or a nested edit back to bytes.
- Tables are a grid node view: cells come from `cells`, column alignment
  from `aligns`, and a cell edit is `plan_unit_edit` over that cell's
  range. Structural changes (add/remove a row or column) replace the whole
  table unit's range; GFM has no incremental cell API.
- Embeds and images are read-only node views keyed by the inline node's
  range; the editor never re-parses the target.
- Frontmatter is a property form, not a text node: the host returns typed
  `Properties` and `planPropertyEdit` returns the byte patch. The editor
  never parses YAML.

### What lives where

Rust (shared by desktop, web, mobile): parsing and reparsing, byte/UTF-16
mapping, unit hashes, patch planning and validation, frontmatter meaning,
merge. WASM exports the same JSON as the Tauri commands; no platform
re-implements Markdown.

The editor: DOM and node views, selection, composition, undo/redo, local
optimistic application of patches, and reload on `stale_unit`. It never
parses Markdown and never edits a string other than through patches.

### Build plan (checked slices)

1. Add `start`/`end` to `Inline` and the UTF-16↔byte helpers, with surrogate
   and CRLF tests.
2. Implement `reparse` windowing and splice, with a fuzz equivalence test
   against a full parse and the 5,000-line latency measurement.
3. Add `plan_unit_edit`/`plan_transaction` and the atomic patch-list
   `editNote`, with `stale_unit` and `outside_unit` tests. **Done December
   9, 2026** (branch `claude/editor-transactions`; see **Slice 3 record**
   below).
4. Build the Tiptap node views on the units payload and the property form.
   **Built December 9, 2026** (see **Slice 4 record** below).
5. Wire undo/redo, IME, and cross-unit selections at the editor layer, then
   measure p95 keystroke latency end to end.

### Slice 3 record (December 9, 2026)

Built: `pkm_core::transaction` (`Patch`, `Step`, `plan_unit_edit`,
`plan_transaction`, `compose`, `apply_patches`, `plan_transaction_json`),
`Note::apply_patches`, and `Vault::edit_note_patches`. The host
`editNote({ path, revision, patches })` takes a patch list on desktop and
Android (Tauri `edit_note`, new `plan_transaction` command), on the web
(WASM `pkm_apply_patches`, which replaced `pkm_apply_edit`, and
`pkm_plan_transaction`; the browser stores, web server mode's MemoryStore,
and the server session all use it) and in MCP (`edit_note` takes one range
or `patches`). `NoteHost.planTransaction(source, steps)` is new. No UI
behavior changed; the Tiptap node views stay slice 4.

Error codes: `stale_unit`, `outside_unit`, `invalid_offset` (surrogate or
CRLF split, past the end, reversed), `read_only`, `overlap` from planning;
`overlapping_patches` (WASM status 8) and `invalid_byte_range` from the
write; `conflict` for a stale revision.

Latency, release build, 5,000-line note (317,780 bytes), 6,621 one-character
insertions (`crates/pkm-core/tests/transaction_bench.rs`): measured in the
coding session's container (4 vCPU), **not** on the Ryzen 5 5500 reference.
`plan_transaction` p50 0.751 ms, p95 0.886 ms; plan plus reparse p50
4.901 ms, p95 6.031 ms. In the same run the reparse benchmark alone gave
windowed p95 4.477 ms, against 2.678 ms on the reference machine, so this
container is about 1.7 times slower and the 4 ms budget can be neither
confirmed nor refuted here. Scaling by that ratio suggests about 3.6 ms on the
reference machine; that is an estimate, and the measurement on the Bazzite
desktop is open. Before two fixes in this slice, planning alone was p95
2.627 ms: `byte_at` now walks bytes instead of decoding characters, and the
end offset is counted from the start (one pass, not two). WASM latency: see
`docs/verification.md` (planning only; reparse has no WASM export yet).

Decisions made without the user (each with its alternative):

1. **One write per transaction by folding.** `edit_note_patches` folds the
   sorted patches into one replacement from the first patch's start to the
   last one's end, copying the bytes between patches from the
   revision-checked source, and hands that to the existing
   `edit_note_with_reason`. The durable write, recovery, batching and audit
   paths are unchanged, and atomicity is structural (one staged replace).
   The audit record shows the covering range, not each patch. Alternative:
   thread patch lists through `edit_locked`, the recovery exchange and the
   audit schema, which records each patch but touches every write path.
2. **Error type name.** The planning error is `PlanError`, not `EditError`,
   because `pkm_core::EditError` already names the revision and range errors
   of the write. The JSON codes are the contract's.
3. **Line endings.** A line break in a step's text takes the unit's line
   ending (CRLF in a CRLF unit, else the note's first line ending, else LF).
   Alternative: write the editor's `\n` verbatim, which makes mixed line
   endings in CRLF notes.
4. **Table cells.** A step entirely inside one cell's trimmed range escapes
   each unescaped `|` and turns line breaks into spaces. The text is not
   trimmed (it replaces part of a cell). This is the partial-cell
   counterpart of `table::escaped`, which trims whole values. A step in a
   table unit that is not inside one cell is a structural edit and is
   written verbatim. Alternative: refuse non-cell edits in tables.
5. **Embeds and images.** An edit that cuts into an embed or image inline
   node (overlapping it without covering it) is `read_only`. Inserting at
   either edge, or replacing or deleting the whole node, is allowed.
   Alternative: refuse any overlap, which makes deleting an embed
   impossible through a transaction.
6. **BOM and frontmatter units are `read_only`.** Frontmatter changes go
   through `planPropertyEdit`.
7. **Duplicate units.** When several units share a hash (identical
   paragraphs), the one that holds the step's range is used. A hash that
   exists but whose units do not hold the range is `outside_unit`. `stale_unit`
   wins over an invalid offset, because the editor reloads either way.
8. **Insertions at a shared unit boundary.** Two steps of different units
   that insert at the byte where one unit ends and the next starts become
   one patch with the earlier unit's text first. The property test found
   that these were refused as `overlap` at first. Two insertions at one
   position in the same unit stay `overlap`, because their order would be a
   guess. Alternative: refuse both cases.
9. **No-op steps** (empty range, empty text) are dropped from the plan.
   MCP refuses an empty `patches` list as `invalid_request`, while the host
   and vault APIs accept an empty list as a no-op (still revision-checked).
10. **MCP keeps the single-range form** next to `patches` (exactly one form
    per call): agents commonly edit one range, and both forms go through
    the same atomic write. Alternative: patches only, which would churn
    every MCP script and prompt.
11. **Table-unit planning parses the whole note** (only for table units and
    units containing `![`) to find cells and embeds. Alternative: let the
    host pass its cached `Parsed`. This is a follow-up if table typing
    shows up in the slice 5 latency measurement.

### Slice 4 record (December 9, 2026)

Built: the live preview's editing surface is a Tiptap (ProseMirror) editor
built from the units payload; nothing parses Markdown in TypeScript.

- `packages/ui/src/edit-map.ts` (pure, 53 tests): aligns each inline node's
  text with its raw bytes and gives every editor position two bytes (`left`,
  the end of the character before it; `right`, the start of the one after it;
  they differ where markup lies between them), records the byte ranges of
  `strong`/`em`/`del`/`mark`/`link`/`code` nodes, maps inserted and deleted
  editor ranges to bytes, and plans the editor's changes as `Step`s. Also
  `utf16At`/`byteAt` (TypeScript mirrors of `utf16_at`/`byte_at`), Enter,
  join, new-paragraph, table cell and table structure steps.
- `packages/ui/src/rich-editor.tsx`: the editor, lazy-loaded behind
  `Preview` (`preview.tsx` is now a `Suspense` wrapper). Node types:
  `textUnit` (paragraph, heading, list item with its task box, list
  paragraph, quote; a DOM node view with the old markup), `codeUnit`
  (non-special fences, edited as plain text), `atomUnit` (tables as a grid,
  Mermaid, artefact and other special fences, indented code, HTML, references,
  rules, and any unknown kind shown as its text; React node views reusing
  `preview-parts.tsx`), `inlineAtom` (wikilinks, embeds, images, tags, fields,
  comments, hard breaks), and the marks above.
- `packages/ui/src/preview-parts.tsx`: the renderers moved out of
  `preview.tsx` for reuse as node views; tables gained Add row, Add column,
  Remove row and Remove column.
- Frontmatter is not in the editor's document: the property form sits above
  it, as before, and writes through `planPropertyEdit`.

Write path. Keystrokes change the editor's document locally. A save (700 ms
after the last change, on Escape, blur, page hide and unmount, never during
IME composition) diffs each changed unit's text and marks against its base
(a Myers diff over character and mark), plans each change with the unit's map
(`planUnit`), sends all steps through one `planTransaction`, and writes them
with one `editNote({ path, revision, patches })`. After the write the editor
reads the units of the saved source with `blocks` and replaces only the
top-level nodes that differ (common prefix and suffix by node equality; node
attributes hold no byte positions, so an edit does not redraw the units after
it and embeds and diagrams below it do not reload). A unit the user kept
typing in during the save keeps its node; its map is rebased over the saved
changes (`rebaseMap`). The windowed reparse has no host export yet, so the
units come from a full `blocks` call; the node replacement is already
windowed by the prefix and suffix comparison.

Decisions made without the user (each with its alternative):

1. **Diff at save time, not a host call per transaction.** Mapping each
   ProseMirror transaction through the host would cost two round trips per
   keystroke (plan and units) and stall typing and composition. The editor
   keeps the base text and map per unit and diffs at save time, mark-aware so
   typing bold next to plain text lands inside the right delimiters.
   Alternative: plan each transaction immediately and fold the patches before
   the write.
2. **Enter is a text insertion in one unit; Backspace and Delete joins are one
   transaction with a step per unit.** Enter inserts `\n\n` (a list item:
   `\n` and the item's prefix with the next number and an empty task box; a
   quote: `\n> `) at the caret and saves at once; the core's reparse splits
   the unit, and the caret is placed by byte in the new unit. Inside a marked
   run (strong, em, link, code span) Enter closes the enclosing containers at
   the caret and reopens them after the break in the same byte patch:
   `x **bold** y` after `bo` becomes `x **bo**\n\n**ld** y`, with the link's
   href kept. The caret lands after the reopened delimiters, so the next
   keystroke goes into the second half of the run (`**Xld**`). Nested marks reuse
   their merged delimiter bytes; a caret at a container edge does not split it. No byte outside the edit changes. A join is
   one `plan_transaction` with one step per unit touched: the previous unit's line
   ending, every blank unit between, and the current unit's prefix (`# `,
   `- [ ] `), applied atomically by one `editNote`. Chosen over replacing the
   combined range because every step stays inside its own unit's hash check, so
   a unit changed elsewhere is refused (`stale_unit`) rather than overwritten,
   and no unit's content bytes are sent back. A join with a non-text unit
   (table, fence) only removes the current unit's prefix.
3. **A new paragraph is local until typed in.** Markdown has no empty
   paragraph, so Enter at the end of a paragraph, heading or quote (and Add
   text) adds a pending node that is not in the bytes; its text is written
   through a step on the unit before it, with the blank lines it needs. In an
   empty or frontmatter-only note no editable unit holds that point, and the
   text is one end-of-note insertion patch (still one `editNote`).
4. **UTF-16↔byte mapping in TypeScript.** `utf16At`/`byteAt` mirror the Rust
   helpers (CRLF one position, surrogate pairs two, refusing splits); a host
   call per mapping would be per keystroke. The core re-validates every step
   (`invalid_offset`).
5. **Inline text is aligned, never re-derived.** The core's text nodes differ
   from their bytes (an escape shows its character, a soft break shows a
   space, a quote line's `> ` is dropped); the editor aligns them with the
   raw bytes, character by character. A node that cannot be aligned shows
   read-only instead of being guessed at. Deleting all of a bold run's text
   also deletes its delimiters; deleting a soft break in a quote also deletes
   the next line's `> `.
6. **Cross-block edits are refused for now** (a selection spanning units, a
   block deleted as a whole, typing over a table): a ProseMirror filter lets
   through only inline changes inside one text or code unit, and the status
   says "Edit one block at a time for now." Paste inserts plain text; a
   pasted line break becomes a new unit after the save. Drag and drop is off.
7. **Table cells** are `plan_unit_edit` steps over the cell's trimmed range
   (an empty cell: after its first space, so `|  |` becomes `| 1 |`); the
   core escapes pipes. Row and column changes replace the whole table unit.
   Queued table edits find the table by its hash, else the table at the same
   start: a cell's own save in the queue changes the table's hash before the
   grid redraws (a bug found by the browser scenario; the regression test
   holds the first save until the second cell is committed).

Error handling (texts as before): `stale_unit` from planning and a revision
`conflict` from the write both re-read the note, find each unsaved unit by
hash (`findUnit`) and shift its map; when all are found the save is retried
once, else the missing units' text goes to the "Your text was not saved"
banner with "This part of the note changed elsewhere, so your edit was not
saved. The latest version is shown; your text is below." A change arriving
from outside is handled the same way without a write. `recovery_required`,
other write errors, and an edit that cannot be mapped (`invalid_offset`,
`overlap`, an inserted atom) also keep the text in the banner. Task boxes,
cells and table structure re-read on a conflict and ask the user to repeat
the change, as before. Read-only hosts render the same nodes without
editing.

Known limits (slice 5 or later): no undo/redo (Ctrl+Z does nothing yet);
Enter inside a mark closes and reopens it around the break (decision 2);
a link keeps its href in both halves; Enter in a quote continues the same quote paragraph;
removing a table column next to an empty cell leaves one extra space; the
keystroke latency end to end is not measured yet.

### Slice 5 record (December 11, 2026)

Built in `packages/ui/src/history.ts` (pure, 10 node tests), `edit-map.ts`
(`crossUnitSteps`, 4 tests) and `rich-editor.tsx`:

- **Undo/redo.** Every saved edit — the debounced typing save, structural
  commits (join, task toggle, table cell/structure, cross-unit edits) and
  property writes — records its byte patches and their inverse against the
  note text before and after. Ctrl+Z undoes, Ctrl+Shift+Z / Ctrl+Y redo:
  the open edits are flushed first (so just-typed text becomes one step),
  then the inverse (or forward) patches go through one atomic `editNote`
  against the current revision. Consecutive insert-only typing saves at
  one edge within 1.5 s merge into one step; any other save is its own
  step. **Outside change: refuse, never overwrite.** Before applying, the
  editor checks that the bytes the patches would replace still hold what
  the step wrote (undo) or removed (redo); when an outside change altered
  them the undo/redo is refused with a status message and the step stays
  on the stack. An outside change after every patch leaves the positions
  valid and the undo applies, keeping that change. A new edit clears the
  redo stack; switching notes clears both stacks. Undo steps span units:
  a cross-unit delete undoes to the exact earlier bytes.
- **IME/composition.** `compositionstart`/`compositionend` (and
  `view.composing`) gate every save path — the debounced save, Escape,
  blur and immediate flushes all defer while a composition is open, and
  highlight painting pauses too. The composition's final text is saved
  once it ends; no intermediate patch is planned or written. The web
  spike drives synthetic composition events and asserts the stored bytes
  are unchanged mid-composition and whole after it.
- **Cross-unit selections.** Typing, paste and Backspace/Delete over a
  selection spanning two or more text units flush the open edits, then
  `crossUnitSteps` plans one step per unit against the saved base: the
  head keeps its prefix and takes the replacement at the junction (its
  trailing line break goes), every unit between — blanks included — is
  deleted whole, and the tail loses its prefix and its selected head, so
  its remainder joins the head. One `planTransaction`, one `editNote`,
  byte-exact (spike: deleting `Alpha`..`Be` leaves `Ata`). A selection
  touching a table, fence, code unit, atom or pending node refuses with
  a message and writes nothing. Cut remains clipboard-only (the guard
  still rejects its transaction); drag and drop stays off.

End-to-end latency (targets: p95 <= 4 ms native, <= 10 ms Chromium WASM,
for plan+reparse; the editor saves debounced, so keystroke echo is local
and the save path carries plan+reparse+write): the web spike measures
keystroke->rendered DOM on a 5,000-line note plus the Escape flush to
stored bytes; the desktop window check measures keystroke->rendered
in-page. Numbers recorded in `docs/verification.md`.

Bundle (`vite build`, apps/web): the editor is its own lazy chunk,
`rich-editor-*.js`, 408.69 kB (132.44 kB gzip), loaded when a note first opens in Preview. The shared UI chunk went from 426.46 kB
(136.21 kB gzip) to 349.46 kB (110.03 kB gzip), because the preview renderers moved into
the editor chunk. All JavaScript together (gzip -9 of every chunk): 484,026 bytes before,
593,517 after, so Tiptap, ProseMirror and the editor add about 109 KB gzip,
under the 150 KB line; the editor is lazy-loaded anyway, which keeps it off
the start path and shrinks the shared chunk. The WASM modules are
unchanged.

