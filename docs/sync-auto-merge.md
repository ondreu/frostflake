# Automatic sync conflict resolution

Status: design decided December 11, 2026; steps 1 (structured merge), 2
(pending-conflict records) and 3 (rename and binary wiring, below) are
implemented. Step 4 (history exposure UI) is specified at the end. This note
refines `docs/sync.md` (server path) and `docs/p2p.md` (mesh) where they
currently make a conflict-copy file. Read with those two documents.

## The decision, and what I changed in the proposal

The user's December 11 decision: sync should practically never ask the user
anything or leave clutter; conflicts resolve automatically; a prompt only for
rare edge cases. The user's refinement the same day overrides the original
point 3: when both sides changed the *same words*, show a conflict prompt
(keep mine / keep theirs / keep both) instead of silently picking the later
edit. Until the user answers, the note stays usable and nothing is lost, and
no conflict-copy file appears in the vault.

The proposal I was given had four points. Reviewed critically:

1. **Structured three-way merge on the syntax tree before falling back to
   lines.** Accepted, with one correction: the existing line/word merge in
   `pkm_core::merge` already covers most of this (per-block in effect, front-
   matter per key, task checkbox, both insertions kept). What it misses is
   exactly what step 1 adds: edits to different *cells of one table row*,
   a *reorder* opposite an edit, and any case where a conflict in one block
   would discard a provably disjoint change in another block. So the block
   merge is a *fallback* after the line/word merge refuses, not a replacement:
   changing the primary merge would risk the byte-preservation guarantees the
   existing tests pin, for no gain. The block merge walks the top-level blocks
   of the `pkm_syntax` tree, pairs each side's blocks with base by exact text
   (so a reorder is not an edit), merges inside a block both sides changed
   (cells, words, checkbox), and refuses only when the inside refuses.
2. **Edit vs delete, rename vs edit, rename vs rename.** Accepted as the
   target rules; they are not all in `merge3` today. Edit-vs-delete already
   holds (edit wins) in the mesh view and must hold in the server client.
   Rename rules live in the sync/mesh layers, not in the text merge; they are
   step 3 below.
3. **True overlap: later edit wins silently, loser only in history.**
   *Changed by the user's refinement:* the same-words case now asks. A
   frontmatter key changed differently on both sides counts as the same-words
   case. Binary attachments changed on both sides also become a pending
   conflict. Nothing is picked silently.
4. **A conflict copy (or prompt) only when history cannot hold the loser.**
   With the refinement, the prompt is the general answer and a file is never
   the answer: both versions are held as versions (server: the queued and the
   head version; mesh: the two heads), so history always holds the loser.
   Section "When a copy is still unavoidable" names the remaining seams.

One more correction to the proposal, on safety: "the mesh/sync history already
keeps every version" is true for the server path (every accepted version is
kept; the base plaintexts are stored per revision in local sync state) and
true for the mesh (every log entry is a version, kept forever). It is *not*
a user-visible history today: no UI or MCP tool lists a note's versions. So
"see other version" cannot be promised until step 2 exposes it. The design
below makes that exposure part of step 2, in the core, so every host inherits
it. Until step 2 lands, the prompt keeps both versions reachable through the
pending-conflict record, which is deliberately enough to answer safely.

## Principles

