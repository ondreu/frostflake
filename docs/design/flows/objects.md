# Objects flow: current journey, friction, target

Status: design for `iris/refine-objects`, December 13, 2026; revised
December 14, 2026 for the compact definition block and vault-wide property
types. Principles from `docs/design/WORKFLOW.md`: design first, behaviour/copy/component structure may
change, no restyling of the shared shell (no token/colour/spacing/radius changes
in shared CSS). Core rules stay in `docs/objects.md`: definitions live in
template files, property types are vault-wide in `.obsidian/types.json`,
creation goes through the revision-checked batch path,
frontmatter is edited as byte patches, a hand-edited `.base` is never
overwritten, and nothing in an external vault is written before the user
confirms editing. Sections describing the "current journey" below record the
pre-December-14 state; the target model is authoritative where they differ.

Seam with templates (`iris/refine-templates`): that branch was still at
`origin/main` when this was written, so there is no template code to reuse yet
beyond what main already has. The existing seam is `pkm-template` (shared
`{{var}}` rendering in `pkm-objects`, daily notes and `pkm-profile`) plus the
host `templateFromFields(typeName, properties)` used by Settings to generate
`Templates/<Type>.md`. This work reuses both and adds no second template
expander and no template editor of its own. If the templates branch adds a
template picker/editor later, the type form's template field is the place it
plugs in; the adoption flow below only creates the template file through the
same `templateFromFields` + `createNote` host path Settings already uses.

## Target model (December 13)

Supersedes "Target journey" below where they differ. A type is a name plus
fields, and everything else is created and kept in step automatically. The
person defines a type by name, icon, plural and fields only; the app owns
the rest. This is implemented in the shared core (`pkm-objects`,
`pkm-template`, `pkm-vault-fs`) so desktop, web, phone and MCP behave
identically. No restyling: flows, wording, fields and behaviour only.

