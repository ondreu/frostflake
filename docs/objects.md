# Object types (core)

Status: core design, December 9, 2026; revised December 14, 2026 (compact
template definitions and vault-wide property types). Scope: the shared core
and the vault layer (`pkm-objects`, `pkm-vault-fs`). Settings UI, MCP,
desktop, web, and Android bindings follow in the next task.

An object is a note created from a template, with frontmatter, like a
Capacities object (see `ui-spec.md`, **Objects**). Its type names a folder, a
template note, a property schema, an icon, and a base view. The type list and
its bases are vault files, so Obsidian keeps working and nothing lives only in
the app.

## Object notebooks

The vault reads `.frostflake/notebook.json` with `{"version":1,"kind":"objects"}`
to identify an object notebook. Without the marker it opens as a folder
notebook. A new object notebook holds the marker, the definitions, their views
and the home cards, and no note. Snowbox, the sample notebook on the welcome screen, adds
pages that show how the app works, with made-up objects and a few files of
every kind (`crates/pkm-objects/src/guide/`). The type's plural names its object folder and the base
at `Views/<Plural>.base`. Tables, drawings and canvases go in `Tables/`,
`Drawings/` and `Canvases/`. Other files go in `Attachments/` with a
`File` note in `Files/` linking to the attachment. Quick capture creates
an `Inbox item` with `processed: false` and an empty `processed_to:`.

Previewing a schema change lists the template and every matching typed note,
with their revisions, exact frontmatter byte replacements and any values
at a removed or renamed key. The type's overview is in the list too, with its
revision, so a view edited or created after the preview refuses the change. Apply checks the entire plan and writes a
private recovery record before the first vault write. The vault-wide property
registry participates in the same transaction. Undo restores the previous
bytes by receipt ID and refuses if a participating file was edited later.
Changing an object's type uses the same transaction with the note's move,
its link edits and its type and property mapping.

A schema change is one of `add`, `remove`, `rename`, `define` (kind, options,
stars, link target and starting value), `rename_choice` (with `swap`, the two
options trade names in one step), `move` (order in the
template), `rename_type` and `remove_type`. All of them reach every template of
the type and every object of it: objects of a type always share its properties
(user, December 22). Removing a property removes it everywhere, after a warning
that names the notes and what is written there. Renaming a type follows into
its objects, templates, overview and the links of other types; the objects keep
their paths. Removing a type keeps the objects and the overview; a type without
objects takes its overview along, so a new type can have the name. It is refused
with `type_in_use` while another type links to it.

In a type change with a mapping, a property that the mapping does not name
stays in the note byte for byte; only `null` drops one.

## Dates the app keeps

A type opts in per key: `frostflake: {auto: {created: true, updated: true}}`
beside the plain empty keys. A new type has both unless the person leaves one
out. A property called `created` or `updated` without that mark is the
person's own, and the app never writes it. Values are date-times with an
offset, `2026-12-22T21:10:14+01:00`.

- **`created`** is written once, when the app makes the object.
- **`updated`** is written when a person, or an AI on their behalf, edits the
  object: its text, a property, a task, a comment, a restored version, an
  inserted template. It is part of the same save, at most once per editing
  session: one window or process and one note, ended by 30 quiet minutes. A
  move keeps the session.
- **A daily note's `date`** is its day, from the file name by the vault's own
  rule. Where it is missing it is shown but not written; the first edit of the
  note, in the app or through MCP, saves it. No other note is written to.
- **Never written by:** opening, sync, import, moving or renaming, the link
  edits these cause, renaming a tag, a schema change, or a bulk change of a
  type. A template is no object and has no dates.
- A value that is not a valid time is the person's text and stays. An offset
  is `Z` or `+HH:MM`, and a fraction of a second has at most nine digits.
- **Sync** keeps the later `updated` when two devices changed it, compared as
  moments, not as text, and never makes a conflict of it. Every device must
  merge the same way for that, so devices on an older version stop syncing
  directly with this one until they are updated. Sync through a server goes on.
- A type change that starts with empty properties keeps both dates.

Code: `pkm-objects/src/dates.rs`, `pkm-vault-fs/src/edit_sessions.rs`,
`apps/web/src/edit-sessions.ts`, `pkm-core/src/merge.rs`.

## Bulk changes

Seven changes reach many files at once, with the same preview, apply and undo
as a schema change (`pkm-retrieval/src/bulk.rs` plans, the host writes):