- **No clocks decide.** `docs/sync.md` already forbids clock ordering ("The
  vault sequence orders everything"). The proposal's "later edit time" for
  overlaps and renames conflicts with that and with devices whose clocks
  differ. Deterministic tie-breaks use content and ids (device id, version
  id, creation sequence), never wall time. Timestamps appear only in display
  names. This also removes a whole class of "two devices disagree on who was
  later" bugs: with no clocks, every device computes the same winner.
- **No file for a conflict.** A conflict-copy file is vault clutter the user
  must notice, understand, and delete by hand; it also syncs everywhere. The
  pending-conflict record replaces it: both versions stay in history, the
  note shows one side (see "Usable meanwhile"), and the prompt waits.
- **Merge in the core, once.** `pkm_core::merge::merge3` is used by both the
  sync client (`pkm-sync::engine`) and the mesh (`pkm-mesh`). The same holds
  for `conflict_info` and the pending-conflict types: one implementation, so
  the two paths cannot drift. The mesh already gates peers on
  `MERGE_ALGORITHM`; any change to `merge3`'s result bumps it, so a device
  running the old merge refuses to sync rather than silently diverging.
- **Bytes outside changed regions are untouched.** The existing merge's
  central guarantee, kept: BOM, CRLF, a missing final newline, decomposed
  accents, and every byte neither side changed survive exactly. The block
  merge keeps it by concatenating block texts taken verbatim from the three
  inputs; the tests below pin it.
- **Symmetric.** `merge3(base, a, b)` keeps every non-overlapping change of
  both sides, and swapping `a` and `b` gives the same bytes. When both sides
  only inserted at the same place, both are kept in the order of the two
  texts, not of who asks: the editor, a peer and the server each call their
  own side `ours`. It is not a clock and not a coin flip.

## The merge, after step 1

`merge3(base, ours, theirs) -> Clean(text) | Conflict`, unchanged signature,
so both callers compile unchanged:

1. Fast paths: identical sides, one side unchanged.
2. Frontmatter per key (existing), body by the line merge, inside a conflicted
   prose region by words (existing): different sentences of one paragraph,
   different lines of one block, a checkbox toggle opposite a text edit,
   both insertions at one place, frontmatter keys changed on one side only,
   set-valued keys taking both sides' additions and removals.
3. **New: by top-level blocks** (only when step 2 refuses). The `pkm_syntax`
   tree's root children are the blocks (frontmatter, headings, paragraphs,
   lists, tables, fences, quotes, HTML, math). Pairing by exact block text
   first means a pure reorder pairs every block, so the edit on the other
   side lands on the block it edited. Inside a block both sides changed:
   a table row merges cell by cell (a cell only one side changed takes that
   side; the same cell changed differently refuses); anything else goes
   through the line/word merge, which is where task checkboxes and prose
   sentences already merge. Insertions neither side pairs with base are kept
   from both sides, in the order of the two texts. A block one side deleted and the other
   edited keeps the edit.
4. `Conflict` only for a true overlap: the same words changed differently,
   the same table cell, the same frontmatter key, or a word change touching
   Markdown syntax (a link target, a wikilink, emphasis, a code span) on a
   line the other side edited. For those, `conflict_info` (step 1, in the
   core) returns the kind, every overlapping byte range in base/ours/theirs,
   and both versions as written. The same frontmatter key changed
   differently is `SameWords`, per the refinement.

What step 1 deliberately does not do: code, math, and raw HTML never merge by
words (the tree's prose mask forbids it, and the block merge keeps that: a
code block changed on both sides in the same lines refuses). A watched-form
edge stays refused rather than guessed.

## The pending conflict (steps 2-4, designed here)

### Data in the core

One record per note, held by the replica (mesh log / server local sync state),
never as a vault file:

- `base`: the common ancestor text (mesh: the merge base version; server: the
  stored base plaintext), or `None` when there is none.
- `ours` / `theirs`: both versions' bytes (for a binary attachment, the blobs'
  ids; the bytes are in history either way).
- `ranges`: the overlapping byte ranges from `conflict_info`, so a UI can
  highlight exactly the words at stake.
- `kind`: `SameWords`, `SyntaxTouch`, `BinaryOrKind`, `Structure`, `NoBase`.
- `heads`: the version ids the record was made from, so answering against a
  newer head replans instead of overwriting.

One core call resolves it: `resolve_pending_conflict(note, choice)` with
`choice` = keep ours | keep theirs | keep both. "Keep both" writes ours at the
note's path and theirs as the note's next version under the same `file_id`
(history) -- for text, keep-both may also offer the merged-with-markers form
later; the core treats it as ours-at-path plus theirs-in-history, which loses
nothing and needs no marker syntax. For a binary attachment, keep-both keeps
ours at the path and theirs as the other version; the user renames later if
they want both files, deliberately, not as clutter.