**The journey (user's words, December 13).** Settings → Objects → New
object: the user enters the name (singular, "Book"), the plural ("Books",
which becomes the folder name), and the properties with their types. Each
property is either a variable (filled in per object) or a preset with a
fixed/default value (pre-filled every time, so nothing is typed by hand
twice). The user also writes the body template: ready headings and other
content. Saving creates the plural folder where the objects live, a `.base`
file inside that folder showing them, and a template generated from the
definition. The `.base` is pinned in the Objects explorer, so the user never
has to look for it in the folder tree. Creating an object of that type (from
the Objects explorer, the new-note flow, the command palette and MCP)
always applies that template and saves the note into the plural folder — no
asking where it goes, no picking the template. Editing the definition in
Settings regenerates the template and updates the `.base` (columns for the
properties); renaming updates the folder, `type:` and the `.base` filter,
with a preview before it writes, through batch writes.

**Where the definition lives (December 14).** The template file in the
templates folder IS the definition, and its plain frontmatter is the source of
truth: `type:` names the type and every other plain key is a property. A
preset carries its value; a variable carries an empty value. Only what plain
frontmatter cannot say sits in a tiny `frostflake:` block — the plural (which
is the folder), the icon, and a `links:` map naming the target type of link
properties:

```yaml
---
type: Person
frostflake:
  plural: People
  icon: user
  links:
    lead: Project
company:
active: false
lead:
---
# {{title}}
```

The name comes from the plain `type:` key, the folder is the plural, the
`.base` is derived beside that folder, and the file name is the fixed template
title — none of those are repeated in the namespace. **Property kinds are
not in the template**: they are vault-wide, one type per key in Obsidian's
`.obsidian/types.json` (`text`, `list`, `number`, `checkbox`, `date`,
`datetime`, `tags`, `aliases`); see `docs/design/flows/properties.md`. A
preset's own value implies a kind when the type is first defined, and a
variable's kind is inferred from that key's values in other notes when no
registry entry exists; both are recorded on first define or on a property
edit. Applying the template strips the `frostflake:` block and writes only
the object's real properties into the new note; definition keys never leak.
Only the tiny block is read: `plural`, `icon` and a `links:` map of link
targets. There is no backward-compatible reader for the old, larger block
(`name`, `folder`, `base`, `file_name`, `properties[]`); before real use there
is nothing to stay compatible with. Generated templates use the same compact
form, and updating a template regenerates only its namespace.
`.frostflake/types.json` as the object store goes away with no migration
code; Settings → Objects reads and writes the template files. The generated
template and `.base` remain plain vault files derived from that one
definition, and no view config lives in app state, settings or a sidecar:
every view of objects (list, table, cards, the type's overview) is a real
Obsidian Bases `.base` file in the vault, next to its
folder, filter on `type:`. The app reads and renders that file; edits made
in the app (columns, sort, filters) write back to the `.base` file through
the shared core planners, byte-preserving outside the edited keys.

**Derivations.** The folder is the plural, shown in the form as an editable
default and never a required question; in an existing or external vault the
detected folder for that type wins. The template lives in the vault's
detected templates folder (Obsidian core Templates, then Templater) or
`Templates/<Type>.md` otherwise; there is no template path field in the type
form — "Customize template" opens that generated file. The list view is
created with the type, not with the first object, so browsing a type never
dead-ends. A `.base` file edited by hand or in Obsidian keeps working: a
hand-edited base is never overwritten wholesale. The seeded vault's types
follow the same rule (their bases sit next to their folders).

**Template kept in step.** The generated template's frontmatter has a plain
`type:`, the tiny `frostflake:` block (plural, icon, link targets), plus one
plain line per property: a preset carries its fixed value, a variable its
kind's empty value. The body is the user's body template. Property kinds are
never written into the namespace or the template; they live in
`.obsidian/types.json`. When the definition changes: added properties
appear, renamed properties follow (the key changes, the line's value bytes
stay), removed properties leave existing object notes untouched. If the
template still is exactly what was generated, regeneration is exact (a
removed property's line goes). Once the user edits the template by hand,
regeneration only adds the new properties' lines and renames followed keys;
every other byte of their text — body, comments, extra keys, hand-written
values — is preserved. The same in-step rule keeps the `.base` columns in
step with the properties: added properties gain a column, removed ones lose
theirs (a column the user edited by hand is left alone), and a hand-edited
base keeps its other bytes. Existing object notes are never rewritten by a
definition change.

**Rename and remove.** Renaming a type shows a preview with the exact count
of notes carrying `type: <old>`. Applying updates those notes' `type:` field
as one revision-checked batch (byte patch; every other byte preserved; a
note changed on disk meanwhile is skipped and reported, never forced), link
targets in other templates' `frostflake.links` follow in the same revision-checked
write, the template follows to its new conventional path when it had the
derived one (the old
file is left in place; the new one is the regenerated template), and the
`.base` filter is updated to the new name — a generated base is regenerated,
a hand-edited base gets only its filter patched, every other byte preserved;
when the base path itself was derived it moves with the type. Removing a
type says how many notes carry it and leaves those notes, the template and
the base untouched.

**Fields.** Field kinds use Obsidian's labels and storage words: Text
(`text`), List (`list`), Number (`number`), Yes/No (`checkbox`), Date
(`date`), Date & time (`datetime`), Tags (`tags`), Aliases (`aliases`), plus
Frostflake's Link to… which carries a target type in `frostflake.links`.
Types are stored vault-wide in `.obsidian/types.json`, not in the template.

**Adoption.** Detected object candidates in an existing vault can be turned
into a type in one step: a preview (name, folder, inferred fields, template
and list it will create), confirmed by the user, fields inferred from the
notes' frontmatter. Existing notes are not rewritten.

**MCP.** The same type operations (create, update, rename with note update,
remove) are available under MCP's write modes, with dry-run previews that
write nothing.

Questions for the user are at the end of this document, each with a
recommendation.

## Current journey (beginner, desktop and phone)

Discovery. A brand-new vault is seeded with seven types (Note, Person, Project,
Meeting, Book, Idea, Task), their templates and bases, so objects are visible
immediately. In an existing or external vault with no `.frostflake/types.json`
there is no such signal: the New button reads "New note", the explorer still
shows an Objects segment (because the host supports types), and only Settings
explains the model. Detected conventions list likely object candidates with a
note count, but nothing offers to turn a candidate into a type; confirming
"editing" only records the candidate names in `.frostflake/conventions.json`,
which no object workflow reads.

Define a type. Settings → Objects shows an intro, the type list, and one form:
name, icon (free text with a datalist), folder, file-name pattern, template
note path (free text), an optional "Generate a template from these fields"
button, and property rows (key, kind select, target type for links, default).
Validation is layer-correct: the UI prechecks a missing name/template/key, the
core (`TypeSet::parse`) is authoritative and its sentence is shown, and a
refused save writes nothing (revision-checked `saveObjectTypes`). A beginner
must already know that a template note path is required and what belongs in it;
the generate-template button helps only after properties exist and is easy to
miss. Kind labels are the raw storage words (`text`, `number`, `date`,
`checkbox`, `list`, `link`).

Rename / remove a type. Editing the name in the form and saving rewrites
`types.json` silently: existing notes keep `type: <old name>` and are orphaned
from the type, its base view and kind checks (the core drops checks for an
unknown type by design). Link-target types follow a rename only if the user
also edits every linking type by hand; if they do not, the save is refused with
the core's `invalid_type` sentence, which does not say which property points at
the old name. Removing a type warns only about other types whose links still
point at it; notes of the removed type stay on disk untouched (correct), but
the dialog does not say how many notes carry that `type:` value, so the user
cannot judge the consequence. Removing a property from the form likewise drops
it from view columns/sort silently and leaves the key in existing notes; the
core intentionally does not check undeclared keys.

Create an object. "New object" splits into a type menu (sidebar) or a floating
button (phone); the dialog asks type, title, then one input per declared
property (checkbox, date, number, text, list as comma text, link as text with
datalist suggestions from the target folder). Empty non-checkbox inputs are
omitted so template/default/empty values apply; the core checks kinds before
any write and the dialog shows the plain sentence ("Age must be a number.").
This part is genuinely smooth. Gaps: a vault with types but a broken template
fails only at create time with the core sentence; a type whose template note
was deleted is invisible until then.

Browse all objects of a type. The explorer's Objects segment lists types; the
button opens the type's `.base`. If the base file does not exist yet (type
defined by hand, first object never created, or base deleted), the list shows
"has no base yet. It is created with the first object." and stops — a dead end
with no action, even though the planned base text is computable. Once the base
exists it opens as a normal Bases table: cells are editable (double-click /
F2 / Enter, checkbox inline), each edit is one revision-checked property edit
through the shared core, and dates render relative when enabled.

Edit properties. In a note, the properties card shows frontmatter fields by
their stored JSON shape, not by the type's declared kinds: a number-valued
field gets a number input, an ISO-looking string gets a date input, a boolean
a checkbox, an array chips. Edits commit on blur/Enter, revert on Escape, and
the core refuses a value of the wrong declared kind with a plain sentence —
but only when the note carries a `type:` the vault declares. A note without
`type:` (a plain note, or an object whose type was renamed/removed) accepts
any text and silently stores it as a string. There is no "add the declared
properties this object is missing" affordance: a note of a declared type that
lacks a key (template changed, hand-edited) shows no row for it.

Edit a property across objects. Not possible in one action. The user edits
cell by cell in a base, or opens each note. There is no bulk "set company on
these 12 people" flow; MCP has the same shape (one `set_frontmatter` batch
item per note via `apply_batch`, which an agent can repeat, but no typed
objects-level bulk tool).

Relations. A `link` property in the New-object dialog suggests titles from the
target type's folder (top level only, capped). In the properties card and in
base cells a link is plain free text: no suggestions, no "this points at
nothing" hint, and a broken link target is not flagged anywhere. The core
accepts any text for a link, so typos are silent.

External vaults. Opening/indexing is read-only; the Settings → Objects form is
disabled until the user confirms editing, and the conventions panel offers
candidates read-only. Adoption of a candidate as a type does not exist: the
user must hand-write the type (name, folder, template path, properties) even
though detection already found the folder, the common properties with inferred
kinds, and often the template. MCP's `detect_conventions` returns the same
candidates; `list_object_types` is read-only and `create_object` needs write
mode, which matches the confirm-first rule.

MCP parity. `list_object_types` (read-only) and `create_object` (batch-journal,
idempotent replay, base status `created`/`unchanged`/`base_modified`/`failed`)
cover create. There is no MCP tool to define a type (deliberate: "Types cannot
be changed through MCP"), none to list objects of a type except `query_base`
on the type's base path (which fails until the base exists), and no typed
bulk property edit. Property kind errors already share codes and sentences
with the apps (`property_kind_mismatch` names property, kind, given value).

Phone. The floating New-object button and the same dialogs are used; the type
form is a long scrolling form with two-column property rows that wrap badly in
a narrow viewport (existing classes, no dedicated small-screen layout for the
property rows). Everything reachable on desktop is reachable on phone, just
longer.

## Ranked friction points

1. Rename/delete silently orphans existing objects (worst). Renaming a type
   in Settings rewrites `types.json` only; every existing note keeps the old
   `type:` value, disappears from the type's base (the base filter still says
   the old name unless the base is hand-edited), and loses kind checks. The
   user is told nothing. Removal has the same hole, softened only by the
   link-target warning. A beginner renaming "Person" to "Contact" breaks
   their vault's browsing with no error and no undo hint.
2. Missing base is a dead end. A hand-defined type (or a deleted base) cannot
   be browsed: Objects list says so and offers nothing. The planned base is
   known to the core (`plan_type_base`); the app just never writes it outside
   object creation. The same gap makes MCP `query_base` fail for a type with
   no objects yet.
3. Property editing ignores declared kinds when the note has no `type:` (and
   shows no declared-but-missing properties). The properties card infers
   editors from stored values; an object whose type was renamed (see 1) or a
   plain note gets free text everywhere, and a declared property absent from
   the note is invisible, so "fill in the missing fields" means knowing the
   schema from Settings.
4. No bulk property edit. Changing one property on many objects means editing
   every note (or every base cell). This is the everyday "fix the company on
   all these people" task, and the one agents repeat note by note over MCP.
5. External-vault candidates cannot become types. Detection finds folder +
   common properties + kinds already; adoption still requires hand-typing a
   type and a template path. The confirm-editing gate is correct; the step
   after it wastes the detection result.
6. Link properties are free text outside the create dialog. No suggestions in
   the properties card or base cells, no broken-target hint; a mistyped link
   silently points nowhere.
7. Type form teaches nothing. Raw kind words, a free-text template path, and
   the template generator hidden behind properties. A beginner's first type
   (the seeded vault avoids this; an existing vault does not) is the hardest
   step of the whole journey.
8. Broken/missing template fails late. A type whose template note is absent
   looks fine in Settings and in the Objects list, then fails at create time.
   The Settings list could mark it without writing anything.

## Target journey

Discover. In a vault with detected candidates and no declared type of that
name, Settings → Objects (and the conventions panel) offers "Turn the detected
Books into an object type" — preview first (name, folder, properties with
inferred kinds, template note it would use), confirmed by the user, creating
only `types.json` (+ the generated template note when none exists). Existing
notes are never rewritten. A vault with no candidates keeps today's empty
state, now with one sentence explaining what a type is for.

