# Daily notes and Inbox capture flow

> Processing the Inbox and what counts as a capture or a daily note changed on
> December 23, 2026: `docs/ui-spec.md` "Inbox" and "Daily" are in force. The
> rest of this page is the journey as it was first designed.

Status: target journey for `iris/refine-daily-inbox`. Design first per
`docs/design/WORKFLOW.md`. Behaviour, copy and component structure change;
no restyling (existing components and Glacier tokens only). Shared files
(`workspace.css`, `shell.tsx`, `tauri-host.ts`) stay minimal. New code stays
out of `pkm_web.wasm` (the 570,000 Brotli cap is nearly full): anything heavy
goes into a lazy module or the TS UI layer, never a new WASM export unless
the byte cost is measured first.

This area owns: opening today, moving between days, the daily template
hook, quick capture, processing the Inbox, carrying unfinished tasks
forward, and external vaults with their own daily folder/format.
Templates themselves belong to `iris/refine-templates`; this flow only
consumes that branch's surfaces (`createNote` with `templatePath`,
`listTemplates`, `createFromTemplate`, `insertTemplate`) and never
re-implements template rendering or picking. Tasks belong to the tasks
area; this flow only calls the existing `addTask` host method. Objects,
attachments, history/conflicts and the parity matrix stay with their
owners.

## What daily notes and the Inbox are here

A daily note is one Markdown note per day at a path rendered from the
vault's own settings: a folder plus a moment-style format (`YYYY-MM-DD`
by default, `/` creates subfolders). The settings are app settings
(device-local, `Settings → Daily notes`), seeded from the vault's own
convention when the user applies detected conventions in the setup panel:
`.obsidian/daily-notes.json` (Obsidian core) or the Periodic Notes
plugin, detected read-only by `detect_conventions` on every host. An
external vault keeps its own daily setup (user decision, December 10):
Frostflake never imposes `Daily/` on a vault that already has days
under another folder or format — it reads the convention and adopts it
only when the user confirms.

The Inbox is not a folder. A capture is any note whose frontmatter
`inbox` property names a source (`agent`, `mobile`, `webclip`, …) and
which is not processed yet (`processed: true` absent, or `inbox` itself
equal to `processed`). The Inbox view groups captures by source,
newest first. Processing is a setting, not a button invention: flag
(adds `processed: true`, the default), replace (`inbox: processed`),
or move (to the configured folder, `Inbox/Processed` by default). All
three are frontmatter edits planned by the shared core or a
revision-checked move; every other byte of the note is kept.

## Current journey (as found, origin/main)

Walked as a beginner and as a daily power user, desktop and phone.

### Opening today

