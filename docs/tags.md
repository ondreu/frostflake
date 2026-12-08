# Tags

## Nested tags

Tags form a hierarchy by `/`: `#project/alpha/design` is under
`#project/alpha` and `#project`. The same rule holds for inline tags and for
the `tags` and `tag` frontmatter keys (`tags: [project/alpha]`,
`tags: project/alpha, area/home`, `tag: x/y`). The core owns every rule
below. Desktop, web, and MCP call it, so they agree.

### Where a tag comes from

- **Inline:** the `Tag` nodes of the pkm-syntax tree, outside wikilinks and
  embeds. The tree already leaves out code spans, fences, indented code, HTML
  blocks, comments (`<!-- -->` and `%% %%`), math (`$…$`, and `$$` blocks
  that start a line), link targets, and URLs.
  `pkm_retrieval::metadata::tags` reads these, and so do the index, the tag
  tree, and the rename. A rename therefore rewrites exactly the tags that the
  filters and the tree count.
- **Frontmatter:** each string item of a `tags`/`tag` list, or each part of a
  `tags`/`tag` string split at commas and spaces. Numbers and other
  non-string values are not tags.

### Normalization (`metadata::normalize_tag`)

The rule before this change: trim, strip leading `#`s, lowercase. It is
extended here, and the extension is listed under the decisions below:

1. Trim whitespace and strip leading `#`s.
2. Compose to Unicode NFC.
3. Split at `/`. Trim each segment and drop the empty ones. This covers
   `a//b`, a leading or trailing `/`, and `a / b` in frontmatter.
4. Lowercase each segment and join with `/`.

A tag that normalizes to the empty string is no tag.

### Segments and hierarchy

A segment is the text between two `/`, after normalization. It is never
empty, and any character the source allows may appear in it. Inline tags
allow letters, digits, `_`, `-`, and `/` (the pkm-syntax rule). Frontmatter
allows any text. Every proper prefix of segments is an ancestor:
`a/b/c` has the ancestors `a/b` and `a`. An ancestor exists in the tree even
when no note carries it directly.

### Matching (`metadata::tag_matches(tag, filter, mode)`)

Both arguments are normalized names. `TagMatch::Descendants` is the default:
the filter matches its own name and every name below it (`project` matches
`project` and `project/alpha`, but not `projects` or `pro`).
`TagMatch::Exact` matches the name only. Listing and search (desktop, web
server, and MCP through pkm-vault-fs), tasks, and Bases `file.hasTag` all use
this function. Bases always use descendants, as Obsidian does. The graph does
not filter by tag.

### Edge cases

| Input | Result |
|---|---|
| `#a/` | `a`. The tree stops before a trailing `/`. |
| `#/a` | `a`. The tree reads `/a`, and normalization drops the empty first segment. A rename rewrites the whole name, so `#/a` renamed to `b` becomes `#b`. |
| `#a//b` | `a/b`, for the same reason. A rename replaces only the matched prefix: renaming `a` to `q` gives `#q//b`. |
| `tags: [a/]`, `[/b]` | `a`, `b`. |
| `#Project`, `#PROJECT` | Both are `project`. The tree shows the normalized name. A rename writes the target exactly as typed. |
| NFC `#café` and NFD `#café` | Frontmatter: both are `café`. Inline NFD: the tree stops before the combining mark and reads `cafe` (see *Blocked*). A rename skips such a note rather than splitting the character. |
| `#2026/12` | Not a tag inline: the tree refuses tags made only of digits and `/` (see *Blocked*). In frontmatter, `2026/12` is a tag. `#123` and `tags: [123]` are not tags. `#a/1` and `#2026/q4` are tags. |
| `#a.b`, `#a:b`, `#a,b` | `a`, followed by text (tree rule). |
| `[#tag](url)` | The link text holds a tag and the target does not. A rename changes the text only. |
| `[[Note#tag]]`, `[x](n.md#tag)`, `http://x/#tag` | Not tags. |
| `` `#x` ``, fences, `<!-- #x -->`, `%%#x%%`, `$#x$`, `$$` block, `<div>` HTML block | Not tags. |
| `$$` that opens mid-line and spans lines | The tree reads the later lines as prose, so `#x` there is a tag (see *Blocked*). |
| `<span>#x</span>` | A tag. Inline HTML does not hide it. |
| `#🙂`, `#a🙂b` | Inline: no tag, and `a`. Emoji are not tag characters (tree rule). `tags: [🙂]` in frontmatter is a tag. |