Define. The type form keeps every field and capability, but: kind selects show
plain labels ("Text", "Number", "Date", "Yes/no", "List", "Link to a type");
the template field gets the same folder/template suggestions other dialogs
use where the host can list paths, plus the existing generate-template action
moved next to the field with a one-line explanation; checking a link property
without a target type is caught before save with a sentence naming the
property. The seeded-vault path is unchanged.

Rename / remove safely. Before saving a rename (name changed), Settings shows
an inline consequence line: "N notes have type: Person. Renaming to Contact
updates those notes' type field and Person.base's filter; the notes' other
bytes stay. [Apply rename] [Keep the name]". Applying goes through the shared
core: one revision-checked frontmatter edit per affected note (the existing
`set_frontmatter` planner, byte patch outside `type:` preserved), link-target
types follow the rename in the same `types.json` write, and the type's base
file is rewritten only when it still equals the generated text (a hand-edited
base is reported, never overwritten — same rule as creation). If any note
changed on disk meanwhile, that note is skipped and reported, never forced.
Removing a property from the form similarly warns that existing notes keep
the key (it becomes an ordinary property). Removing a type keeps the current
link-target refusal, and now says how many notes carry the type; the notes
themselves stay untouched, as today.

Create. Unchanged mechanics; the dialog gains the same plain kind labels and
link suggestions it already has. A type whose template cannot be read is
marked in the Settings list ("Template missing: Templates/X.md") so the
failure is visible before the user tries.

