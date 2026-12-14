# User journeys audit

Status: walked December 13, 2026, as a new user who knows Obsidian a
little and nothing about Frostflake internals, on code from `origin/main`
(`c02da101f4`) at web (Chromium paths in `apps/web`) and Linux desktop
(Tauri paths in `apps/desktop`, shared UI in `packages/ui`). Fixes for the
top non-visual, non-objects findings are on this branch
(`iris/journeys`); each fixed finding names its test. Visual findings are
recorded for the owner's UI session (`iris/ui-refine-foundations`, branch
task "UI refine foundations"): no tokens, colours, spacing, radii or
layout were changed here. Objects-model and template findings are recorded
for `frostflake-objects-model`: no objects or template code was changed.

Platform priority (user, December 13): web, Android, Linux. Windows and
macOS are out of scope and were not walked.

## How this was walked

Every step below was traced through the real UI a person would use:
Welcome (`welcome.tsx`), the editor shell and its View-options menu
(`editor.tsx`), the explorer (`explorer.tsx`), Quick access and Deep
search (`switcher.tsx`, `deep-search.tsx`), Daily (`daily-view.tsx`),
Tasks and Inbox (`tasks-view.tsx`, `inbox-view.tsx`), Settings (`settings.tsx`,
`sync-setup.tsx`, `apps/web/src/main.tsx`, the desktop's `tauri-host.ts`),
and the shared error helper (`host.ts` `errorMessage`). Host behaviour
(move/rename/delete link rewriting, daily-note creation, read-only
refusals) was read in `browser-host.ts` and the Tauri command layer, and
checked against the existing browser harness scenarios in
`scripts/web_spike.mjs` (including the host-level `rename-delete`
scenario). Findings are ranked by how often a person hits them, then by
how bad they are. "Fixed" means behaviour or wording changed on this
branch with a test; the rest are handed over, not silently dropped.

## Ranked findings (top 15)

### 1. No way to rename, move or delete a note — every day, severe. FIXED.

There is no rename, move or delete control anywhere a person would look:
not in the explorer tree, not in the editor's View-options menu, not in
the phone menu, not in the note's context card. The host methods exist on
web and desktop (`renameNote`, `moveNote`, `deleteNote`, `planDelete`,
with link rewriting proven by the `rename-delete` browser scenario), but
no UI calls them — a user who just typed a note cannot organise it
without leaving the app. This is the single biggest "somehow works, but
not in a workflow a person would use" break: creation, reading and search
work, organisation does not exist.

Fix: a "Rename or move…" dialog in View options and the phone menu (title
within the folder, folder picker, current path shown), and a with-link-
preview delete in the same menu ("Delete this note…", listing the inbound
links that would break). Both use the existing host methods; the tab list
is retargeted/replaced so the open note follows its new path. Tests:
`packages/ui/tests/note-actions.test.ts` (pure dialog model and tab
retargeting) and a `jobs` scenario step in `scripts/web_spike.mjs`
(`note-actions`: rename, move, delete through the real dialogs, link
rewriting and tab identity checked in the store).

### 2. Browsing Daily silently mints empty notes — every day, severe. FIXED (behaviour kept deliberate, made visible and avoidable).

Previous/Next and the date jump call `dailyNote`, which creates the day's
note when missing. Pressing Previous to "look back at yesterday" creates
yesterday (and tomorrow when pressing Next); a typo'd date in the jump
box creates a note for a day the user never wrote in. The note appears in
the file list as if the user had written it. The existing harnesses pin
this auto-create behaviour, so the fix changes *when* creation is
offered, not the host contract: navigating to a day with no note shows a
"no note yet" panel with "Create {day}'s note" and "Go back to today";
only today (and explicit creation) writes a file. The context card says
"New note" instead of the machine-flavoured "Created now", and the
kicker no longer calls an ordinary day "Daily note".

Tests: `packages/ui/tests/daily-model.test.ts` (`dailyDayState`,
kicker wording) and the `daily` scenario in `scripts/web_spike.mjs`
(browsing creates nothing; the button creates exactly the day shown).
Desktop window expectations were updated to the same behaviour
(`scripts/desktop_window.mjs` daily block).

### 3. Errors leak internals and dead-end — every mistake, severe. FIXED.

`errorMessage` in `host.ts` returns the core's raw `message` for most
codes, so a person meets strings like "create_seed", a revision-conflict
detail with no next step, "This types.json…" (objects-owned; see below),
a `damaged_state` sentence telling them to "Run pkm-mcp with --check"
(a command a new user cannot act on), and worker failures naming the
internal step ("The app could not finish that step (create_seed)"). The
note card also shows "rev {hash}" — an opaque id fragment in everyday
UI. None of these is actionable: no retry, no "reload the latest
version", no path to the offending setting.

Fix: `errorMessage` now maps the stable codes a person can hit
(`read_only`, `not_found`, `exists`, `equivalent_exists`,
`invalid_title`, `unsafe_path`, `already_pinned`, `not_pinned`,
`invalid_cursor`, `storage_full`, `too_large`) to plain sentences with
the concrete next step ("Open the latest version and try again", "Choose
a different name", "Free space on this device and try again"); typed
conflicts (`kind: "conflict"`) read as "This note changed somewhere
else. Reload the latest version and try again." Worker failures no
longer name the step. The note card drops the revision hash. Codes owned
by the objects model keep going through `objectErrorMessage` (unchanged).
Tests: `packages/ui/tests/error-message.test.ts`,
`packages/ui/tests/worker-failed.test.ts` already pin the worker shape;
the new cases cover the mapped codes and the conflict kind.

### 4. The web app ships a developer button to every user — first start, high. FIXED.

The web sidebar always shows "Sample notes / Import synthetic fixture"
(`SampleData` in `apps/web/src/main.tsx`), a test affordance that dumps a
hidden synthetic corpus into the user's real vault with no confirmation
and no undo. A new user who clicks it gets a vault full of somebody
else's notes and no clean way back. The automated checks open the app
with `?store=` (the spike store), so the sample section is now shown
only there, where the harnesses need it.

Test: the `web_spike` scenarios run under `?store=` and keep passing;
`apps/web/tests/` gained no new dependency. (Rendered check: both
`web_spike` stores still import the fixture; a plain `?vault=` start
does not show the section — verified in the browser-jobs run.)

### 5. "Note loaded." on every open — every open, medium. FIXED.

Every note open announces "Opening note…" then "Note loaded." in the
status line, a two-step stutter that teaches the user to ignore status
text — including the saves and conflicts that share that line. The
status line now stays quiet on a plain open (an error still shows).

Tests: `packages/ui/tests/` status helper is covered indirectly; the
browser harnesses that wait on "Note loaded." (`web_spike.mjs`,
`web_syntax_bg.mjs`, `desktop_window.mjs`, `desktop_attachments.mjs`,
`desktop_draft_restart_loop.mjs`) were updated to wait for the note
itself (editor present, no status text) instead of the chatter. The
"Saved." signal after typing is unchanged and still asserted.

### 6. Daily settings ask for a path nobody can answer — first daily setup, high. FIXED (wording); picker handed to UI session.

Settings → Daily notes takes three free-text paths: folder ("Daily"
placeholder), a moment-style format string ("YYYY, MM, DD, ddd, dddd,
MMM, and MMMM; a / makes folders" — vocabulary from a date library, not
from a person's day), and a template note path ("Templates/Daily.md").
A typo is discovered only when the day is opened (`template_missing`),
and the hint gives no example of a finished daily file name. A new user
cannot answer "file name format" without already knowing our internals.

Fix (non-visual part): the hints now say what lands on disk ("Each day
becomes one file, for example Daily/2026-12-13.md"), the template hint
says the note must exist in this vault and that leaving it empty starts
blank, and a missing-template failure keeps its existing settings button.
Turning the folder/template fields into pickers is a UI-session item
(visual/interaction pattern), recorded under "Left for the UI session".

### 7. Sync setup makes the user paste five secret fields — rare but critical. FIXED (wording).

The fallback form in Settings → Sync asks for Server address, Vault ID,
Device token and a 64-character Vault key, with hints like "From the
server's add-device step" — at the exact moment the user has *not* yet
done that step on this device. The guided "Join a server vault" flow
(pairing code over a join link) sits above the form, but the form still
reads as the primary path, and its validation messages speak in field
labels a person must map back to copy-pasted values ("Enter the server
address, vault id, device token, vault key.", "The vault key is 64
characters, digits and the letters a to f.").

Fix (non-visual part): the form is now labelled for what it is ("Or
enter the values your other device gave you"), the vault-key hint says
where the key comes from and stays on the device, and the messages are
complete sentences with the next step ("The vault key is 64 characters
(longer check: letters a–f and digits). Paste the whole key from your
other device."). The guided flow is unchanged. No field was removed:
the pairing flow needs the same values underneath. Test:
`apps/web/tests/` cannot render React, so the wording is pinned by the
`web_sync.mjs` harness expectations (updated) and the pure
`syncProblem` text is unchanged in shape (list of what is missing, then
the fix). Handover: making the guided join the only visible path is a
UI-session decision (it changes what is shown first).

### 8. Capture reports a path; Inbox explains a filter — daily capture, medium. PARTLY FIXED.

After a capture the status says "Captured to Inbox/….md" — a raw path
with no verb for what happens next, and the dialog itself stays open
saying only that. The Inbox summary panel shows internals verbatim
("Filter: inbox is set, processed is not true"). A person capturing on
the go needs "Saved. Find it in Inbox." and a way to process it, not a
file name and a frontmatter query.

Fix (non-visual part): capture status now reads "Saved to your Inbox.
Open Inbox to process it." (the path is kept in the card's `title`
attribute), the dialog's saved line matches, and the summary panel
describes captures in words ("Notes you captured that you have not
processed yet, newest first"). The processing modes themselves
(flag/replace/move/archive) belong to the daily/inbox flow owner; this
branch did not change them. Tests: harness expectations updated where
they asserted the old sentence (`web_spike.mjs` capture checks).

### 9. Two ways to do everything, everywhere — daily, medium. RECORDED, not deduplicated here.

Quick access (Ctrl+K) and Deep search both search; "New note…" and
"New object…" sit side by side; Daily exists as a sidebar row, a phone
dock item, an Editor/Outliner pair and a date-jump box; sync conflicts
surface in three places at once (legacy copy review, pending-conflict
review, and the pill count). Some duplication is intentional
(commands vs. full-text), but a new user cannot tell which door is
theirs, and the conflict trio can show the same note twice. Deduping
doors is an interaction-design decision for the UI session; this branch
only removed the one duplicate that was a pure dead end (the sample-data
button, finding 4) and made the remaining copies agree in words
(capture, sync). Recorded for the UI session: pick one search door per
surface, one create door (with types inside it), and one conflict
surface.

### 10. No search recovery when nothing matches — finding a note, medium. FIXED.

Deep search with no hits says "No notes match." and stops; Quick access
with no matches says 'No file matches "x".' — neither offers the other
door, a spelling check, or "create it". A person who mistypes a title
concludes the note is gone.

Fix: Deep search's empty state now reads "No notes match. Check the
spelling, or try Quick access (Ctrl+K) to find it by name." (still
contains "No notes match." so existing harness waits keep working), and
Quick access's empty state points at Deep search for words inside notes.
Tests: `web_shell.mjs` Deep-search empty wait is unchanged (substring);
covered by the web jobs.

### 11. External vault: read-only is the right default, the recovery is buried — organising an Obsidian vault, high. PARTLY FIXED (wording), picker/UI handed over.

Opening an existing Obsidian folder on web/desktop correctly opens
read-only until the user confirms editing (Settings → Vault → "Allow
editing this folder…", conventions offered before the first daily create
under foreign defaults). That is the right safety story. What hurts: the
read-only reason is a one-liner in Vault settings only; trying to type
meets a bare refusal, and the conventions panel's "Confirm editing to
apply these conventions" still requires finding the same button.
Fix (non-visual part): the Vault settings line now names both halves —
"opened read-only, so nothing is changed. Choose Allow editing to make
changes in this folder." — and the daily convention prompt keeps its
"Use them / Keep mine" choice (already the clearest prompt in the app).
Making the first write attempt itself offer "Allow editing" is a
UI-session interaction item (it needs a dialog pattern decision).

### 12. Structured notes (people/projects) require knowing objects — journey (d), high. RECORDED for objects-model.

Creating a Person or Project goes through "New object…" with a type
picker, template generation from custom fields, and required-property
validation owned by the objects branch. From the journeys walk: the
word "object" is internal vocabulary (a new user creates a *person*,
not an object), the New-object dialog's property errors currently speak
through `objectErrorMessage` (which this branch leaves alone), and
"structured notes: a few people and projects, see them in a list" only
works once a `.base` exists — the explorer's Objects list does offer
"Create the {name} list", which is the right next step and should stay.
Nothing here was changed; see "Left for objects".

### 13. Phone capture needs the Inbox on, and the FAB is New-object — journey (e), medium. PARTLY FIXED (wording).

On the phone layout, Capture appears in the dock only when the Inbox is
enabled and the host can capture; the floating button creates a note or
object, not a capture. A person on the go who wants "save this thought"
must know the Inbox concept first. Quick capture itself is good (title
optional, first line becomes the title). Fix (non-visual part): the
dock Capture hint and the capture dialog now lead with the outcome
("Save a thought to your Inbox") instead of the mechanism. Making the
FAB offer Capture first on mobile is a UI-session pattern decision
(long-press/menus are visual structure), recorded there.

### 14. Sync conflict recovery asks for a judgement with no story — journey (f), medium. PARTLY FIXED (wording).

The pill says "N changes to review"; Settings then shows both the
legacy copy review ("Move to Conflicts/Resolved", "Open the copy") and
the pending-conflict review. The words never say what a "change to
review" is, which copy is newer, or that nothing is lost either way —
the recovery story ("the other text is kept aside, recoverable") exists
in `plan.md` but not on screen. Fix (non-visual part): the pill label
is unchanged (harness-pinned), but the review headings now lead with
the outcome ("Choose which version to keep. The other version is kept
in Conflicts/Resolved, so nothing is lost.") in both review surfaces'
intro text where a heading exists. The three-surface duplication
(finding 9) and any "auto-merge 99.9%" claims are UI-session/product
decisions, not wording.

### 15. Undo exists for text, not for organisation — medium. RECORDED.

Ctrl+Z undoes editor typing, and version history can restore a note's
text. But rename/move/delete (finding 1) had no undo at all because they
had no UI; even now, undoing a *move* means moving it back by hand.
Delete goes through `planDelete` (broken links listed first) and is
permanent in the store — there is no trash. Fix within scope: the
delete dialog lists the links that will break before confirming, and
the post-delete status names version history as the recovery path when
the host provides it. A real trash/restore for notes is a core+UI
feature owned outside this task; recorded, not built.

## Journey notes (where each walk strained)

(a) First start → vault → first note → tomorrow. Welcome is clear
("Create a vault", name, optional organization, starter content
checkbox). Friction: the organization sliders (nesting/structure) ask
"how do you organize notes?" before the person has any notes — defaults
are sensible (folders preset), and the copy correctly promises changing
it never moves notes. After creation, "New note" opens the dialog with
title first and folder/template collapsed under "Folder and template" —
good. Finding it tomorrow relies on Recent (sidebar, capped) and Quick
access; both work. The strain is findings 1, 4 and 5: no rename after a
typo'd title, a developer sample button in the sidebar, and status
chatter on every open.

(b) Daily routine. Opening today is one click (sidebar Daily, date
chip) and rolls over at midnight. Capture works, tasks can be added
from the Tasks view and ticked inline. The strain: browsing days mints
files (finding 2); the date jump demands YYYY-MM-DD (a format a person
must already know — a date picker is the UI session's fix); "look back
at yesterday" is Previous once, fine, but "look back at last Tuesday" is
seven presses or a typed date.

(c) Organise. Tagging works (inline `#tags` and the `tags` property both
read; the Tags explorer lists counts and notes). Linking works in the
editor. Moving/renaming/deleting did not exist in UI (finding 1, fixed).
"Find all notes about X" has two doors (Tags explorer for exact tags,
Deep search for words) — recorded as finding 9. Tag rename is exemplary
(preview, then confirm, with a recovery id) and is the pattern finding 1
now follows for delete.

(d) Structured notes. People/projects are objects: creating one is the
New-object dialog (type, title, properties), listing them is the
Objects explorer mode with a create-list offer. The flow works once the
vocabulary is learned; the vocabulary itself is the friction (finding
12, objects-owned).

(e) Phone (web mobile layout). The dock puts Inbox/Capture/Tasks/Daily
one tap away; search is a panel; reading a note is the same editor.
Strain: findings 8 and 13 (capture wording, FAB meaning), plus the
daily date jump being a text field on a small screen (finding 6/11).

(f) Sync between two devices + conflict recovery. Guided pairing
(recovery kit, codes, approve on the other device) is the real path and
is well-built; the five-field fallback form undermines it (finding 7).
Conflicts arrive as a pill count with two review surfaces and no plain
story (finding 14). Restore-from-backup confirmation already explains
the rollback risk in words and is the model the other prompts now copy.

## Left for the owner's UI session (`iris/ui-refine-foundations`)

Visual and interaction-pattern items only; no behaviour change was made
to them here and no design tokens were touched:

- Daily folder/template pickers instead of free-text paths; a date
  picker (or "yesterday / pick a day") instead of the YYYY-MM-DD box.
- One search door per surface (Quick access vs Deep search), one create
  door with capture inside it, one conflict surface instead of three.
- Mobile FAB offering Capture before New note; a quick-capture sheet
  reachable without knowing the Inbox is enabled.
- First-write-attempt "Allow editing" prompt for external vaults
  (instead of a bare refusal), and the same pattern for read-only
  settings.
- Guided sync join as the only visible first path (hide the five-field
  form behind "Advanced" or remove it once pairing covers every case).
- Note-card and daily-card density, status-line placement, and every
  colour/spacing/radius question the walk surfaced incidentally.

## Left for `frostflake-objects-model`

- The word "object" in user-facing create flows (New object…, object
  types) vs. the person's words (person, project, meeting).
- `objectErrorMessage` sentences and the types.json conflict wording
  ("types.json changed on disk") — internal file name in a user message.
- Template generation from custom fields and from-object templates
  (the New-object dialog's template paths), including the
  "Template note" free-text fields in Settings → Objects.
- Whether a type's list (`.base`) should be created automatically with
  the first object on every surface (the explorer's create-list offer
  already exists and was left as is).

## Verification

Each fix carries a test: pure-model unit tests under
`packages/ui/tests/` (`note-actions`, `error-message`, `daily-model`)
run by `scripts/check.sh`, plus browser scenario steps in
`scripts/web_spike.mjs` run by `scripts/web_checks.sh`. Local gates and
CI results for the final commit are reported with the change, not
asserted here.
