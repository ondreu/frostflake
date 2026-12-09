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
allow letters, digits, `_`, `-`, `/`, and Unicode combining marks after a tag
character (the pkm-syntax rule). A tag needs a letter or `_`, or a `/`; a bare
number and a hyphen-only numeric date are not tags. Frontmatter allows any
text. Every proper prefix of segments is an ancestor:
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
| NFC `#café` and NFD `#café` | Both read as `café`. The tree keeps the combining mark, normalization composes it, and a rename rewrites only the tag bytes; NFD text outside the tag stays byte for byte. |
| `#2026/12` | A tag inline because of the `/`; `#123`, `#2026`, and `#2026-12-07` are not tags. `#12/a` and `#a/2026` are tags. In frontmatter, `2026/12` is a tag. |
| `#a.b`, `#a:b`, `#a,b` | `a`, followed by text (tree rule). |
| `[#tag](url)` | The link text holds a tag and the target does not. A rename changes the text only. |
| `[[Note#tag]]`, `[x](n.md#tag)`, `http://x/#tag` | Not tags. |
| `` `#x` ``, fences, `<!-- #x -->`, `%%#x%%`, `$#x$`, `$$` block, `<div>` HTML block | Not tags. |
| `$$` that opens mid-line and spans lines | The tree reads the later lines as prose, so `#x` there is a tag (see *Blocked*). |
| `<span>#x</span>` | A tag. Inline HTML does not hide it. |
| `#🙂`, `#a🙂b` | Inline tags with the exact emoji sequence; an emoji can be the whole tag. `tags: [🙂]` in frontmatter is also a tag. |
| `#👩‍👩‍👧`, `#☀️`, `#👍🏽`, `#1️⃣` | One inline tag each: ZWJ sequences, variation selectors, skin-tone modifiers, and complete keycaps stay in the tag. |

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
  named `normalize(to)`). This still refuses `2026` alone and spaces, but now
  accepts an emoji or emoji-only target, so a rename can create a tag the
  parser reads. Alternative: allow any frontmatter-only name. Easy to relax.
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

### Obsidian tag findings (December 9, 2026)