Browse. The Objects list action for a missing base becomes a button:
"Create the Person list" — it writes the planned base through the same
audited, never-overwrite path object creation uses (missing → created;
present-but-different → reported and left alone), then opens it. With no
objects yet the base opens on its normal empty state. MCP gets the matching
capability via `query_base` semantics below, not a new write tool by default
(see Questions).

Properties. The properties card takes the note's declared type (the editor
already knows the vault's types) and renders declared properties by kind —
date, number, yes/no, list chips, link text with suggestions from the target
type's notes — including declared-but-missing properties (empty input;
committing writes the key, clearing an untouched missing property writes
nothing). Undeclared keys of a typed note keep today's value-inferred editors;
a `type:` the vault does not declare is labelled "Unknown type: X" so the
orphan state from friction 1 is visible instead of silent. All writes stay
single byte-patch edits through `planPropertyEdit`; the core's kind check
remains authoritative and its sentence is shown (the card already surfaces
editor status text).

Bulk edit. In a base table, selecting rows (shift-click range is out of
scope; per-row checkboxes in a new first column are avoided to protect the
existing table layout — see Questions) — simpler first step that fits the
current UI: a "Set a property on these objects" action over the currently
filtered rows? No: silent scope is worse than none. Target: row checkboxes
added only in table layout, a toolbar action "Set property…" opening a small
form (property from the base's columns, value input by kind, preview count),
applying one revision-checked property edit per note through the existing
`writeProperty` path (3-attempt replan on conflict), reporting applied /
skipped-conflict / refused-kind per note in words, bytes outside the edited
key untouched. MCP equivalent: a typed `set_object_property` batch-shaped
tool is a Question; the reversible recommendation is to document the existing
`apply_batch` `set_frontmatter` loop and add the tool only if the user wants
agents to bulk-edit without per-note tool calls.

Relations. Link inputs (create dialog, properties card, base cell editor,
bulk form) share one suggestion source: titles of notes under the target
type's folder when it has no variables (the create dialog's existing rule),
else notes whose `type:` equals the target. A link value matching no note is
not blocked (the core accepts text; notes may be created later) but the
properties card shows "No such Person note yet" as a hint, never an error.

