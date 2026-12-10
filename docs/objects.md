# Object types (core)

Status: core design, December 9, 2026. Scope: the shared core and the vault
layer (`pkm-objects`, `pkm-vault-fs`). Settings UI, MCP, desktop, web, and
Android bindings follow in the next task.

An object is a note created from a template, with frontmatter, like a
Capacities object (see `ui-spec.md`, **Objects**). Its type names a folder, a
template note, a property schema, an icon, and a base view. The type list and
its bases are vault files, so Obsidian keeps working and nothing lives only in
the app.

## Where definitions live

One vault settings file: **`.frostflake/types.json`**.

```json
{
  "version": 1,
  "types": [
    {
      "name": "Person",
      "icon": "user",
      "folder": "People",
      "file_name": "{{title}}",
      "template": "Templates/Person.md",
      "base": "People/Person.base",
      "properties": [
        { "key": "company", "kind": "text" },
        { "key": "met", "kind": "date" },
        { "key": "active", "kind": "checkbox", "default": true },
        { "key": "rating", "kind": "number" },
        { "key": "roles", "kind": "list" },
        { "key": "project", "kind": "link", "target": "Project" }
      ],
      "view": { "kind": "table", "name": "People", "columns": ["company", "met", "active"] }
    }
  ]
}
```

Why a settings file and not one note per type:

- **Obsidian compatibility.** Obsidian ignores dot-folders, so neither the
  file nor its folder shows up in its explorer, search, graph, or backlinks.
  A type note would be a note like any other: it would appear in searches and
  bases and collect links, and its schema would sit in frontmatter where
  nested property lists are awkward to hand-edit and easy to break.
- **Sync.** It is an ordinary file, so it syncs, backs up, and gets the same
  revision checks as everything else, like other hidden paths the shared
  exclude rule allows. No private app state; the vault's sync settings live in
  `.frostflake/sync.json` beside it (see [docs/sync.md](sync.md)).
- **Hand editing.** The whole set validates as one document, with typed errors
  that name the type and field. One file updates atomically (staged write and
  one rename); one note per type would need several writes for a rename or a
  link-target fix.

`.frostflake/` is already the vault settings location in the UI spec (pinned
notes). A vault without `.frostflake/types.json` has no object types; the app
offers plain notes. Nothing here ever creates that file in a vault Frostflake
did not create, so other people's vaults stay untouched. Settings writes it
later through `Vault::save_object_types` (validated, revision-checked, staged and synced, audited as `save_object_types`; `object_types_file` reads the raw text and revision).

**Schema rules.** `name` is unique, non-empty, without `/`, control
characters, or a leading/trailing space. `icon` is a short token such as
`user` (default `file`). `folder` and `file_name` are vault-relative and may
use variables; `file_name` defaults to `{{title}}`. `template` is a
vault-relative `.md` path and is required. `base` is a vault-relative `.base`
path and defaults to `<name>.base` at the vault root. No path may be absolute or
contain `.`, `..`, a hidden segment, or a backslash. `properties` are ordered,
each key unique, each kind one of `text`, `number`, `date`, `checkbox`,
`list`, or `link`; a `link` names a declared type in `target`; a `default`
must match its kind. `title` and `type` are reserved property keys. `view`
has a kind (`table`, `list`, or `cards`), an optional name (default: the type
name), optional columns (default: every declared property), and an optional
sort (default: `file.name` ascending).

## Creating an object

1. Read and validate `.frostflake/types.json`; find the type by name.
2. Read the template note without following symlinks (UTF-8, at most 1 MiB).
3. Render the template with variables. Built-ins are `title`, `type`, `date`,
   `year`, `month`, `day`, `time`, and `datetime`; the caller may pass extra
   variables. An unknown variable or an unclosed `{{` is an error.
4. Frontmatter. The template's own frontmatter is kept byte for byte except:
   `type: <name>` is set (replacing an existing value), and every declared
   property the template does not set is added with its caller-supplied value,
   its default, or the empty value of its kind (`""`, `0`, `false`, `[]`).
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
5. The path comes from `folder` and `file_name`, both rendered and made safe
   for every platform. A collision is an error: `exists` for the same path,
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
    name: People
    order: [file.name, company, met, active]
    sort:
      - property: file.name
        direction: ASC
```

It is written after the note, by the same audited staged write, because a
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

## Errors

Validation happens before the first write; a failed create writes nothing.
The codes are stable for MCP, desktop, and web:

| Code | When |
| --- | --- |
| `invalid_json` | `types.json` is not JSON, or fails the schema |
| `unsupported_version` | `version` is not 1 |
| `invalid_type` | a type, property, path, default, or view is invalid |
| `unknown_type` | no declared type has this name |
| `missing_template` | the template note is missing, not a `.md`, or not readable |
| `invalid_template` | the rendered frontmatter is not YAML, or a variable is unknown |
| `invalid_title` | the title has no character a file name can use |
| `unsafe_path` | the folder or name would leave the vault or hide the note |
| `exists` / `equivalent_exists` | the note path is taken |
| `equivalent_folder_exists` | a folder differs only by case or Unicode form |
| `out_of_scope` | the client may not write there (read-only vault or scope) |
| `property_kind_mismatch` | a caller value does not match its property's declared kind; the error names the property, the kind and the given value |

`base_modified` is a reported status, not an error: the object succeeded and
the base was left alone. MCP, desktop, and web surface the base status with
the create result.
