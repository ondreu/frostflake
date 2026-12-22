# Mermaid editor core

The editor people use now reads and writes diagrams in the shared interface
(`packages/ui/src/mermaid-parts.ts`, `mermaid-kinds.ts`, `mermaid-flow.ts`), for
every kind of diagram, and writes the fence through the same revision-checked
patch ([design](design/diagrams.md)). This crate still finds the fences for it
and serves agents through MCP (`read_mermaid`, `edit_mermaid`).

Design for the visual Mermaid editor's foundation. This slice is core
only: no UI. The user builds the visual editor later (with Codex); every
function it will need already exists here, over the same lossless model
the rest of the core uses.

## Model

A new crate, `crates/pkm-mermaid` (pure Rust, no filesystem, no deps
beyond serde/serde_json and optional schemars for MCP schemas; it
compiles to wasm with zero imports). The crate knows only about the
body of one ` ```mermaid ` fence. `pkm-core` is not needed inside it:
it speaks in byte ranges and patch structs of its own, and hosts apply
the patches through the existing revision-checked note edit
(`Vault::edit_note_patches`, the web host's `applyPatches`, the desktop
`edit_note` command — the same write every other core feature uses).

Parsing a fence body yields a [`Diagram`]: the original body bytes
plus a list of items, one per source line, each keeping its exact byte
span in the body. Nothing is normalised on parse:

- Blank lines, `%%` comments (including `%%{init}%%` directives),
  frontmatter (`---` … `---`) and anything not understood is an
  `Opaque` item kept verbatim.
- A line the parser understands becomes a typed item (node, edge,
  subgraph start/end, direction, class/style, participant, message,
  note, activation, block open/else/end, …) with the spans of its
  parts (ids, labels, arrow text) so an edit can replace exactly those
  bytes.
- `print()` of an unedited diagram is byte-identical to the input.
  That is the round-trip property, and it holds for every diagram,
  supported or not: unsupported diagram kinds (`erDiagram`, `gantt`,
  `pie`, `mindmap`, …) parse as a header plus opaque lines and print
  back unchanged.

## Edits as byte patches

Every edit produces minimal byte patches **against the fence body**
(same shape as the rest of the core: `{start_byte, end_byte,
replacement}`, sorted, non-overlapping, in body coordinates). Applying
the patches to the body changes only the bytes the edit must; lines the
edit did not touch — comments, blank lines, opaque lines, another
diagram in the same note — are byte-identical afterwards (the tests
assert this).

Operations are applied in order, each seeing the previous ones, and
the list is all-or-nothing: the first failing operation plans nothing.
Editing works on the item list: a relabel rewrites one line's label
span (or the whole line when the new label cannot live in the old
brackets), a delete removes whole lines, an add inserts a new line at
a tracked position with the diagram's own line ending and indentation.
When a multi-line edit is easier as a whole-body patch (node moves
between subgraphs, participant deletes with their messages), the
planner rewrites the affected lines but keeps every untouched line's
original bytes, so the patch spans only touched lines.

Node/participant/state/class names for new items are generated stable
and readable: `n1`, `n2`, … (flowchart) / `P1`, `P2`, … (sequence) /
`s1`, `s2`, … (state) / `Class1`, `Class2`, … (class), skipping names
already in use, so an edit is deterministic for a given diagram.

## Supported syntax

Flowchart (`flowchart` and legacy `graph` headers, directions
`TB TD BT RL LR`, also `flowchart/elk`):

- Nodes: `A[Label]`, `A(Label)`, `A{Label}`, `A((Label))`,
  `A(Round)`, `A(((Circle)))`, `A[[Sub]]`, `A[(DB)]`, `A[/Tab/]`,
  `A[\Tab\]`, `A[/Trap/]`, `A[\Trap\]`, `A{{Hex}}`, `A>Flag]`,
  `A[/Parallelogram\]`, `A@{ shape: …, label: "…" }`, bare ids and
  quoted ids; labels quoted (`A["a; b (c)"]`) or not, with `#9829;`
  style entities. Shape names: `rect square round stadium subroutine
  cylindrical circle double-circle rhombus diamond hexagon
  parallelogram parallelogram-alt trapezoid trapezoid-alt humor…
  (newer `@{}` spellings: `cylinder`, `odd`, `trapezoid`, …)`.