### Tag tree (`Vault::tag_tree`, MCP `list_tags`, desktop `tag_tree`, WASM `pkm_tag_tree`)

One JSON shape everywhere:

```json
{"tags": [{"name": "project", "segment": "project", "direct_notes": 1,
           "total_notes": 3, "children": [...]}],
 "tagged_notes": 4}
```

`direct_notes` counts the notes that carry the name itself.
`total_notes` counts the distinct notes that carry the name or a
descendant. A note with `#a` and `#a/b` counts once in `a`. The same tag
inline and in frontmatter counts once per note. Children are sorted by
segment in code-point order. `prefix` (normalized) returns only that node's
subtree, or an empty list. Only notes the client may read are counted. The
vault keeps each note's tags keyed by file size, times, and inode, as sync's
hash cache does, so a repeated call reads only changed files.

### Renaming a subtree (`rename_tag` batch operation, MCP `rename_tag`)

`rename_tag(from, to)` rewrites every occurrence of `from` and its
descendants: `#from/x` becomes `#to/x`. Only the bytes of the tag name change:

- Inline: the matched prefix of the tag name, from after `#` up to the end of
  the segments that make up `from`. The rest (`/x`) stays byte for byte.
- Frontmatter: the same prefix inside the scalar. Quotes, list style (flow or
  block), string form, comments, and order stay. When the rename makes two
  items of one key equal, the later one is removed with its separator or
  line. Every frontmatter change is checked by parsing the result again. If a
  direct byte edit cannot be checked (escapes, multi-line scalars, anchors),
  the key goes through `edit_frontmatter`, which keeps list or string form
  and key order but writes a flow list. If that fails too, the note is
  skipped with `frontmatter_unsupported`.
- Every planned note is parsed again. Its tag set must equal the old set with
  the rename applied, or the note is skipped (`unexpected_result`).

**Merge, never duplicate.** If `to` already exists, the subtrees merge. A note
carrying both ends up with one tag: frontmatter duplicates are removed, and
inline duplicates are already one tag (prose text is never deleted).

The rename is one batch item that stands alone in its batch, like a move.
`preview_batch` (or MCP `rename_tag` with `dry_run: true`) returns every
update (`path`, `expected_revision`, byte range, replacement), the notes
skipped with reasons, and a `plan` hash over all of them. `apply_batch`
applies the item only when the current plan has the same hash. Otherwise it
is rejected with `tags_changed` and nothing is written. Notes are then written
one by one, each checked against its expected revision. A note changed after
the check is not written and is reported in `tag_conflicts`. The journal
records each note's planned revision, so a resend after an interruption
finishes the remaining notes and changes nothing twice.

## Decisions made without the user

- **NFC in `normalize_tag`.** NFD and NFC spellings of one word are one tag.
  Alternatives: leave forms distinct (the old behaviour), or fold diacritics
  as search does. Why: two visually identical tags that filter differently
  are unpredictable, and folding diacritics would merge distinct Czech words.
  Easy to change: one function, and nothing persists normalized names.
- **Empty segments are dropped** (`#a//b` → `a/b`, `#/a` → `a`, `a/` → `a`).
  Alternatives: treat such text as no tag, or keep empty segments. Why: the
  editor already highlights these as tags. Dropping them keeps every
  highlighted tag findable and gives the hierarchy no empty levels. Easy to
  change.
- **Descendants by default everywhere**, including tasks and the existing
  `tags` filters of listing and search. Alternative: descendants only when
  asked. Why: the user request says a parent filter matches its children, and
  Bases and Obsidian already behave this way. MCP `list_notes`, `search`, and
  `list_tasks` take `tag_match: "exact"` for the old behaviour. Easy to
  change.
- **The tree shows normalized (lowercase) names** with no display casing.
  Alternative: show the most common original spelling. Why: the filter
  compares normalized names, and a display spelling needs a tie-break rule
  that the UI pass should decide with the user. Moderate to change: add a
  field.
- **Children sorted by code point**, not naturally (`2026/10` before
  `2026/2`). Alternative: natural or locale order. Why: deterministic and
  identical in WASM and native. The UI may sort again. Easy to change.