- **Numeric nested tags.** Obsidian's Help lists letters, numbers, `_`, `-`,
  `/`, and Unicode characters, then says a tag must contain at least one
  non-numerical character; `#1984` is invalid and `#y1984` is valid
  ([Tags](https://help.obsidian.md/tags)). A forum report says purely numeric
  tags are not supported, then demonstrates that nested numeric dates work:
  "I am using numerical tags for dates and it works great e.g.
  #2022/02/28" ([Numbers not handled in
  tags](https://forum.obsidian.md/t/numbers-not-handled-in-tags-only-when-tag-starts-with-numbers/583)).
  The same thread's earlier answers explain the workaround `#Date/2021/3/16`,
  and another says numbers are allowed "as long as the tag is not purely
  numeric" ([tag with a
  space](https://forum.obsidian.md/t/how-do-i-create-a-tag-that-has-a-space/21801)).
  This is why the implementation accepts `#2026/12` (the slash is the
  non-numeric character) and `#12/a` / `#a/2026` (they contain a letter), but
  not `#2026` or a hyphen-only `#2026-12-07`. There is no separate forum
  example for the two mixed forms; they follow the documented
  "at least one non-numerical character" rule.
- **Combining marks.** Unicode tags are documented generally, and Obsidian
  already stores NFC names and links. This change keeps an NFD combining mark
  in the tag stride and normalizes it with the existing NFC rule, so NFD and
  NFC are one tag. The byte-preservation test covers NFD text outside the
  tag.
- **Emoji.** Obsidian's current Help explicitly includes "commonly accepted
  Unicode characters, including emojis and other symbols" in the tag format
  and requires only one non-numerical character, so an emoji-only tag is
  valid ([Tags](https://help.obsidian.md/tags)). Forum reports show emoji tags
  appearing in the tag pane, with some click/search problems attributed to
  the Emoji Toolbar plugin, not the tag parser
  ([emoji tags in reading
  mode](https://forum.obsidian.md/t/tags-with-emoticons-not-work-in-reading-mode/46493),
  [metadata emoji
  tags](https://forum.obsidian.md/t/metadata-emoji-tags-dissapear-from-the-html-when-not-in-active-line/80483)).
  The user decided on December 9 to follow Obsidian for parity: emoji and
  complete emoji-only keycaps are inline tags, while their exact sequences
  (ZWJ, variation selectors, modifiers, keycaps) are preserved and NFC
  normalization leaves them intact. A rename may use an emoji target and
  changes only the tag bytes.

### Follow-ups (pkm-syntax)

- **Mid-line display math — resolved.** A `$$` that follows prose on the same
  line opens a display math block only when a later `$$` fence line closes it.
  The prose before the opener stays in its paragraph (a continuation line ends
  that paragraph), the text after the opener is the block's first content line,
  and no tag inside the block becomes an inline tag. With no closing fence the
  dollars stay prose, so an unclosed block cannot swallow later tags or links.
  Obsidian's forum shows the same-line form rendering as a math block even
  though it breaks later wikilinks
  ([bug 116081](https://forum.obsidian.md/t/inline-same-line-math-block-breaks-all-subsequent-wikilinks-in-the-note/116081)),
  and a Help thread lists the supported display-math shapes as
  `text` / `$$math$$` / `text` and `text` / `$$` / `math` / `$$` / `text`
  ([thread 90234](https://forum.obsidian.md/t/internal-links-will-not-be-analyzed-show-to-graph-view-if-it-in-the-same-line-as/90234)).
  That is documentation and forum evidence, not a fresh render test.
  Fixtures: `math.json` (mid-line opener, paragraph continuation, list item,
  unclosed stays prose, same-line pair); range tests in `pkm-syntax`; tag tests
  in `pkm-retrieval`. The continuation case is detected where comrak decides
  paragraph continuation, because `handle_table` claims every open-paragraph
  line before the block openers run.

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

After the numeric/combining tag change (December 9, 2026), the release module
measured 2,174,992 raw and 522,897 Brotli bytes in `scripts/web_checks.sh`,
under the 530,000 cap.

December 9, 2026: the cap was raised to 540,000. Web server mode's full-text
index export brought the module to 529,292 Brotli bytes, and emoji tags
(Obsidian parity) to 530,950. The next step was measuring opt-level "s"
against the parser's per-keystroke budget instead of another raise.

**Decision (December 9, 2026, branch `iris/wasm-opt-s`):** use
`opt-level = "s"` for `[profile.wasm]`, keep the native release profile
unchanged, and lower the cap to **532,500** Brotli bytes. This is the measured
"`s`" size plus 4.99% (532,555 rounded down), not another open-ended raise.

**Decision (December 9, 2026, user):** with the daily-notes core and the task
fields the module measured 542,445 Brotli bytes. The cap is raised to
**570,000** (that size plus 5%, rounded down). The per-keystroke reparse
budget remains the limit that matters; raise the cap again only with a new
measurement and a user decision.

Measured on the Bazzite desktop (AMD Ryzen 5 5500, 12 hardware threads,
Chromium 159.0.8154.6) with the same `[profile.wasm]` and the same harness for
each variant. Sizes are Brotli quality 11; all three modules have zero WASM
imports:

| `[profile.wasm]` opt-level | Raw bytes | Brotli bytes | Imports |
| --- | ---: | ---: | ---: |
| default (release, effectively 3) | 2,213,109 | 531,483 | 0 |
| `s` | 2,279,298 | 507,195 | 0 |
| `z` | 2,376,171 | 486,835 | 0 |

Timings use the documented 5,000-line synthetic note (317,780 bytes). The
windowed reparse is `crates/pkm-core/tests/reparse_bench.rs`; the parse rows
are from the standalone release probe with the same `syntax_bench.py` cases
and Chromium harness. p50/p95 in milliseconds:

| Harness / case | default p50 / p95 | `s` p50 / p95 | `z` p50 / p95 |
| --- | ---: | ---: | ---: |
| Windowed reparse, native | 2.372 / 2.498 | 3.175 / 3.391 | 5.609 / 5.815 |
| Parse normal-1mb, native | 56.786 / 60.553 | 66.558 / 68.180 | not measured |
| Parse pathological-1mb, native | 85.691 / 114.833 | 93.055 / 124.008 | not measured |
| Parse depth-256-1mb, native | 116.249 / 118.845 | 124.589 / 126.418 | not measured |
| Parse normal-1mb, WASM | 35.600 / 36.600 | 44.500 / 46.200 | not measured |
| Parse pathological-1mb, WASM | 63.800 / 64.600 | 80.600 / 81.400 | not measured |
| Parse depth-256-1mb, WASM | 43.600 / 44.800 | 60.700 / 61.300 | not measured |

The budget is p95 ≤ 4 ms for native windowed reparse and ≤ 150 ms for normal
1 MB WASM parse. `s` leaves 0.609 ms (15.2%) of reparse headroom and remains
well inside the parse gates; `z` is smaller but its 5.815 ms reparse p95 breaks
the 4 ms budget, so it is not selected. A second `s` run measured p95
3.369 ms, confirming the margin is stable. The selected cap is 532,500.