- Edges: `--`, `---`, `-->`, `==>`, `===>`, `-.->`, `-.-`, `--x`,
  `--o`, `x--x`, `o--o`, `<-->`, `<--`, `--`, `~~~` (invisible),
  with `|label|`, `: label` after `--`, `2x` thickness (`===|label|`),
  `--x`, dotted `-. x .-`, and chained `A --> B --> C`. Edge text is
  kept so a retype only swaps the arrow token.
- `subgraph Id["Label"] … end`, nested, with a per-subgraph
  `direction` line; `classDef Name props`, `class A,B ClassName`,
  `style A fill:#…`, `linkStyle 0 stroke:…`, `click A "…"`.
- `%{init}` directives and frontmatter stay opaque (rendering config,
  never touched by edits).

Sequence (`sequenceDiagram`):

- `participant A as Alice`, `actor A`, `alias` is the `as` form,
  `create participant`, `destroy`, `box … end`, `autonumber`,
  `activate A`, `deactivate A`, `+A` / `-A` on messages, `A->>B: text`,
  `A-->>B`, `A->B`, `A--B`, `A-xB`, `A--xB`, `A-)B`, `A--+)B` with
  `:` text and `;` in text, `Note right of A:`, `Note left of A:`,
  `Note over A,B:`, `loop … end`, `alt … else … end`, `opt … end`,
  `par … and … end`, `critical … option … end`, `break … end`,
  `rect … end`, `autonumber`. `alt`/`opt`/`loop` blocks nest.

State (`stateDiagram` and `stateDiagram-v2`):

- States: bare ids, `state Id`, `state "Description" as Id`,
  `Id: Description` (the description may sit on its own line),
  `state Id <<choice>>` / `<<fork>>` / `<<join>>` pseudostates.
- Transitions `A --> B` with an optional `: label`; `[*]` start/end
  endpoints. Composite states `state Id {` … `}`, nested, with their
  own inner transitions, an optional description line, the `--`
  concurrency separator, and a per-composite `direction` line.
- Notes: `note right of Id : text`, `note left of Id : text`, and the
  block form closed by `end note`. Top-level `direction` likewise.
  Styling lines (`classDef`, `class`, `:::` suffixes) stay opaque.

Class (`classDiagram`):

- Classes: `class Name`, `Name~T~` generics, `Name["Label"]` labels,
  backtick-quoted names, and brace bodies `class Name {` … `}` with
  one member per line. Members carry an optional visibility (`+ - # ~`)
  and classifier (`*` `$`); attributes read `Type name` (or
  `name : Type`), methods `name(args) ReturnType`. `<<annotation>>`
  lines inside a body (e.g. `<<interface>>`) are typed.
- Colon members `Name : member` outside a body.
- Relationships: every arrow kind (`<|--`, `*--`, `o--`, `-->`, `--`,
  `..>`, `<|..`, `..`, the reversed spellings, two-way `<|--|>`, and
  the `()--` / `--()` lollipops), each with an optional
  `"cardinality"` on either side and a `: label`.
- Namespaces `namespace Name {` … `}` (nested, dotted names, optional
  `["Label"]`), `note "text"` and `note for Class "text"`. Styling
  and interaction lines (`classDef`, `class A B`, `style`, `click`,
  `link`, `callback`) stay opaque.

Anything else inside a supported diagram (newer spellings, `@{}` with
unknown shapes, `linkStyle` edge indices we cannot map, ER/gantt
bodies, …) stays opaque and byte-identical; edits to typed lines next
to it still work.

## Interfaces

- JSON entry points in the crate: `mermaid_model_json(body, index?)`
  is folded into `model_json(source, request)` at the note level (see
  below); at the fence level `Diagram::parse` / `to_json`, and
  `edit_json(body, operations_json)` returning
  `{"patches":[{start_byte,end_byte,replacement}], "changed": bool}`
  or `{"error", "message"}`.
- Note level (`pkm-core` re-export is deliberately avoided; the crate
  works on whole-note source so hosts need no fence finding):
  `mermaid_model_json(source, {"index": n})` lists every mermaid fence
  with its typed model; `mermaid_edit_json(source, {"index": n,
  "operations": [...]})` plans the patches in **note** coordinates.
  `index` counts mermaid fences only, from 0.
- Operations per kind. Flowchart and sequence as before. State:
  `add_state` (description, optional `id`/`composite`/`kind`
  `choice`/`fork`/`join`), `rename_state`, `relabel_state`
  (`description: null` clears), `delete_state`, `add_transition` /
  `relabel_transition` / `delete_transition` (by `from`/`to` or by
  `index`; with `from`/`to`, `index` counts among the matches),
  `move_state` (into a composite, or out with `composite: null`),
  and the shared `set_direction` (with `subgraph` naming the
  composite state). Class: `add_class` (optional `annotation` /
  `namespace`), `rename_class`, `delete_class`, `add_member` /
  `edit_member` / `delete_member` (by class name and member `index`),
  `add_relationship` / `relabel_relationship` /
  `retype_relationship` / `delete_relationship` (by `from`/`to` or by
  `index`).