- **`rename_tag` applies with a plan hash, not the full update list.** A move
  carries its `link_updates`. A tag rename can touch hundreds of notes, and
  a hash over every update (with its expected revision) gives the same
  guarantee: the client applies exactly the plan it previewed. Easy to
  change.
- **The target name must read back as one inline tag** (`#to` parses as a tag
  named `normalize(to)`). This refuses `2026` alone, spaces, and emoji, so a
  rename never creates a tag that the inline parser would not see.
  Alternative: allow any frontmatter-only name. Easy to relax.
- **The target is written as typed** (after trimming `#` and empty segments,
  NFC). A case-only rename (`Project` → `project`) rewrites the occurrences
  whose bytes differ. Alternative: always write the normalized name. Why: the
  user chose the spelling.
- **A rename into its own subtree is allowed** (`a` → `a/b`). The journal
  makes a resend safe. Alternative: refuse it. Why: it is a valid
  reorganization.
- **Notes outside the read scope are not reported.** Readable notes outside
  the write scope that carry the tag are listed as skipped
  (`out_of_write_scope`) and never changed. Alternative: report a count of
  hidden notes. Why: a count would reveal tags in folders the client may not
  read.
- **Inline duplicates are not removed.** Two `#b` in prose after a merge are
  one tag in every view. Deleting prose would be destructive. Frontmatter
  duplicates within one key are removed. Duplicates across `tag` and `tags`
  stay.
- **Recovery test mode refuses `rename_tag`** (`rename_tag_unavailable`), as
  it refuses moves, because a multi-note write has no single recovery ID.

### Blocked / needs follow-up (pkm-syntax, not edited here)

- `#2026/12` is not a tag inline, because the tree requires a character other
  than digits and `/`. Recommendation: accept it when it contains `/`, as
  Obsidian does, and verify that against Obsidian first.
- An NFD combining mark ends an inline tag (`#café` reads as `cafe`).
  Recommendation: accept combining marks (Unicode `M*`) inside tags. Until
  then, `rename_tag` skips such notes (`combining_mark`).
- `$$` that opens mid-line and spans lines is not math in the tree.
  Recommendation: decide with the Obsidian behaviour in mind.
- Emoji end an inline tag. Obsidian allows some emoji in tags. Needs a
  decision.

### Blocked / needs follow-up (web module size cap)

`scripts/web_checks.sh` stops at its first size step: the release module
`pkm_web.wasm` is 521,233 Brotli bytes, and the cap in
`crates/pkm-syntax/harness/wasm-size.mjs` is 520,000. Before this branch it
was 515,974 bytes, already 99.2% of the cap. The `pkm_tag_tree` export adds
about 5 KB: the tree builder, its JSON request and response, and NFC
composition in `normalize_tag`. Measured (Brotli varies by a few hundred bytes
between identical builds):

| Variant | Brotli bytes |
| --- | ---: |
| `main` before this branch | 515,974 |
| This branch without the `pkm_tag_tree` export | 515,095 |
| Tree built with hash maps | 524,872 |
| Tree built from sorted vectors (committed) | 521,233 |
| Same, with NFD instead of NFC | about 520,200 |
| Hand-written JSON or `serde_json::Value` instead of derives | no gain |

The cap was not raised here: that would weaken a check owned by the
pkm-syntax work. Every step after the size step was run separately on the same
commit, and all passed. Options, in the order recommended:

1. Raise the cap to 530,000 and record why. The core has grown towards it
   for weeks; a 1.2 KB overshoot from a feature the web needs is not a
   regression. **Recommended.**
2. Drop `prefix` from the web export (the web can filter the tree itself):
   saves only a few hundred bytes, probably not enough alone.
3. Compose to NFD instead of NFC: saves about 1 KB but still sits at the cap,
   and NFC is what users type and what Obsidian stores.
4. Load the tag tree from a second, lazily fetched module: more ABI and build
   surface for little gain.

**Decision (coding session, December 8, 2026, merging this branch):** option
1. The cap is 530,000 Brotli bytes. With this branch and the windowed reparse
merged, the module is 521,491 bytes. A per-crate mix (`opt-level = "s"` for
the module, 3 for `comrak` and `pkm-syntax`) came out larger, at 524,419
bytes. Plain `opt-level = "s"` gives 495,319 bytes. It stays open until it is
measured against the parser's per-keystroke budget (`scripts/syntax_bench.sh`
in Chromium).