- Desktop: the sidebar "Daily" row (with today's short date chip) opens
  the Daily view on today; the phone dock's Daily item does the same.
  `DayEditor` opens that day's note through `host.dailyNote`, creating
  it from the configured template when missing — one write through the
  shared core (`Vault::daily_note` / `core.dailyPlan`), never a path
  built in the UI. An existing note is opened unchanged.
- If a template is configured, its text renders with `{{date}}`,
  `{{date:FORMAT}}`, `{{title}}` and `{{time}}`; other variables stay
  as written. A missing template folder or file fails the open with
  `template_folder_missing` / `template_missing` and a hint to fix
  Settings → Daily notes. That failure is discovered only when the day
  is opened — the settings field itself is free text and is not
  validated until then (the settings-section probe does surface the
  error text under the fields, after the user has already typed a bad
  path).
- On a read-only open (external vault without confirmed editing), a
  missing day refuses with `read_only` and nothing is written. An
  existing day opens normally.

### Moving between days

- The Daily view header has a horizontally scrollable date strip with today
  centred and days that have a note marked; swipe on the phone, wheel or drag
  on the desktop. Selecting a day never creates a note. The date-jump box is
  kept as the precise way to open an exact day; Today is one click away.

- The notes use the editor's normal font and line height, not the shell's
  compact UI font.
- Today rolls over at midnight (`useToday` re-checks every minute and
  on focus), but the day the view shows is state (`dailyDay` in the
  editor): after midnight with the tab still open, the view keeps
  showing yesterday until the user presses Today or reopens Daily
  (which resets to today).
- The Outliner lists every daily note newest-first, ten per page,
  each day editable in place, and creates today's note first so it is
  on top. It has no carry-over prompt and no per-day context beyond
  date and word count.

### Carry-over of unfinished tasks

- A device setting (`dailyCarryOver`, off by default). When a new day
  is created, the unfinished tasks (`[ ]` and `[/]`, checkbox lines
  only — no filter tag is required) of the *latest earlier* daily note
  are copied verbatim, in document order, under `## Carried over`.
  Done and dropped (`[x]`, `[-]`) tasks are excluded. CRLF and BOM
  earlier notes are read correctly; the emitted lines are the raw
  source lines.
- Gaps: carry-over only ever reads the single latest earlier note, so
  a task abandoned on day −3 and skipped on day −1 is silently lost.
  There is no "carry forward now" action, and no preview: the user
  finds the copied tasks only by opening the new note. The source
  note is never marked, so the same task can be carried day after day
  forever without any signal (by design — the copy is a copy — but
  nothing tells the user).

### Quick capture from anywhere

- **MCP**: `capture(title, body, source?, folder?, tags?, batch_id?,
  now?)` writes `<folder>/<title>.md` (folder default `Inbox`) with
  frontmatter `title`, `inbox: <source>` (default `agent`, one word
  of letters/digits/`-`), `created` (ISO UTC), and `tags` when given.
  Name collisions append ` 2`, ` 3`, …; nothing is ever overwritten.
  It needs `--allow-write` and a batch journal; a resend with the same
  `batch_id` and inputs replays the first note byte for byte. This is
  the only capture surface that exists.
- **UI**: there is none. No quick-capture command in the switcher, no
  capture button, no "capture into Inbox" dialog. The only way to
  make a capture in the app is to create a note by hand and type the
  `inbox:` property yourself — which a beginner does not know exists.
  The Inbox view can process captures but cannot create one.
- **Desktop shortcut**: none. The app's own keyboard shortcut is
  Ctrl/Cmd+K for the quick switcher; there is no global shortcut
  plugin (`tauri-plugin-global-shortcut` is not a dependency), so
  capture "from anywhere" currently means "from anywhere you can run
  an MCP client".
- **Phone dock**: the dock has Inbox (with the unprocessed badge),
  Tasks and Daily. There is no Capture item; the floating New button
  creates a plain note, not a capture.

### Processing the Inbox

- The Inbox view (sidebar row with count on desktop, dock item with
  badge on phone) lists captures grouped by source, newest first,
  with a one-line preview, created date, and one **Process** button
  per capture plus a details panel for the selected capture. What
  Process does is entirely the setting: flag / replace / move. There
  is no per-capture choice ("file this one into Projects/"), no
  "turn this into a task", and no archive action distinct from
  Process. The four processing acts the user asks for — move to a
  note, turn into a task, file into a folder, archive — collapse to
  the single configured mode.
- "Move to a note" does not exist at all: a capture cannot be appended
  into an existing note. ("Move to a note" is implemented here as
  *append the capture's body into an existing note and then process*
  — see the target journey; it is the reversible recommendation, the
  question is listed at the end.)
- "Turn into a task" does not exist either, although the pieces are
  all present: `host.addTask(text, target?)` appends a checkbox line
  to a note (or to today's daily note, created when missing) through
  the shared core, preserving every other byte. Nothing connects a
  capture to it.
- "File into a folder" exists only as the configured move mode with
  one folder for every capture. There is no per-capture folder
  choice.
- "Archive" exists only as the same move mode pointed at an archive
  folder. There is no archive-specific affordance (e.g. an Archive
  button that moves and flags), and no undo beyond the note history.
- Empty/error states: inbox off explains itself and links to
  Settings; zero captures explains the `inbox` property rule. A move
  on a host without `moveNote` refuses with a readable sentence
  pointing at the Flag/Replace modes. Gathering reads every `.md`
  note's properties (16 at a time) — correct but O(vault) on every
  refresh, and the sidebar badge pays it too.

### External vaults with their own daily folder/format

- `detect_conventions` reports the vault's daily folder, format and
  template (configured from `.obsidian/daily-notes.json` or Periodic
  Notes, else inferred from date-named notes: ≥2 matches). The setup
  panel shows it and, after confirmation, stores it as device app
  settings (`dailyFolder/dailyFormat/dailyTemplate`) plus
  `.frostflake/conventions.json` in the vault.
- Until the user applies, the Daily view uses the app defaults
  (`Daily/`, `YYYY-MM-DD`, no template) — so on an external vault whose
  days live in `Journal/2026/…`, opening Daily creates a *foreign*
  `Daily/<today>.md` before the user ever sees the detected convention.
  The panel is shown in the setup flow (`apps/web/src/main.tsx`,
  `apps/desktop/src/main.tsx`), not inside the Daily view itself, so
  a user who skipped setup meets the wrong folder first.
- The settings fields are free text: a folder or format typo is only
  caught as `invalid_settings` when a day is opened or listed, and a
  template typo only as `template_missing` at creation time. The
  settings section does probe validity (debounced `listDailyNotes`)
  and shows the core's sentence under the fields — this is good and
  is kept.

### MCP parity today

- `daily_note(date, settings?)` and `list_daily_notes(settings?,
  cursor?, limit?)` exist with the same core planner and codes
  (`invalid_settings`, `invalid_date`, `template_missing`,
  `template_folder_missing`, `read_only`, `daily_refused`). The
  settings argument is required-shaped: every field optional, defaults
  `Daily` / `YYYY-MM-DD` / none / false. An MCP client that does not
  know the vault's convention gets the defaults, not the vault's —
  there is no "use this vault's own daily settings" reading.
- `capture` exists (above). There is no MCP tool to process a capture:
  an agent must read the note, `set_frontmatter`/`apply_batch` the
  processing edit itself, or `preview_batch`+`apply_batch` a move.
  The Inbox *definition* (which notes are captures, what processing
  means) lives only in the TS UI model, so an agent and the UI can
  disagree about what "processed" is.
- `add_task(text, target?, now?)` exists and is the MCP form of
  "turn into a task" (target defaults to today's daily note under the
  *default* settings `Daily/` — the same foreign-folder issue).

## Friction points, ranked

1. **No quick capture in the app.** The whole capture/​Inbox system is
   invisible to a user who does not already know about MCP. The
   beginner journey "I had a thought on my phone" has no path: create
   a plain note, then guess that typing `inbox: mobile` makes it a
   capture. Desktop shortcut, phone dock and switcher command are all
   missing. This is the largest gap: the feature exists but cannot be
   reached.
2. **Processing is one-size-fits-all.** One configured mode for every
   capture, one Process button, no per-capture choice. "File this
   one", "make this a task", "put this in that note", "archive it"
   all require leaving the Inbox and doing it by hand — or changing
   a global setting and re-processing. The Inbox becomes a list you
   clear, not a place you act.
3. **External vaults get a foreign Daily folder first.** Until
   conventions are applied, the Daily view (and MCP `daily_note` /
   `add_task` with default settings) creates/appends under
   `Daily/YYYY-MM-DD.md` regardless of the vault's own daily setup.
   On someone else's vault this is visible junk in the wrong place.
4. **Moving between days is one day at a time, and browsing creates
   notes.** No date jump; Previous/Next manufacture empty future/past
   notes; after midnight the open view quietly stays on yesterday.
   A power user's "open last Tuesday" is N clicks and N empty files.
5. **Carry-over is silent, single-source and uninspectable.** Only
   the latest earlier note is read; tasks skipped once are lost; the
   copy appears without a word; the source is never marked. The user
   cannot see what will be carried before the new day is created.
6. **Template failure is late.** The daily template path is free text
   validated only at creation (`template_missing`). Coordinates with
   `iris/refine-templates`, which owns the picker; this flow only
   consumes it (see below) and does not duplicate it.
7. **MCP parity gap.** No `process_inbox`/`list_inbox` tool, and the
   capture definition is UI-only. Agents capture but cannot triage;
   the judgment "is this processed?" is re-derived per client.
8. **No global desktop shortcut.** Capture "from anywhere" on the
   desktop needs a running app window (or an MCP client). Adding
   `tauri-plugin-global-shortcut` is a dependency + permission
   decision, so it is proposed as a question with a reversible
   recommendation rather than assumed (see open questions).

## Target journey (short)

One rule underneath everything: **one definition, one planner, every
surface.** The capture definition and the processing plans move into
the shared core (a new `pkm-inbox` crate beside `pkm-daily`, pure
functions over properties/source text — no filesystem, no WASM export
unless measured), and every host (desktop, web, MCP) calls the same
plans. The daily *settings for this vault* (folder/format/template/
carry-over) become a vault-side reading: detected conventions are
offered, and when the user has applied them the daily surfaces use
them; the device settings remain the override, seeded from the
detected convention instead of from `Daily/` defaults. Nothing here
re-implements templates (refine-templates owns them) or tasks (the
tasks area owns them); capture-processing calls `addTask` and the
existing template surfaces.

1. **Opening today.** Sidebar Daily row / phone dock Daily → the Daily
   view on today's local day, note created from the template when
   missing (unchanged). When the vault's detected convention has not
   been applied yet, the Daily view first shows a one-line notice —
   "This vault keeps daily notes in `Journal/` · `YYYY-MM-DD`. Use
   them?" with Use them / Keep mine — instead of silently creating
   under `Daily/`. "Use them" applies the detected folder/format/
   template to the device settings (the same write the setup panel
   already does) and then opens today. No note is created before the
   choice. On a read-only-vault open the notice still shows (reading
   is allowed); creating still refuses with `read_only`.
2. **Moving between days.** Previous/Today/Next stay. Added: a date
   field in the Daily header ("Open a day…", a `YYYY-MM-DD` input with
   Go) that opens that exact day — one step, no manufactured
   intermediates beyond the target day itself. Opening the Daily view
   by any shortcut (sidebar, dock) always lands on today (unchanged
   behaviour, now also after midnight rollover: `useToday` already
   updates the day label; the view follows it when the user presses
   Today or reopens). Browsing Previous/Next still creates the target
   day when missing — that is the existing contract other surfaces
   (MCP `daily_note`) share, and changing it would fork the planner;
   the date jump removes the *need* to browse. (Question at the end
   offers read-only browsing of missing days as the alternative.)
3. **Daily template hook.** No new template machinery. When
   refine-templates lands, the daily template *setting* becomes a
   picker backed by its `listTemplates` (datalist over the detected
   templates folder plus free text, exactly as that branch plans for
   object types), so a typo fails at pick time, not at creation. The
   creation path is untouched: `dailyNote` → `core.dailyPlan` with
   the template text, `{{date}}`/`{{time}}`/`{{title}}` rendering in
   the shared core. If refine-templates has not landed, the field
   stays free text with the existing probe message — the hook is a
   one-line adoption, not a fork. Coordination point:
   `apps/web/src/browser-host.ts` `dailyNote` and
   `crates/pkm-vault-fs/src/daily.rs` `daily_template` already share
   the `template_missing`/`template_folder_missing` codes with
   `plan_note_from_template`; the picker must not change those codes.
4. **Quick capture from anywhere.**
   - *In-app (desktop + web + phone)*: a "Capture to Inbox…" command
     in the quick switcher (Ctrl/Cmd+K, `/capture`) and a Capture
     button in the Inbox view header. Both open one small dialog:
     title (optional — first line of the body becomes the title),
     body, source (fixed per surface: `mobile` on phone, `web` in the
     browser app, `desktop` in the Tauri app; shown as text, not a
     field), and tags (optional, comma-separated). Save creates the
     capture through a new `host.captureNote` that builds the *same*
     bytes MCP `capture` builds (frontmatter `title`, `inbox`,
     `created`, `tags`), through the shared core planner and the
     host's create path, with the same collision suffixing (` 2`,
     ` 3`, …) and never an overwrite. The dialog says where it went
     ("Captured to Inbox/….md") and offers Open. On a read-only host
     the command is hidden (like New note).
   - *Phone dock*: a Capture dock item (icon `inbox`, label
     "Capture") between Inbox and Tasks in `DOCK_ORDER`, visible when
     the inbox is enabled and the host can capture. It opens the same
     dialog full-screen. The badge stays on the Inbox item.
   - *Desktop shortcut*: the in-app command is the shipped surface.
     A global OS shortcut (capture while Frostflake is in the
     background) needs `tauri-plugin-global-shortcut` + a user-chosen
     chord + autostart behaviour — proposed as an open question with
     a reversible recommendation ("ship the in-app command now; add
     the global shortcut behind a setting when the user picks a
     chord"), *not* implemented silently. The MCP `capture` tool
     remains the from-anywhere path for agents and scripts.
5. **Processing the Inbox — four acts, per capture.** The configured
   mode stays the default action of the existing **Process** button
   (no behaviour change for existing users). The details panel (and,
   on phone, the selected capture's panel) gains explicit per-capture
   actions, each its own revision-checked plan from the shared core:
   - **Process** (the setting): flag / replace / move, as today.
   - **File into a folder…**: a folder field (the move folder,
     prefilled from the setting) + File button. The move is planned
     by the core (`moveTarget`) and applied through `host.moveNote`
     (previewed batch move on desktop, `planMoveLinks` on web);
     inbound links are rewritten or the move refuses with
     `link_problems` and nothing is written. A name collision refuses
     (`exists`) — never a silent ` 2` suffix on a user-chosen move.
   - **Turn into a task**: composes the task text from the capture
     (title line, or first body line; editable in a field prefilled
     with it) and calls the existing `host.addTask(text, target?)`
     where target defaults to today's daily note (created when
     missing, through the same daily path as everything else). On
     success the capture is *also* processed (flag mode applied
     regardless of the setting — the act itself is the processing;
     question at the end). Cancelling leaves everything untouched.
   - **Move into a note…**: appends the capture's body (frontmatter
     stripped, title heading kept when the body has none) to the end
     of a chosen existing note as a byte patch at that note's
     revision (`editNote` with one append patch; bytes outside the
     append range are untouched), then processes the capture. The
     chosen note is a picker over the vault's `.md` paths (the
     switcher's list). If the target changed since it was read, the
     edit refuses with a conflict and the capture stays unprocessed.
   - **Archive**: moves the capture to the configured archive folder
     (`Inbox/Processed` by default, the same folder the move mode
     uses) *and* sets `processed: true` — i.e. the move-mode plan
     plus the flag, in that order, each revision-checked. If the move
     refuses, the flag is not set. (When the setting is already
     "move", Archive and Process coincide; the button still exists so
     the act is named.)
   Every act ends the same way: the capture leaves the list, the
   count/badge follow, and a one-line status names what happened and
   where ("Filed in Projects/.", "Task added to today’s daily note.",
   "Moved into Meeting notes.", "Archived."). Undo is the note
   history, as everywhere else; nothing here deletes.
6. **Carrying unfinished tasks forward.** The planner gains one pure
   extension, no new surface: when carry-over creates a day, it reads
   *every* earlier daily note (newest first) and carries each
   unfinished task from the first one, then — only for tasks whose
   exact text does not already appear in a later note or in the
   already-carried set — from the next, and so on, stopping at the
   first note that would add nothing new. Dedupe is by exact trimmed
   task line. This keeps "skip a day, lose nothing" true without
   resurrecting tasks the user deliberately dropped on a later day
   line (a `[x]`/`[-]` copy of the same text counts as settled and
   blocks the older copy). The DailyCard gains one line when a day
   was just created: "Carried over N tasks." (from the plan's
   existing `carried` count). No manual "carry now" button — creating
   the day is the act (question at the end).
7. **External vaults.** Detected daily conventions are offered inside
   the Daily view (point 1) and — for MCP — `daily_note` and
   `list_daily_notes` gain a settings reading of "the vault's own":
   when `settings` is omitted entirely, the vault's detected daily
   folder/format/template are used if detection found them, else the
   defaults. This is a default-resolution change in the vault layer
   only; an explicit `settings` object behaves exactly as today.
   `add_task` without a target resolves today's daily note through
   the same vault-side daily settings instead of the hardcoded
   `Daily/` default — one `Vault::daily_settings()` reading shared by
   `daily_note`, `list_daily_notes` and `add_task`, so the three can
   never disagree. The device app-settings override (Settings →
   Daily notes) still wins in the UI; `appliedDailySettings` value
   equality keeps the conventions panel's preview honest.

### Quick capture on Android

Added December 22, 2026. The rule: a capture is on disk before anything else
happens to it, and leaves its queue only once its note is in the vault.

1. `CaptureActivity` (`apps/desktop/src-tauri/android`) is a native screen of
   its own, so it does not wait for the page. Every change goes to
   `files/captures/<id>/`: the text as it is typed, a photo written there by
   the camera app itself, a shared file copied there.
2. Closing the screen writes the text durably, and only then hands the entry
   over. If that write fails (no room on the phone) the sheet stays, says it
   is not saved, and keeps the words. `captures.rs`, called through JNI
   without the page, writes the entry to the Inbox of its notebook through the
   same `capture_note` as every other surface, then removes it.
3. A save that is cut short runs again. The capture's own time makes the batch
   id the same, so the note is replayed and not written twice; `state.json`
   names the vault and the files already imported.
4. An entry that nobody has on screen (the app was killed) is saved as it is:
   at the next capture, when the app opens, or by a job after 15 minutes.
   The job also saves and closes a sheet left behind another app that long.
   An entry whose camera is still open is left alone.
5. An entry that cannot be read is reported and kept, never treated as empty.
6. A capture belongs to the notebook the sheet names: the writable one opened
   last when it began. While that one is away or read-only it waits; only when
   it was taken off the list does it go to another.
7. A file the notebook refuses (over 64 MiB, say) does not hold up the rest.
   The note names it and why; the file stays in the queue, and the sheet offers
   to try again, share it to another app, or discard it. A name no vault can
   hold (`CON.txt`) is made portable instead.
8. Each shared file has its place in `incoming/` before the first is copied.
   What is still there when the entry is saved was cut short, and the note
   says so, also when nothing of it had arrived.
9. A screen Android brings back never handles its first intent again. If its
   capture was saved meanwhile it closes, or starts an empty one when a new
   share or tap brought it back.

A photo for an open note takes the same road: `PhotoActivity` puts it in the
queue, the page inserts the embed, and the entry is removed when the note with
it is saved. Otherwise it becomes an Inbox capture.

The camera is the phone's own app, so Frostflake asks for no camera
permission. The page reaches the native side through a message listener bound
to the app's own origin and main frame; pages embedded in notes cannot call it.

Limits: the attachment folder setting is copied for these saves whenever the
app is opened; the notes sync when the app next runs; captures go to the
`Inbox` folder also when "Show the inbox" is off.

### Parity table

| Journey step | Desktop (Tauri) | Web (browser) | Phone (web/PWA + Android shell) | MCP |
|---|---|---|---|---|
| Open today (create from template) | Sidebar Daily / dock; `dailyNote` Tauri command → `Vault::daily_note` | Same UI; `browser-host.dailyNote` → `core.dailyPlan` + store create | Dock Daily item; same web host | `daily_note(date, settings?)`; omitted settings → vault's detected daily settings |
| Previous / Today / Next | Buttons in Daily header | Same | Same | `daily_note` per date |
| Jump to a date | Date field + Go in Daily header | Same | Same (native date input on phone) | `daily_note(date)` — already exact |
| Outliner (all days, paged) | Editor/Outliner switch; `listDailyNotes` command | Same; store list + `core.dailyDates` | Same | `list_daily_notes(cursor, limit)` |
| Carry-over on create | Core planner (`plan_daily_note`), `## Carried over` | Same planner via `core.dailyPlan` | Same | Same planner; `carried` count in receipt |
| Daily template setting | Settings field; picker when refine-templates lands | Same | Same | `settings.template` path; same `template_missing` codes |
| Quick capture | Switcher command + Inbox button + dialog → `host.captureNote` (Tauri create through planned bytes) | Same dialog; browser store create | Capture dock item + same dialog | `capture(...)` tool (exists); same bytes, same collision suffixing |
| Global OS shortcut | Not shipped (open question); in-app Ctrl/Cmd+K command is the surface | n/a (browser tab) | n/a | `capture` tool from any MCP client |
| List captures (grouped by source) | Inbox view; host gather (listPaths + read + properties) | Same | Dock Inbox item (badge) | New `list_inbox` tool returning the core's grouping |
| Process (configured mode) | Process button → `writeProperty` / `moveNote` | Same | Same | New `process_inbox(path, mode, folder?)` → same plans |
| File into a folder (per capture) | Details panel field + `moveNote` (previewed batch move) | Same; `planMoveLinks` | Same panel | `process_inbox` with `mode:"move"` + preview/apply move for link updates |
| Turn into a task | Details panel → `host.addTask` (Tauri `add_task`) | Same; `core.addTask` patch + store edit | Same | `add_task` (exists); then `process_inbox` flag |
| Move into a note (append body) | Details panel picker → `editNote` append patch, then process | Same | Same | `apply_batch` edit + `process_inbox` flag (two calls; agent composes) |
| Archive (move + flag) | Details panel Archive button | Same | Same | `process_inbox` with `mode:"archive"` |
| External vault daily convention | Detected in setup panel + Daily-view notice; `detectConventions` command | Same; `detectionRequest` over the store | Same (setup flow) | Omitted `settings` → detected convention (above) |

### Contracts the tests pin

- Capture bytes are identical on every surface: frontmatter keys in
  the order `title`, `inbox`, `created`, `tags` (only when non-empty),
  written by the shared serializer (`frontmatter_block` rules:
  plain when YAML reads it back, JSON-quoted otherwise — a title with
  a colon or quotes round-trips). Body follows verbatim, ending with
  exactly one `\n` when non-empty; an empty body leaves the block
  alone. `created` is the caller's local ISO time; a resend keeps the
  first attempt's time (MCP `batch_id` replay) and a UI capture is a
  fresh user action (new name on collision, never `exists`).
- The capture definition is one function in the core: `inbox` names a
  source ∉ {`""`, `processed`} (case-insensitive) and `processed` is
  not true (`true` boolean or the string `"true"`). The UI model
  keeps its pure mirror for rendering but the *decision* (is this a
  capture, what does processing plan) is the core's; the TS mirror is
  tested against the same fixtures.
- Processing plans are pure: given the note's properties and the mode
  (+ folder), they return either a `PropertyEdit` (`flag`: set
  `processed: true`; `replace`: set `inbox: "processed"`) or a move
  target path (folder sanitised exactly as `moveTarget` does today:
  backslashes → slashes, empty/`.`/`..` segments dropped, empty →
  default `Inbox/Processed`, file name preserved). Application is
  revision-checked on every host (`writeProperty` plans against the
  note at its current revision; moves carry the expected revision;
  a stale note refuses and nothing is written).
- Turn-into-a-task never edits the capture's body. The task line is
  composed by the UI exactly as the Tasks view composes it
  (`composeTaskText` rules: `[ ] ` + text; the core's `append_line`
  adds the global filter). If the capture has no usable first line,
  the act is refused with a readable sentence and the capture stays.
- Move-into-a-note appends at the target's end: if the target does
  not end with `\n`, one is added; if it ends with exactly one `\n`,
  one blank line separates; the appended text is the capture body
  (frontmatter stripped) plus a trailing `\n`. Nothing else in the
  target changes. The capture is processed only after the append
  applies.
- Archive = move then flag, in that order, each revision-checked
  against the note's then-current revision. A refused move leaves
  the capture unprocessed and byte-identical.
- Carry-over dedupe: a task line is carried from the newest earlier
  note that contains an unfinished copy, unless a *newer* note (or
  the new note's template) contains the same trimmed line in any
  state (`[x]`/`[-]`/`[/]` settled copies block older `[ ]` copies).
  Order is newest-note-first, then document order within the note.
  The `## Carried over` heading, the blank-line join and the
  `carried` count are unchanged.
- Vault-side daily settings resolution order (new `Vault` reading):
  explicit caller settings → detected convention of this vault
  (`detect_conventions().daily`, configured *or* inferred) → defaults
  (`Daily`, `YYYY-MM-DD`, none, false). Only the *omitted-settings*
  case changes; explicit settings are byte-for-byte today's behaviour.
  The UI's device settings are unaffected (they are always explicit).

## Open questions for the user (recommendation implemented, reversible)

1. **Global desktop shortcut.** Should capture work from anywhere on
   the desktop (even when Frostflake is in the background)?
   *Recommendation (implemented): ship the in-app command now
   (Ctrl/Cmd+K → "Capture to Inbox…"); add a global shortcut later
   behind a setting once you pick a chord.* It needs a new Tauri
   plugin dependency and a permission decision (a global chord can
   clash with other apps), so it should not land silently. Reversible:
   the dialog and `host.captureNote` are reused unchanged.
2. **"Turn into a task" also processes the capture?**
   *Recommendation (implemented): yes — after the task is added, the
   capture is flagged processed.* The act is the triage decision;
   leaving it in the Inbox would make the list lie. Reversible:
   drop the flag step if you prefer captures to stay until manually
   processed.
3. **"Move into a note" appends the body only.**
   *Recommendation (implemented): append the body (frontmatter
   stripped, lines verbatim) to the end of the chosen note.* The
   alternative — creating a new note from the capture and linking
   it — is what File-into-a-folder already does. Reversible: the
   append patch is one planner function.
4. **Browsing to a missing day creates it.**
   *Recommendation (implemented): keep today's contract* (Previous/
   Next and the date jump create the target day when missing) — one
   planner, MCP parity. The date jump removes the need to browse
   through empty days. Reversible later: a read-only "preview missing
   day" mode in the planner if empty future notes bother you.
5. **Carry-over across skipped days.**
   *Recommendation (implemented): carry from every earlier note,
   newest-first, deduped by exact task line, with settled (`[x]`/
   `[-]`) newer copies blocking older ones.* The alternative (latest
   note only, as today) silently drops tasks when a day is skipped.
   Reversible: it is one planner loop; the heading/count contract is
   unchanged.
6. **Detected convention offered inside the Daily view.**
   *Recommendation (implemented): yes — a one-line notice with "Use
   them" before the first create under foreign defaults.* The
   alternative is today's setup-panel-only offer, which misses users
   who open Daily first. Reversible: remove the notice; the setup
   panel path remains.
7. **Does the Inbox need grouping/sorting changes?**
   *Recommendation (implemented): no.* Grouped by source, newest
   first, is kept; the change is the four per-capture acts, not the
   list. Revisit only if the list itself feels wrong in use.
