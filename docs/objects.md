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

The definition IS the template file in the vault's templates folder
(decision, December 13, 2026; see `docs/design/flows/objects.md`). Its
frontmatter carries the real object properties plus one namespaced block,
`frostflake:`, holding the definition:

```yaml
---
type: Person
frostflake:
  name: Person
  plural: People
  icon: user
  properties:
    - key: company
      kind: text
    - key: active
      kind: checkbox
      preset: true
    - key: project
      kind: link
      target: Project
company:
active: true
project:
---
# {{title}}
```

`name` is the singular; `plural` becomes the folder (derived when unset:
Person → People, Book → Books). `folder` overrides the plural; `base`
defaults beside the folder (`<folder>/<Name>.base`); `file_name` defaults
to `{{title}}`. Each property has a `key` and a `kind` (`text`, `number`,
`date`, `checkbox`, `list`, `link`); a `link` names a declared type in
`target`; a `preset` is the fixed value pre-filled on every object (a
property without one is a variable the create dialog prompts for). The
body below the frontmatter is the object body template. Applying the
template strips the `frostflake:` block: definition keys never leak into
created objects, and a caller-supplied value wins over the template's
line at that line's own position.

`.frostflake/types.json` as the object store is gone (no migration code,
per the no-compatibility rule). The vault's types are every definition in
the templates folder, validated as one set (unique names, link targets
exist, presets match kinds). The list view is a real Obsidian `.base`
file beside the folder, filter on `type:`, created with the type; a
hand-edited base is never overwritten wholesale. Edits update the
template and the base in step: added properties appear, renamed ones
follow, hand edits preserved.

## Creating an object

1. Read the definitions in the templates folder; find the type by name.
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
| `out_of_scope` | the client may not write there (read-only vault or scope) |
| `property_kind_mismatch` | a caller value does not match its property's declared kind; the error names the property, the kind and the given value |

`base_modified` is a reported status, not an error: the object succeeded and
the base was left alone. MCP, desktop, and web surface the base status with
the create result.
