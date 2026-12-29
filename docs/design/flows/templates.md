# Templates flow

Status: target journey for `iris/refine-templates`. Design first per
`docs/design/WORKFLOW.md`. Behaviour, copy and component structure change;
no restyling (existing components and Glacier tokens only).

## What a template is here

A template is an ordinary Markdown note. Nothing is marked, moved or
copied: the note a template is read from stays byte for byte unchanged.
Where templates live is a vault convention, not an app invention:

1. The templates folder detected from the vault's own configuration:
   Obsidian core Templates (`.obsidian/templates.json`, `folder`), then the
   Templater plugin (`.obsidian/plugins/templater-obsidian/data.json`,
   `templates_folder`). `detect_conventions` already reports it read-only
   on every platform.
2. Failing that, a root `Templates/` folder when one exists.
3. Failing that, no templates yet: the UI says so and offers to create the
   first one in `Templates/`, instead of silently listing every note.

External vaults keep their own structure (user decision, December 10):
Frostflake reads the convention above and never imposes its own folder.

## Current journey (as found, origin/main)

- **Creating a note from a template.** The New note dialog hides the
  template choice inside a collapsed "Folder and template" disclosure and
  the select lists *every* `.md` in the vault, templates or not. The quick
  switcher has "New note…" (same dialog) and one command per object type;
  there is no template command. Desktop and web both plan through the
  shared core (`Vault::plan_note_from_template` /
  `core.planNote`); the file is created with title/date/time rendered,
  unknown `{{variables}}` kept as written.
- **Inserting into an existing note.** Does not exist. No slash item, no
  command, no host method, no MCP tool. The beginner must create a new
  note and copy by hand.