| `action` | What it does |
| --- | --- |
| `add_dates` | Gives types the dates above. An existing `created` stays; without one it stays empty, never a guess. `updated` stays empty until the next edit |
| `split_type` | Makes a new type with the same properties from the objects chosen by `paths`, `tag`, `property` and value, or `folder` |
| `merge_types` | Objects of `from` become objects of `into`. `mapping` says where each property goes, `add` which are added to `into`; the rest stays in the notes. The template of `from` stays as a further template |
| `merge_objects` | The text of `other` goes under the text of `keep`, lists are joined, links lead to `keep`, and `other` goes to the trash. Every property that differs is listed until `choices` says `keep` or `other` |
| `rename_property` | The property `key` is called `to` in every note, template, type and saved view, and in the property registry. The change is refused when any note, template or type already has a property called `to` |
| `change_kind` | The property holds another kind in the whole vault. A value that reads the same as the new kind is written that way; one that does not fit stays as it is written and is named in the preview |
| `default_template` | Another template of `type` is the one a new object starts from. The type's own template stays the definition |
| `fill_property` | The template of `name` and its objects get `value` as their `key`: those with none, and those that have the one the template had. An object's own value stays. Without a `value` it is taken away again |

- The preview names every file with its revision and exact edits, and whatever
  a person should know (`notices`). Nothing is written until it is applied by
  its ID. The ID covers everything the plan read (notes, templates, views,
  canvases, the property registry, pins and every path) and every text it
  writes, except the time of the change. If any of it changed since, the whole
  change is refused and previewed again.
- Objects of a split or merged type move to the folder of their new type. Links
  in notes, link properties, canvas cards and pinned notes follow. If the name
  is taken there, the object gets a number, and the preview says so.
- Applying is all or nothing, also through a crash: the journal puts the old
  bytes back or finishes. New files are written before old ones are removed.
- Undo restores every byte and refuses if one of the files was edited later.
- Refused, with the note named: a note of the type whose properties cannot be
  read safely, objects of different types, two paragraphs with one block ID, one
  link label with two addresses, a code block without an end, a property link
  that cannot be redirected, a link or canvas card that leads nowhere now and
  would start to show a moved object.
