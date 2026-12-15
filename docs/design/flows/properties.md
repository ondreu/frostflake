# Properties flow: vault-wide property types

Status: design for `iris/objects-model` (decision B), December 13, 2026;
revised December 14, 2026 to match the compact template definition (decision
A). Builds on `docs/design/flows/objects.md`: a template's plain frontmatter
is the definition, and an object property's type and the vault-wide registry
entry agree; no type word is written into the template or `.frostflake/`.

## Problem

A YAML property's type is neglected today: the properties card infers an
editor from the stored value's shape, and there is no way to pick a property
type. A date stored as text, a number stored as text, or a checkbox stored as
text all edit as plain text.

## Target

Every property row in the property editor (web, desktop and phone) carries a
type picker: Text, List, Number, Checkbox, Date, Date & time, Tags and Aliases
— Obsidian's own words. The chosen type is stored vault-wide in Obsidian's
`.obsidian/types.json` format, which Obsidian reads natively, so the choice
is portable. A template's plain frontmatter carries only keys and values
(preset = value, variable = empty); the tiny `frostflake:` block carries
only plural, icon and link targets. No property kind is stored in a template
or under `.frostflake/`. The editor renders and validates values by that
type: a date picker for Date, a checkbox for Checkbox, a number field for
Number, list chips for List, tag chips for Tags. Changing a type never
rewrites existing values silently: the picker shows which notes hold values
that do not fit the new type, and those values stay untouched until the
person edits them. Object properties use the same registry, so an object
property's declared kind and the vault-wide type agree; when they conflict,
Settings says so by name. MCP gets `list_property_types` and
`set_property_type` tools following its write modes and dry-run rules.

## Storage

Obsidian writes `.obsidian/types.json` as a JSON object mapping property
names to one of `text`, `list`, `number`, `checkbox`, `date`, `datetime`,
`tags`, `aliases`. Frostflake reads that file exactly, and writes it back
with the same shape: **only the edited key's value changes** (or the one
entry is removed). Unknown keys, whitespace, key order and nested values are
copied byte for byte — the file is never reserialized wholesale. A missing
file is created on the first explicit pick or first recorded inference; a
malformed file is reported, never silently replaced. External vaults stay
read-only for this file until editing is confirmed, like every other vault
write.

## Inference and first use

When a key has no registry entry, its type is inferred from that key's values
in other notes (templates are skipped): list, number, checkbox, date,
datetime, else text. `Vault::infer_property_type` only reads;
`Vault::record_inferred_property_type` records the type when the entry is
absent and never rewrites an existing one. The two write paths are the first
define of an object type (`Vault::create_type` records an entry for each of
its properties, falling back to the definition's declared kind when no note
has the key) and editing that property. A preset's own value also implies
its kind at first define. After that the registry is authoritative and
vault-wide: a compact template reads its property kinds from it, so no kind
has to be repeated in any template.

## Behaviour

Picking a type for a property writes one registry entry through the shared
core (revision-checked) and re-renders the row with the matching editor; it
rewrites no note. Values that do not fit the picked type show a plain hint
in the row ("This value is not a number yet") and are left as stored; the
core refuses a wrong-kind edit with its usual sentence. `Vault::property_type_mismatches`
names those notes and changes no bytes. Removing a type (deleting the
registry entry) returns the row to value-inferred editing. A note's declared
object type still wins for its own properties; when the registry disagrees
with the object's declared kind, the conflict is named in Settings → Objects
and in the row, and the object's kind governs the editor until the person
fixes one side.