- **Variables** (as found; since December 28, 2026 see [the list](#variables)). Note templates (new-from and daily) render `{{title}}`,
  `{{date}}`, `{{date:FORMAT}}`, `{{time}}` (HH:MM). `{{year}}`, `{{month}}`,
  `{{day}}`, `{{datetime}}` — built into the shared engine and used in file
  name patterns — stay literal in note bodies, silently. Object-type
  templates render strictly (declared properties plus built-ins; an unknown
  variable is `invalid_template`). `{{cursor}}` is not supported anywhere:
  written literally, caret lands at the start of the created note.
- **Frontmatter.** New-from-template keeps the template's frontmatter as
  the note's frontmatter. Object creation merges type properties into the
  template frontmatter without duplicating keys the template sets. There
  is no insert, so no merge question exists yet.
- **Daily notes.** Settings take a free-text template path; a typo is only
  discovered when a new day is opened (`template_missing` with a hint to
  fix it in Settings → Daily notes). Carry-over and formats work.
- **Object types.** The type form takes a free-text template path next to
  a "Generate a template from these fields" button that writes
  `Templates/<Type>.md`. Works, but a beginner must type a path they
  usually just created.
- **MCP.** `detect_conventions` reports `templates_folder`;
  `daily_note` and `create_object` render templates internally;
  `create_note` is profile-type based. There is no `list_templates`,
  `create_from_template` or `insert_template`, so an MCP client cannot do
  the plain template journey at all.
- **Empty states and errors.** No templates folder configured: the New
  note select still lists all notes. A bad `{{date:HH}}` format fails
  creation with the core message. Unknown variables never fail and are
  never pointed out. Costs a beginner the most confusion.

## Friction points, ranked

1. **No insert-template.** The single most expected Obsidian core
   Templates action ("Insert template") is missing on every platform.
2. **No `{{cursor}}`.** Templates cannot leave the caret where the writing
   starts; every created note opens at the top.
3. **Template picker teaches the wrong model.** Hidden in a disclosure,
   unfiltered (every note), no empty state, no "make my first template"
   path, and it ignores the detected templates folder.
4. **MCP parity gap.** Agents cannot list, create from, or insert
   templates; the journey differs by platform, which the parity rule
   forbids.
5. **Silent variable gaps.** `{{year}}`/`{{datetime}}` work in file names
   but not note bodies; unknown variables pass silently in plain templates
   and fail in object templates, with no surface explaining either.
6. **Free-text template paths** (daily settings, object type form) fail
   late, at creation time.
7. **No discoverability.** Nothing answers "where do templates live in
   this vault?" in the UI; `detect_conventions` knows, the dialogs do not
   ask it.

## Target journey (short)

1. Templates live in the detected templates folder (above). Every surface
   asks the same question and gets the same answer.
2. **New note from template:** New note dialog shows the template picker
   directly (folder stays in the disclosure). The list is the templates
   folder's notes; empty shows a one-line explanation and a "New
   template" button that creates `Templates/<title>.md` (or the detected
   folder) and opens it. Quick switcher gains "New note from template…"
   (opens the same dialog) and, with a note open, "Insert template…".
3. **Insert template:** slash menu gains "Insert template" (second-level
   picker like the code-language picker, filterable), and the quick
   switcher command opens the same picker as a dialog. The chosen
   template renders with the target note's title, replaces the selection
   (or drops at the caret), merges its frontmatter keys into the note's
   frontmatter without duplicating or overwriting existing keys, and
   leaves every other byte untouched. One revision-checked write.
4. **Variables** (plain templates, create and insert): `{{title}}`,
   `{{type}}` (the target note's frontmatter `type`, else empty),
   `{{date}}`, `{{year}}`, `{{month}}`, `{{day}}`, `{{time}}` (HH:MM),
   `{{datetime}}`, `{{date:FORMAT}}` (existing moment tokens), `{{cursor}}`
   (removed; caret goes there — first occurrence wins, the rest are also
   removed). Unknown variables stay as written (Obsidian-core compatibility,
   as daily notes already do). Object templates stay strict by design.
5. **Daily/object paths** become pickers backed by the same list where a
   text path is typed today (datalist over the templates folder plus free
   text, so existing vaults keep working).
6. **MCP:** `list_templates`, `create_from_template`, `insert_template`
   (below), same planner, same codes.

### Insert semantics (the contract the tests pin)

- Rendering happens first, on the whole template text, with the target
  note's title and the caller's local time. `{{cursor}}` records its byte
  offset in the rendered text (inside the frontmatter it falls back to the
  insertion point; bodies are the useful case).
- The rendered template's frontmatter (when it starts with a `---` block)
  is *not* inserted as text. Its top-level keys merge into the target
  note's frontmatter: keys the target already sets keep the target's line
  untouched; missing keys are appended before the closing `---`, in
  template order, first occurrence only. No target frontmatter: a new
  block with exactly those lines is written at the top (after a BOM when
  present). The rest of the rendered template (the body) is inserted at
  the caret/selection.
- A target note with an unclosed frontmatter block, or a template whose
  frontmatter has no closing `---`, refuses the insert
  (`invalid_frontmatter` / `invalid_template`) and writes nothing.
- The insertion range is clamped to after the target frontmatter: a byte
  offset inside it means "right after" (the rich editor never produces
  one; MCP callers get predictable behaviour instead of corruption).
- `at_byte` must be a char boundary inside the note (`invalid_range`
  otherwise). Line endings of inserted frontmatter lines follow the
  target block (or the template block for a new one); the body is inserted
  verbatim.
- The result is one revision-checked edit (patches against the revision
  read). Bytes outside the frontmatter merge and the inserted range are
  identical, including BOM and CRLF notes.
- New-from-template creation keeps today's behaviour (template
  frontmatter becomes the note's), plus full variable rendering above and
  a `cursor_byte` on the receipt so the editor opens at the marker.

### MCP tools

- `list_templates` (read-only): `{templates_folder, templates:[{path,
  name}]}` for the detected folder (scope-respecting, sorted). No folder:
  `templates_folder: null`, root `Templates/` notes when present, else an
  empty list. Never an error for a vault without templates.
- `create_from_template`: `{title, template, folder?, body?, now?,
  time_zone?, batch_id, dry_run?}`. Plans with the same core planner as
  the desktop dialog, writes through the batch journal with the caller's
  `batch_id` (resend replays, never duplicates). `dry_run` returns
  `{path, source, cursor_byte}` without writing. Codes: `exists`,
  `case_collision`, `template_missing`, `template_folder_missing`,
  `invalid_template`, `invalid_title`, `unsafe_path`, `read_only`,
  `out_of_scope` — the desktop set.
- `insert_template`: `{path, template, expected_revision, at_byte?,
  now?, time_zone?, reason?, dry_run?}`. `at_byte` defaults to the end of
  the note. One revision-checked edit; returns `{path, revision,
  cursor_byte}`. `dry_run` returns the patches and `cursor_byte` without
  writing. Codes: `conflict`, `not_found`, `template_missing`,
  `template_folder_missing`, `invalid_template`, `invalid_frontmatter`,
  `invalid_range`, `read_only`, `out_of_scope`.

## Platform parity

| Step | Desktop | Web | Phone | MCP |
| --- | --- | --- | --- | --- |
| Where templates live (detected folder) | detection + picker | detection + picker | same shared UI | `list_templates`, `detect_conventions` |
| Create a template note | New template button (dialog/empty state) | same | same | `create_note`/`capture` into the folder, `apply_batch` |
| New note from template | dialog + switcher command | same shared UI | same shared UI | `create_from_template` |
| Insert into open note | slash picker + switcher command | same shared UI | same shared UI (touch picker) | `insert_template` |
| Variables incl. `{{cursor}}` | shared core planner | shared core planner (wasm) | shared core planner | shared core planner |
| Frontmatter merge on insert | shared core planner | shared core planner | shared core planner | shared core planner |
| Daily note template | existing, picker-backed path | same | same | `daily_note` (unchanged shape) |
| Object type template | existing strict render | same | same | `create_object` (unchanged) |
| Errors / empty states | i18n sentences | same | same | stable codes, same meanings |

Phone is the shared UI at a narrow viewport (Android WebView and mobile
web run the same `packages/ui`); there is no phone-specific template code.
Native Android checks remain necessary for touch behaviour and are out of
scope for the byte-exact scenarios; the phone screenshot covers layout.

## Size budget

`pkm_web.wasm` is at 567,344 of 570,000 Brotli bytes. The planner is small
pure text code in `pkm-template` (already linked through `pkm-daily`);
measure after wiring. If the cap breaks, the web export moves to a new
lazy module beside `pkm-mermaid-web`/`pkm-sheets-web` instead of raising
the cap.

## Open questions (recommendation implemented where reversible)

1. **Unknown variables in plain templates: keep-as-written or fail?**
   Recommendation implemented: keep (Obsidian daily templates in the wild
   contain them; failing would brick existing vaults). A beginner-visible
   hint is follow-up work.
2. **`{{date:HH:mm}}` time formats?** Today only date tokens render and an
   unknown letter is `invalid_template`. Recommendation: keep; adding
   time tokens needs seconds in `LocalTime` — separate slice.
3. **Frontmatter merge winner:** existing note keys always win (never
   overwrite user data). Alternative "template wins" would need a confirm
   per key; not reversible-cheap, so left as a question.
4. **Object templates and `{{cursor}}`:** object creation opens the note
   at the top today. Recommendation: strip `{{cursor}}` there too once
   the receipt carries `cursor_byte` for objects as well; keep strict
   unknown-variable errors for objects.
5. **Templater syntax** (`<% ... %>`, prompts, commands): out of scope.
   Templater *folder* detection is in; Templater *expressions* would be a
   new engine decision.
6. **"New template" from the explorer / file menu:** the dialog button
   covers the beginner path; a Templates-folder context action can follow
   if users ask.

## Variables

The same in the app, the web and MCP, in note text, file name patterns and
property defaults (December 28, 2026). A date also takes a format after a
colon, in moment's letters; month and weekday names are English.

| Variable | Gives |
| --- | --- |
| `{{title}}`, `{{type}}` | the note's title and type |
| `{{date}}`, `{{yesterday}}`, `{{tomorrow}}` | the day, `YYYY-MM-DD`; `{{date:D. M. YYYY}}` in a format |
| `{{time}}`, `{{datetime}}` | the time; `{{time:HH:mm}}` in a format |
| `{{year}}`, `{{month}}`, `{{day}}`, `{{weekday}}`, `{{week}}` | parts of the day; the week is the ISO week |
| `{{platform}}`, `{{device}}` | where it was made, and the device's name |
| `{{cursor}}` | nothing: the caret goes there (text only) |