- A view written inside a note (a ```` ```base ```` block) that asks for the old
  type is named, not changed.
- MCP: `preview_bulk_change`, `apply_bulk_change` (needs `user_approved: true`)
  and `undo_bulk_change`. The server cannot check that a person really agreed;
  the tool tells the client to show the preview first.

**On two devices.** An edit made elsewhere while a type was split or merged is
never lost. Through a sync server it lands in the moved object. In
device-to-device sync a file that moved and changed at once is not recognised
as the same file, so the edited object also stays at its old place, with its
old type, beside the moved one.

## Where definitions live

The definition IS the template file in the vault's templates folder
(decisions, December 13–14, 2026; see `docs/design/flows/objects.md`). Its
**plain frontmatter is the definition**: `type:` names the type and every
other plain key is a property. A preset carries its value; a variable carries
an empty value. Only what plain frontmatter cannot say goes in a tiny
namespaced `frostflake:` block — the plural (which becomes the folder), the
icon, and a `links:` map naming the target type of link properties:

```yaml
---
type: Person
frostflake:
  plural: People
  icon: user
  links:
    lead: Project
company:
met: 2026-03-07
active: false
lead:
---
# {{title}}
```

The name is the plain `type:` key, the folder is the plural, the base is
derived beside that folder (`<plural>/<Name>.base`), and the file name is the
fixed template title `{{title}}`; none of these are repeated in the namespace.
The body below the frontmatter is the object body template. Applying the
template strips the whole `frostflake:` block: definition keys never leak
into created objects, and a caller-supplied value wins over the template's
line at that line's own position.

Two more maps say how a value is edited. `choices` lists the options of a text
property in their order; `stars` gives a number property a scale of 2 to 10:

```yaml
frostflake:
  plural: Books
  choices:
    status: [To read, Reading, Read]
  stars:
    rating: 5
```

`auto` marks the dates the app keeps (see above).

A value outside the options is kept and shown as it is. A type can have
further templates: notes in the templates folder with the type and
`frostflake: {template: true}`. They hold no definition; `ObjectType.templates`
lists their paths, and `create_object` takes one as `template`.

A link without a line in `links` may lead to any note. It says so in `kinds`,
which also holds a kind this type gives a key that the rest of the vault uses
for something else:

```yaml
frostflake:
  plural: Books
  kinds:
    context: link
    size: number
```

Other property **kinds are not in the template**: they are vault-wide, one type
per key in `.obsidian/types.json` (see below), and the app writes a kind into
`kinds` only where it differs from that file. An app from before `kinds` passes
over it and reads the vault-wide kind. A preset's own value implies its
kind when the type is first defined; a variable's kind comes from the registry
or is inferred from that key's values in other notes. Link targets are the one
exception, because a plain value cannot name a target type, so they stay in
`frostflake.links` (or `frostflake.kinds`, for any note).

There is no reader for the old, larger block (`name`, `folder`, `base`,
`file_name`, `properties[]` with `key`/`kind`/`target`/`preset`): before real
use there is no compatibility to preserve. Generated templates use the tiny
block, and updating a template regenerates only its namespace while preserving
hand-edited lines outside it.

The vault's types are every definition in the templates folder, validated as
one set (unique names, link targets exist, presets match kinds). The list view
is a real Obsidian `.base` file beside the folder, filter on `type:`, created
with the type; a hand-edited base is never overwritten wholesale. Edits update
the template and the base in step: added properties appear, renamed ones
follow, hand edits preserved.

A link property that takes several objects says so in the template, beside the
type it links to; the value is then a list of links:

```yaml
frostflake:
  links:
    attendees: Person
  many:
    attendees: true
```

## Vault-wide property types

A key has one type for the whole vault, stored in Obsidian's own
`.obsidian/types.json` as a JSON object of key → one of `text`, `list`,
`number`, `checkbox`, `date`, `datetime`, `tags`, `aliases`. Frostflake reads
that file natively and writes only the edited entry: every other key,
including unknown ones, keeps its exact bytes (whitespace, order and nested
values), and a malformed file is reported, never replaced. Nothing about
property types is written under `.frostflake/`.

`Vault::infer_property_type(key)` derives a type from the key's values in
other notes (templates are skipped): list, number, checkbox, date, datetime,
else text; a key no note carries has no type.
`Vault::record_inferred_property_type` records it only when the registry has
no entry. Defining a type records an entry for each of its properties on
first define (the "first define" path in `Vault::create_type`), and a new object
notebook starts with the kinds of its starting types; editing a
property records it the same way, without ever rewriting an existing entry.
A type change is vault-wide but writes no note:
`Vault::property_type_mismatches` names the notes whose values do not fit and
leaves them untouched. An object property's declared kind and the registry
entry are compared by `Vault::property_type_conflicts`; the object's kind wins
for its own notes until the person fixes one side.

## Creating an object

1. Read the definitions in the templates folder; find the type by name.
2. Read the template note without following symlinks (UTF-8, at most 1 MiB).
3. Render the template with variables. Built-ins are `title`, `type`, `date`,
   `year`, `month`, `day`, `time`, and `datetime`; the caller may pass extra
   variables. An unknown variable or an unclosed `{{` is an error.
4. Frontmatter. The template's plain frontmatter is kept byte for byte except:
   `type: <name>` is set (replacing an existing value), the `frostflake:`
   block is stripped, and every declared property the template does not set
   is added with its caller-supplied value, its default, or the empty value
   of its kind (`""`, `0`, `false`, `[]`). The kind used to check a value comes
   from `frostflake.kinds`, then from `.obsidian/types.json` (a link target
   comes from `frostflake.links`).
   Every caller value for a declared property is checked against its kind
   before the first write: a number (decimal allowed), an ISO date or
   date-time with an offset, `true`/`false`, or a comma-separated or array
   list is normalized as above; anything else is refused with
   `property_kind_mismatch` instead of being written as text. Text and link
   kinds accept text. `set_frontmatter` uses the same check for notes whose
   `type` declares the property.
   The rendered frontmatter must parse as YAML; a template that breaks it is
   an error. If the body does not open with its own `# ` heading, `# <title>`
   is added above it.
5. For a template definition the path is `<plural>/{{title}}.md`: `parse`
   derives the folder from the type's plural and the file name from the default
   `{{title}}` template. Both are rendered and made safe for every platform.
   A collision is an error: `exists` for the same path, `case_collision` for
   a name in the same folder that differs only by case or Unicode form,
   `equivalent_folder_exists` for a folder. The same name in another folder
   is allowed (user, December 28, 2026): links by name that would now lead
   to the new note get the folder of the note they led to, in the same batch.
6. The note is created through `apply_batch` as a `create` item, so it gets
   the batch journal, idempotency, per-item audit, folder creation, and
   collision rules every other write uses. `Vault::create_object` is a
   single-item wrapper, like the typed `create_note` path.

## The type's base file

`plan_type_base` renders the type's base:

```yaml
filters: 'type == "Person" && file.ext == "md"'
views:
  - type: table
    name: All people
    order: [file.name, company, met, active]
    sort:
      - property: file.name
        direction: ASC
```

A type with options also gets a board grouped by the first of them. The base
is written after the note, by the same audited staged write, because a
`.base` is not a note and must not go through a note create:

- **Missing:** created at `base`.
- **Identical:** left as it is (`unchanged`).
- **Different:** never overwritten. The result reports `modified` and the
  path; the object is still created. A hand-edited base (extra views, filters,
  display names) is the user's file. Settings can offer a deliberate
  "replace with generated" action later; the core never merges.
- **Failed:** reported as `failed` with the message; the object stays created.

A resend with the same batch ID returns the first object and changes no
bytes; the base step is idempotent by content.

A new type starts with the views its properties are good for: a gallery when it
has a picture (first, when the picture is what one knows it by: `cover`,
`poster`, `picture`), the list of all, a board by its first choice, and a
calendar by its first date. Later changes to the properties never change the
kind, the order or the choice of views that are there
(`replan_type_base` in `pkm-objects`).

## Covers and pictures

The note keeps one line of text, which other apps read too:

| Chosen | In the note |
| --- | --- |
| A picture of the vault, or an upload | `cover: "[[name.jpg]]"`, with the folder when the name alone is not enough |
| A web address | `cover: "https://…"` |
| A colour | `cover: "#a596dc"` |
| A ready-made cover | `cover: "frostflake:dawn"`; the names are in `packages/ui/src/object-media.ts` |

A bare path and `![[…]]` are read as well. Any other text stays an ordinary
property. Nothing is written until something is chosen.

## Properties of canvases, drawings and tables

In an object notebook they have the same properties panel and the same settings
as every type (`file-kind-type.ts` gives each kind the shape of a type): fields,
options and the colour of each option. Plain folders of notes keep the short
list.

These files have no place for frontmatter, so their properties stand in a
hidden Markdown note in the same folder: `Plans/Map.canvas` has
`Plans/.Map.canvas.properties.md`. It is made when the first property is filled
in, for `.canvas`, `.csv` and `.excalidraw` files. A drawing kept as
`.excalidraw.md` is a note and has its properties in its own frontmatter.

- A base shows the file itself with these values; the note is in no list,
  search, graph or tag count.
- **Both go together.** Rename, move, delete, restore and their Undo take the
  note along, and it syncs exactly when its file does. The note is copied to the
  new place first, then the file is moved, then the old copy is removed. After a
  crash between the two the file has its properties wherever it is, and a retry
  finishes; a copy that is left over is never read as another file's.
- A note without a file, in the way of a new one, is moved to the Trash under a
  name that can be seen, never written over.
- Code: `crates/pkm-core/src/companion.rs` (the name),
  `crates/pkm-vault-fs/src/companions.rs`, `apps/web/src/companions.ts`.

## Templates of canvases, drawings, tables and artifacts

A template of one of these is an ordinary file in `Templates/`: `Canvas.canvas`,
`Drawing.excalidraw.md`, `Table.csv`, `Artifact.artifact.html`. It is opened and
edited like any other file of its kind, and has its properties the same way (the
section above). It is made when somebody first opens it from the settings of the
kind; until then a new file is empty as before.

- A new file is a copy of the default template with its properties. `{{date}}`
  and the other variables are filled in, except in an artifact, whose page may
  use double braces itself, and where the value would break the file.
- More templates are further files there. The New menu lists them after their
  kind. Another default is kept in `objects.json` (`looks.canvases.template`).
- Files use the template of the type `File`: its presets and its text go into
  the object of every new attachment. A template that would hide the file from
  its object is not used; the file is never refused for it.
- Code: `packages/ui/src/file-templates.ts`, `file_object` in
  `crates/pkm-objects/src/notebook.rs`.

## The object list

`.frostflake/objects.json` holds the order of the list on the left and the
looks of the kinds of files, which have no template to hold them:

```json
{"version":1,"order":["type:Book","tables","type:Note"],"looks":{"canvases":{"icon":"star","color":"rose"}}}
```

A row the order does not name comes where it would without one; a name that is
gone is skipped. Keys the app does not know are kept. The app never writes over
a file it could not read.

## Notes from elsewhere

An import can turn a folder of notes into objects: it suggests types and their
properties, and the person decides (`docs/import.md`).

## Errors

Validation happens before the first write; a failed create writes nothing.
The codes are stable for MCP, desktop, and web:

| Code | When |
| --- | --- |
| `invalid_json` | a definition or registry file is not valid, or fails the schema |
| `unsupported_version` | `version` is not 1 |
| `invalid_type` | a type, property, path, default, or view is invalid |
| `unknown_type` | no declared type has this name |
| `missing_template` | the template note is missing, not a `.md`, or not readable |
| `invalid_template` | the rendered frontmatter is not YAML, or a variable is unknown |
| `invalid_title` | the title has no character a file name can use |
| `unsafe_path` | the folder or name would leave the vault or hide the note |
| `exists` / `case_collision` | the note path is taken in this folder |
| `equivalent_folder_exists` | a folder differs only by case or Unicode form |
| `property_kind_conflict` | a change of a kind in all notes meets a type that needs another one |
| `type_in_use` | another type links to the type being removed |
| `out_of_scope` | the client may not write there (read-only vault or scope) |
| `property_kind_mismatch` | a caller value does not match its property's declared kind; the error names the property, the kind and the given value |

`base_modified` is a reported status, not an error: the object succeeded and
the base was left alone. MCP, desktop, and web surface the base status with
the create result.
