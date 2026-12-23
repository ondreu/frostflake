# Import

An import copies notes from somewhere else into one new notebook. The source
is only read. The person chooses between two ways:

- **Keep it as it is.** The same folders, names and bytes. Only a Notion export
  changes: the ID in each file name goes, and links follow.
- **Turn it into objects** (recommended). Notes that are one kind of thing get
  a type, its folder and its properties, as in any object notebook
  (`docs/objects.md`). Everything uncertain stays a plain note.

The rules live in `crates/pkm-import` and nowhere else. Desktop and MCP call
them natively, the web app through the lazy `pkm_import.wasm`, so all three
suggest the same types and make the same plan.

## Steps

1. `suggest(source)` reads the source and returns the kinds of thing in it.
2. The person answers with **choices**: which suggestion becomes which type.
3. `plan_objects(source, destination, choices)` (or `plan_import` to keep the
   notes as they are) returns the exact plan: every file, its place, every
   change in it, and what is left out. Nothing is written. Links that cannot
   follow what they point at are named in the plan and in the report.
4. `run_import(plan)` plans once more and refuses when anything differs from
   the plan the person saw, then writes into a destination that must not exist
   yet. Undo is deleting the new notebook.

A destination with `.` or `..` parts is refused, and so is any destination
whose real path, or an existing parent's real path (symlinks included), is
inside the source. If an import stops partway, its folder holds some planned
files and no report; the preview marks it to be finished, and running the
plan writes only the missing files. Each file is written under a passing name
(`.frostflake-import.part`) and renamed when whole, so none is left
half-written. Anything else in that folder is left as
it is and the import refuses; nothing is deleted.

## How a type is found

Signs add up per note, and a note needs enough of them for one type with a
clear lead over the next:

| Sign | Example | Strength |
| --- | --- | --- |
| The note says it | `type: book`, `category: Books` | settles it |
| Folder | `Books/Dune.md` | strong |
| Tag in the properties | `tags: [book]` | strong |
| Links from other notes | `author: "[[Ada]]"` makes Ada a person | strong from two notes |
| Name | `@Ada`, `2026-12-22`, `2026-12-22 Meeting` | medium |
| Properties | `email` with `phone` | medium |
| Tag in the text, first word of the name, a list note that links to it | `#meeting`, `Meeting with Ada`, `Books.md` | weak |

A folder, tag or `type:` the app does not know becomes a type of its own when
several notes share it and their properties set them apart (the same shared
rules as `object_candidates`). A folder that only sorts a known kind, such as
`Books/Fiction` with the same properties as `Books/Essays`, stays that kind and
is offered as a split. Folders by topic, year or area are never types.

- **Sure** notes are included when the type is on.
- **Unsure** notes are listed and included only when the person says so.
- **Undecided** notes fit two types and stay plain unless the person chooses.
- A type with few notes or weak signs is shown, switched off.

## Choices

```json
{"types": [{"name": "Novel", "plural": "Novels", "icon": "book",
            "from": [{"suggestion": "book", "part": "folder:Books/Fiction", "include_unsure": false}],
            "properties": [{"from": "writer", "to": "author", "kind": "link"}, {"from": "mood", "to": null}]}],
 "notes": {"Inbox/Odd.md": "Novel", "Books/Index.md": null}}
```

Two entries in `from`, or two types with one name, merge. A `part` splits. A
suggestion that is not named is skipped. `to: null` leaves a property on its
note without declaring it for the type. `notes` decides single notes and wins.

## What never changes

- Text, unknown properties, comments and order of the frontmatter, line
  endings and attachments. A note whose frontmatter cannot be read safely is
  copied byte for byte as a plain note.
- Every link leads to the same note as before; links written with a path are
  rewritten to the new place. Links that led nowhere stay as written.
- A note that moved out of a folder with a meaning keeps it in
  `original_folder`.

Dataview queries and Obsidian views that name a folder, a type or a renamed
property are not rewritten; the preview and the report name them.

`Notes/Import report.md` and `Tables/Import changes.csv` in the new notebook
list every file, where it went and what changed. A copy that keeps the notes as
they are has `_Import report.md`.

## Limits

50,000 files and 32 folder levels; notes over 10 MiB are copied without
following their links; a ZIP is at most 200 MiB in the browser and 100 MiB per
file inside; hidden files, other apps' settings and shortcuts are left out.
Every file left out is named with its reason.

## MCP

| Tool | Needs | Does |
| --- | --- | --- |
| `suggest_import_types` | read | The suggestions above. |
| `preview_import` | read | The plan for given choices, with its `plan_id`. |
| `apply_import` | `--allow-write`, whole-vault scope | Asks the person through the client (MCP elicitation), then runs exactly the plan with that `plan_id`. |

`apply_import` never runs on the agent's word. A client that cannot ask its
person gets `approval_unavailable`, and the person runs the import in the app.