Exposed on every host and MCP (step 2): a list operation ("pending conflicts",
with kind, ranges, and both sides' previews) and the resolve call above. The
UI shows a quiet badge on the note and the three choices; the MCP tool returns
the same record. No host invents its own conflict state.

### Usable meanwhile

While a conflict pends, the note shows one side -- deterministically the
`ours` of the merging device in the mesh view is *not* well-defined across
devices, so the shown side must be a function of the two versions alone:
the lower version id (mesh) / the head the server accepted first (server
path, which is also the vault-sequence order). Both devices compute the same
shown side. The other version is one history step away. Editing the shown
side is allowed and moves the conflict: the new edit becomes a new version
based on the shown head, and the pending record now names that head as base;
if the user then edits the pending side's text away, the conflict dissolves
(the texts agree again) and the record clears itself. Nothing is ever
overwritten silently: writing over a pending note goes through the normal
revision-checked path, which is exactly how dissolving happens.

The same goes for the mesh since December 30 (merge algorithm 18). The shown side
is the one whose line begins with the lower version id: the first version the other
side does not have. That does not change with a save. Only an answer in the conflict
view, or text that agrees with the other side, ends the conflict. A pending note that
is moved leaves the other side at the old path, as a note of its own.

An unsaved editor draft is never touched (existing rule, unchanged): its save
is revision-checked against the shown head, and the editor offers the same
three choices against its draft as `theirs`.

### Binary attachments

Both sides changed the bytes: a pending conflict of kind `BinaryOrKind`, both
blob sets in history, the shown side by the same deterministic rule. No
conflict-copy file, ever: the server client records the pending conflict
instead of copying the loser's bytes to `Name (conflict, Device, date).bin`.
Answering "keep both" writes the other side under a deterministic numbered
sibling name (`Name (2).bin`, `Name (3).bin`, ...) chosen at resolve time —
the one case where a second file is the user's deliberate answer, made once,
when they ask — while the shown side stays at the path. `keep_mine` and
`keep_theirs` behave exactly as for text.

## Every case: what happens, what the user sees, where the loser lives

| Case | Result | User sees | Losing version lives |
| --- | --- | --- | --- |
| Only one side changed | Clean, that side | Normal sync | n/a |
| Different paragraphs / lines / headings | Clean, both edits | Normal sync | n/a |
| Different sentences of one paragraph | Clean, word merge | Normal sync | n/a |
| Checkbox toggle vs task text edit | Clean, both | Normal sync | n/a |
| Different cells of one table row; different rows | Clean, per cell | Normal sync | n/a |
| Same table cell, differently | Pending conflict | Prompt: mine / theirs / both; note shows one side | History (the other head) |
| Reorder vs edit of a moved block | Clean, order + edit kept | Normal sync | n/a |
| Both insert at one place | Clean, both kept (in the order of the two texts) | Normal sync | n/a |
| Frontmatter: different keys | Clean, per key | Normal sync | n/a |
| Frontmatter: same key differently | Pending conflict (`SameWords`) | Prompt; note usable | History |
| Frontmatter: `updated`, two times | Clean, the later moment | Normal sync | n/a |
| Frontmatter: `tags`/`aliases` both add | Clean, set union minus removals | Normal sync | n/a |
| Edit vs delete | Clean, edit wins | Note stays | The delete is a tombstone version in history |
| Rename vs edit | Clean, both (step 3 wiring) | Note at new name, edited | n/a |
| Object given another type (moved and changed at once) vs edit | Server: clean, both. Mesh: not recognised as one file; both stay | Server: note at its new place, edited. Mesh: the edited note also stays at its old place | n/a |
| Rename vs rename | Deterministic winner by device id; other name in history (step 3) | Note at the winner's name; history lists the other name | History (the other rename version) |
| Same words, differently | Pending conflict (`SameWords`) | Prompt with highlighted ranges | History |
| Word change touching syntax vs nearby edit | Pending conflict (`SyntaxTouch`) | Prompt | History |
| Code/math/HTML same-line edits | Pending conflict | Prompt | History |
| No common base (independent creations) | Pending conflict (`NoBase`), or path-collision rule (server) / lowest version id (mesh) | Prompt / deterministic name | History |
| Binary attachment changed on both sides | Pending conflict (`BinaryOrKind`) | Prompt; shown side usable | History (the other blob set) |
| Binary attachment vs delete | Clean, edit wins (attachment stays) | Normal sync | Tombstone in history |

## When a copy is still unavoidable

Never as a system-made conflict copy. The remaining file-creating answer is
(a) the user chooses "keep both" for a binary conflict and wants both
files -- a deliberate numbered sibling written at resolve time (above), not
a copy the system makes unasked. The old seam (b) is gone: a queued edit
whose base plaintext was lost pends as a `no_base` record like every other
overlap (its bytes are saved to the local base store, which is history),
and a path held by a file over the sync size limit pends the same way
instead of writing the incoming version next to it. Every case holds both
versions by construction, so no conflict-copy file is ever made. If a
future history-pruning feature existed, pruned versions would need the same
treatment; there is none today (tombstones and versions are never pruned
in the first version, by design).

## Corpus: before vs after

`crates/pkm-core/tests/merge_corpus.rs`: 36 realistic concurrent-edit cases.
"Before" counts what the pre-step-1 merge would have refused (a visible
conflict copy in the sync client and the mesh). "After" counts what still
refuses and becomes the pending-conflict prompt instead of a file.

- Before step 1: **15 of 36** cases conflict (42%).
- After step 1: **12 of 36** still conflict (33%). The five rescued cases are
  the table cells of one row (2), the table header against a cell, and the
  two reorder cases. The remaining twelve are true overlaps (same word, same
  cell, same frontmatter key, syntax touch, code/math inline, inline-code
  line) -- exactly the prompt cases, so after step 3 they ask once with the
  ranges highlighted and make no file.
- December 2026 (sync gaps, merge algorithm 14): two more cases merge
  clean -- an insertion inside a fence opposite an edit to a different
  fence line (line-disjoint edits inside opaque blocks merge by lines,
  never by words), and base lines both sides deleted no longer block
  disjoint edits on the remaining lines. **10 of 36** still prompted.
- December 19 (merge algorithm 15): word edits on a prose line may
  change inline Markdown when an unchanged token separates the edits.
  Inline nodes are indivisible. The merged note must parse to exactly the
  inline nodes copied from the sources, with each node's kind and bytes
  intact. Link target versus word, link label versus word, and plain
  words around an inline code span now merge. **7 of 36** still prompt:
  same paragraph word, same heading word, same table cell, same frontmatter
  key, deletion versus edit of the same words, both sides editing the same
  code, and both sides editing the same math.
- December 22 (merge algorithm 16): two valid times in `updated` settle on the
  later moment. Devices on an older version stop syncing directly (device to
  device) with updated ones until they are updated too; nothing is lost, their
  edits wait. Sync through a server does not compare versions and goes on, so
  an old client there can still ask about `updated`.
- December 25 (merge algorithm 17): words both sides added at one and the same
  place, with nothing there changed, are all kept: a word someone went on
  writing stays in one piece, and one addition that continues the other is
  kept once. The order is that of the two texts, whichever of them a device
  calls its own; until now the editor and the server could put them the other
  way round. Words begun behind one space get a space between them, and two
  changes next to each other are both kept when each is in a word of its own
  ("charl thr" became "charlie thr" here and "charl three" there). It is
  refused where words would run together, where both additions
  begin or end with the same word (" the cat" and " the dog" are two versions
  of one phrase), or where the line holds inline Markdown at that place. Replacing or deleting
  the same words still asks. This is `merge3`, so it holds for sync through a
  server and for the open editor too. In the mesh, versions with several common
  ancestors (two devices that both write while they sync) are merged over a
  base merged from those ancestors, as Git's recursive merge does, instead of
  over one of them; before, text both devices already had was taken for a
  second change. Devices on algorithm 16 and 17 refuse to sync directly until
  both are updated; nothing is lost, their edits wait.

The corpus test also pins, for every clean case: swapping the sides gives the
same bytes, and merging twice gives the same bytes (deterministic).

## Steps 2-4: next tasks, precisely

2. **Pending-conflict record and resolution in the core.** Types
   `PendingConflict` (per note: base, ours, theirs, ranges, kind, heads) in
   `pkm_core::merge` beside `ConflictInfo`; `resolve` applying keep-ours /
   keep-theirs / keep-both as ordinary revision-checked writes. Wire the mesh
   view to show the deterministic side and carry the record instead of losers
   (the `losers` in `Replica::resolve` become the record); wire the server
   client's `merge_into`/`apply_remote` to record instead of copying. Expose
   `list_pending_conflicts` + resolve over MCP and the host APIs. Tests: a
   pending conflict survives restart, resolves each way, dissolves on
   agreeing edits, and never writes a vault file. Bump `MERGE_ALGORITHM`
   (already bumped by step 1: 5 -> 6; bump again if the view rule changes).
3. **Rename and binary wiring. DONE (December 12).** Server client: binary-
   vs-binary records a pending conflict (no copy file); rename-vs-edit
   applies both (a pull now finds a not-yet-pushed local rename by content,
   so neither push order splits the file); rename-vs-rename picks the
   smaller device name on every device — the loser re-asserts its name
   under the winner's head when its own device id is smaller, and accepts
   the winner's name when it is larger — with both rename versions in the
   file's history (`list_note_versions`). Binary `keep_both` writes the
   other side under a numbered sibling chosen at resolve time. A path a
   large local file holds pends instead of taking a conflict copy. Mesh:
   same rules in `resolve`/`view` — rename lineages collapse
   rename+edit and rename+rename (winner by author device id, then version
   id) into one file (since December 30 a rename is known only by the versions
   the new name goes on from, never by equal bytes; all names one note ever had
   are judged together, over the nearest version all their texts share, and
   without one each name stays a note of its own), history follows the lineage, binary `keep_both`
   appends the sibling version; `MERGE_ALGORITHM` bumped 7 -> 8. Tests:
   engine tests for both push orders of each row, mesh simulation tests
   for each row, and rename steps in the web/desktop sync harnesses.
4. **History exposure.** "Versions of this note" in the core (server: version
   list per `file_id`; mesh: the version DAG), exposed over MCP and the host
   APIs, so "see other version" is one call from any UI. Quiet indicator on
   the note when an auto-merge or a resolved conflict happened ("merged
   automatically -- see other version"), driven by the version graph, not by
   a file.

## Review, out loud

Changes to the proposal, and why:

- **Later-wins replaced by the prompt** (user refinement): a silent pick on
  the same words loses the user's own words without asking; the prompt is
  rare (12 of 36 corpus cases, and real concurrent same-word edits on two
  devices are rarer still) and keeps both sides reachable in history.
- **No clocks anywhere.** "Later edit time" and its tie-breaks are replaced
  by version-id / device-id / creation-sequence order, which every device
  computes identically. Clocks differ; ids do not.
- **Block merge after line merge, not before.** The line/word merge already
  merges blocks in effect for prose; putting blocks first would churn the
  pinned byte-preservation behavior. The block fallback rescues exactly the
  cases lines cannot (cells, reorders).
- **Keep-both is history, not a file.** For text and binary alike. A file
  the user did not ask for is clutter that syncs everywhere; a version in
  history is one click away and costs nothing.
- **The shown side while pending is deterministic from the versions.**
  "Keep both versions usable" needs one shown side every device agrees on,
  or two devices would show different notes and call it a merge.

Rogue risks I am naming for the reviewer: the block pairing by exact text
pairs a *changed* block with the base block it stands where, which is wrong
if a side both deletes a block and inserts a different one earlier in the
note -- the paired merge then tries cells/words inside unrelated blocks and
usually refuses, which is safe (prompt) but worth a corpus case if it shows
up. The corpus and the property tests in step 1 cover the common shapes;
adversarial interleavings stay prompt-bound by construction.