External vaults. Candidates adopt through the same preview-and-confirm as
conventions: read-only until editing is confirmed, then one write of
`types.json` (revision-checked; an existing hand-written `types.json` is
merged by appending the new type only, never rewritten wholesale) and, when
the candidate has no template, the generated template note. Notes are not
modified; the new type's base is created lazily by the browse action above,
not at adoption time.

Phone. Same shared components; the type form's property rows stack (key+kind
on one line, target/default below) via existing responsive classes only. No
new tokens, no shell changes. New-object and properties flows are unchanged
in structure, so phone parity follows from the shared UI.

## Parity table (target)

| Capability | Desktop | Web | Phone | MCP |
| --- | --- | --- | --- | --- |
| Discover types exist | seeded vault; Settings intro; explorer Objects segment | same shared UI | same shared UI + FAB | `list_object_types` |
| Define / edit / remove type | Settings → Objects, core-validated | same, WASM planner | same, stacked rows | read-only by design (`list_object_types`); definition via files/apps |
| Rename type safely | consequence line + core rename (notes' `type:` byte patch, link targets follow, generated base follows) | same shared UI; browser host applies per-note edits | same | no rename tool today; notes keep old `type:` — see Questions |
| Create object | New object menu + dialog, kind checks, base-if-missing | same via WASM plan + store writes | same via FAB | `create_object` (batch journal, base status) |
| Browse a type | Objects list → base; "Create the X list" when base missing | same | same | `query_base` on the base path (needs the base to exist; see Questions) |
| Edit one property | properties card by declared kind + base cell | same | same | `set_frontmatter` via `apply_batch`; kind-checked when note has declared `type:` |
| Edit property on many | base bulk action (per-note revision-checked edits, reported) | same shared UI over browser host | same | repeated `apply_batch` items (documented loop) |
| Link suggestions | create dialog; card/base/bulk after this change | same | same | n/a (agent passes text; core checks kind only) |
| Broken link hint | card hint only, never blocks | same | same | n/a |
| External candidate → type | conventions preview + adopt (confirm editing first) | same shared UI | same | `detect_conventions` returns candidates; adoption is an app action |
| Base never overwritten | core rule everywhere | browser host mirrors it | same | reported `base_modified` |

## Questions for the user (recommendations implemented, reversible)

1. Bulk edit scope: row checkboxes in Bases tables, or a "filtered rows"
   action? Recommendation implemented: checkboxes only in table layout, plus
   an explicit count preview — filtered-rows bulk edits are too easy to fire
   at the wrong notes. Reversible: remove the column.
2. MCP rename/bulk tools: add `rename_object_type` / `set_object_property`
   MCP tools now, or keep agents on `apply_batch`? Recommendation implemented:
   no new MCP write tools in this pass (the batch path already does both
   safely per note, and type definition through MCP was a deliberate "no");
   the rename consequence and per-note `type:` rewrite stay an app action
   built on the same core planners, so an MCP tool can wrap them later
   without new core rules.
3. Missing-base creation from MCP: should `query_base` on a declared type's
   missing base create it, or should agents use the app? Recommendation
   implemented: app-only action (a query must not write); agents keep
   `list_object_types` (which reports each type's base path) and can create
   the first object to materialise the base.
4. Renaming rewrites notes' `type:` field. Is that acceptable, or should a
   rename only ever change `types.json` (today's behaviour)? Recommendation
   implemented: rewrite, but only after the consequence line with the exact
   note count, one byte-patch per note, skips reported — silently orphaning
   is the current bug, and the alternative (a type-name alias) adds a second
   source of truth.
5. Adopting a detected candidate creates a generated template note when the
   candidate has none. Acceptable, or should adoption require picking a
   template first? Recommendation implemented: generate from the detected
   properties (same `templateFromFields` path as Settings), because requiring
   a hand-written template is exactly the friction being removed; the file is
   a normal vault note the user can edit or delete.

## Implementation notes

- No new code in `pkm_web.wasm` (567,344 of 570,000 Brotli bytes): all new
  logic is UI model code (`objects-model.ts`, `properties.tsx`, `bases.tsx`,
  `objects-view.tsx`, `new-object.tsx`, `explorer.tsx`), host plumbing that
  reuses existing core planners (`planPropertyEdit`, `queryBase`,
  `templateFromFields`, `createNote`, `saveObjectTypes`), and — only if the
  rename needs it — a pure planner in `pkm-objects` re-exported through the
  already-linked crate. `pkm-objects` is already in `pkm-web`, so a new pure
  function there must be checked against the cap; the planner below is
  deliberately tiny (string replacement over the planned base text), and if
  it threatens the cap it moves to UI-side text handling using `t()`-free
  constants. Default: implement rename-following inside the existing
  `typeFromForm`/`serializeTypes` flow plus a UI-side base-text plan, no new
  WASM export.
- The per-note `type:` rewrite uses the host's existing `readNote` +
  `planPropertyEdit` + `editNote` chain (the same one the properties card and
  `writeProperty` use), so byte preservation and conflict handling are the
  already-tested paths. Candidate notes for a rename are found by scanning
  note frontmatter `type:` values through the host's existing listing/reading
  surface; no new host method if `listPaths` + `readNote` suffice (they do on
  both hosts today, at the cost of reading the type's folder only when the
  type declares a plain folder — otherwise the full listing).
- WASM budget check is part of `web_checks.sh` (`wasm-size.mjs`); the final
  CI `web` job must show the cap still green.
- i18n: every new string gets a stable key (`objects.*`, `properties.*`,
  `bases.*`) with an English default via `t(key, "English")`, matching the
  existing pattern. No locale files exist in the shared UI package today;
  `t()` is the registry.
- Scenarios: extend `scripts/web_spike.mjs` objects scenario and
  `scripts/desktop_window.mjs` objects section with byte-exact assertions for
  rename (note bytes differ only in the `type:` line), missing-base creation,
  bulk edit (untouched bytes preserved), and candidate adoption. Screenshots
  under both Glacier themes is the shell task's matrix; this task captures
  its scenarios in the default theme at desktop and phone widths and relies
  on shared components for the rest (recorded in the report).

Vault-wide property types (decision B) are designed in
`docs/design/flows/properties.md` and build on this model: an object
property's type and the vault-wide registry entry agree.

## Questions for the user (December 13 target model)

1. **Definition storage.** Decided December 13: the template frontmatter is
   the definition (see above); `.frostflake/types.json` goes away with no
   migration code.
2. **Renaming moves the folder?** The user decision of December 13 asks that a
   rename update the folder. Recommendation implemented: the folder follows
   the plural through a batch move with link updates, previewed with the
   note count, one revision-checked move per note; the old folder stays when
   empty (folders are never deleted). Say if moves should not happen.
3. **Hand-edited template vs. in-step regeneration.** Recommendation
   implemented: regeneration is additive on a hand-edited template (new
   fields appear, renamed fields follow, nothing else is touched); a
   template nobody edited regenerates exactly, including removing a deleted
   field's line. Say if a removed field's line should also stay forever.
4. **Presets vs. variables.** Recommendation implemented: a property with a
   default is a preset (pre-filled, still editable per object); a property
   without one is a variable (the create dialog prompts, empty stays
   empty). That is today's `default` field, shown as "preset value" in the
   form. Say if presets must be locked per object.
5. **Removing a type.** Recommendation implemented: the notes, template and
   `.base` stay in the vault untouched; the dialog says how many notes carry
   the type. Say if removal should also delete those files (it never will
   silently).