- MCP: read tool `read_mermaid(path, index)` (index optional, default
  0; returns the model plus the note revision) and write tool
  `edit_mermaid(path, expected_revision, index, operations[])`
  (write mode: `--allow-write` or the route is absent; all-or-nothing;
  `changed: false` writes nothing). Replays use the batch journal,
  exactly like `edit_drawing`.
- WASM (pkm-web): `pkm_mermaid_model(source, request)` and
  `pkm_mermaid_edit(source, request)`; `apps/web/src/core.ts` wrappers
  `mermaidModel` / `planMermaidEdit`.
- `packages/ui/src/host.ts`: types only (`MermaidModel`,
  `MermaidOperation`, optional `NoteHost.mermaidModel?` /
  `planMermaidEdit?` signatures). No UI, no CSS in this slice.
- Desktop (Tauri): `mermaid_model` and `plan_mermaid_edit` commands
  if trivial — they are (thin wrappers over the JSON entry points);
  `desktop_checks.sh` then applies and is run.

## Tests

Red first, then green, in `crates/pkm-mermaid/tests/`:
round-trip on 15+ synthetic flowcharts, 10+ sequence diagrams and
16+12 state/class diagrams (every supported form plus unsupported
bodies that must survive as opaque), every operation, CRLF, tabs,
odd spacing, `%%` comments, non-ASCII and quoted labels with special
characters, one edit in a multi-fence note changing only that fence,
and a deterministic random-sequence test per kind (splitmix64 PRNG,
no extra dependency) asserting every accepted intermediate body
parses back with the same model. Host bindings get one test each
(vault write + stale revision, MCP read/write, WASM ABI, web_core_abi).

## Visual editor (flowcharts, implemented)

The block menu's **Visual editor** action reads the fence with the shared core
model. A flowchart opens a full-screen Visual/Source editor; any other kind
opens the existing block source editor with a short note instead, so hand-written
source is never silently converted or discarded.

Visual operations are `add_node`, `rename_node`, `relabel_node`, `reshape_node`,
`delete_node`, `add_edge`, `delete_edge` and `set_direction`. Each is a separate
call to `host.planMermaidEdit` and is written with `host.editNote` at the revision
the note view read; the core plans byte patches, so comments, blank lines, other
fences and the rest of the note stay byte-identical. Undo uses the note editor's
history. **Reload** re-reads the note after an outside write; the model also
refreshes when the note source changes. The Source tab applies a hand edit as a
byte-minimal patch (`mermaidSourcePatch` trims common prefix and suffix bytes),
keeping CRLF and surrounding lines intact. Every way out of the editor saves
typed source; when the diagram changed elsewhere meanwhile, nothing is
overwritten until the person picks their text or the latest version. A label or
name is written once, when typing ends, and a name Mermaid cannot read is
refused beside the field. An arrow is deleted by its index, so two arrows
between the same nodes stay apart.

The layout, controls and tokens follow `docs/design/examples` (both Glacier
themes, both densities, phone width). All strings are stable `mermaid.*` i18n
keys with English defaults. Web and desktop scenarios in `web_spike.mjs` and
`desktop_window.mjs` pin each operation's bytes, undo, an outside edit and the
unsupported-kind fallback; `packages/ui/tests/mermaid-editor.test.ts` covers the
pure helpers.

## Next diagram types (recommended order)

1. **ER** (`erDiagram`) — entities and relationships, same shape.
2. **gantt** — tasks/sections/milestones; needs date/milestone spans.
3. **pie** — title + `"label": value` lines; trivial parser.
4. **mindmap** — indented tree; indentation is the structure, so the
   line model fits but edits are indent edits.
5. **timeline** — `section` + periods; like mindmap.
6. **journey** — tasks with scores/actors; small typed lines.
7. **quadrantChart**, **gitGraph**, **sankey**, **xychart**, **radar**,
   **requirementDiagram**, **c4**, **architecture**, **packet**,
   **kanban**, **wardley**, **venn**, **treemap**, **ishikawa** —
   mostly data tables; opaque round-trip already works, add typed
   lines per type as the visual editor needs them.
