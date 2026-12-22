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
notebook. New object notebooks install the marker and definitions with or
without sample notes. The type's plural names its object folder and the base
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
their paths. Removing a type keeps the objects and the overview, and is refused
with `type_in_use` while another type links to it.

In a type change with a mapping, a property that the mapping does not name
stays in the note byte for byte; only `null` drops one.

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

A value outside the options is kept and shown as it is. A type can have
further templates: notes in the templates folder with the type and
`frostflake: {template: true}`. They hold no definition; `ObjectType.templates`
lists their paths, and `create_object` takes one as `template`.

Property **kinds are not in the template**: they are vault-wide, one type per
key in `.obsidian/types.json` (see below). A preset's own value implies its
kind when the type is first defined; a variable's kind comes from the registry
or is inferred from that key's values in other notes. Link targets are the one
exception, because a plain value cannot name a target type, so they stay in
`frostflake.links`.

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
   from `.obsidian/types.json`, not from the template (a link target comes
   from `frostflake.links`).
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
   A collision is an error: `exists` for the same path,
   `equivalent_exists` for a name that differs only by case or Unicode form,
   `equivalent_folder_exists` for a folder.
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
| `exists` / `equivalent_exists` | the note path is taken |
| `equivalent_folder_exists` | a folder differs only by case or Unicode form |
| `property_kind_conflict` | another type declares the property with another kind (kinds are vault-wide) |
| `type_in_use` | another type links to the type being removed |
| `out_of_scope` | the client may not write there (read-only vault or scope) |
| `property_kind_mismatch` | a caller value does not match its property's declared kind; the error names the property, the kind and the given value |

`base_modified` is a reported status, not an error: the object succeeded and
the base was left alone. MCP, desktop, and web surface the base status with
the create result.
