# Check results, January 2027

One entry per check; the latest result is in [verification](../verification.md).

## January 1, 2027: links to a notebook or to one note

Branch `claude/lucid-archimedes-igg1vg`. Synthetic vaults only, one machine.

- `cargo test -p pkm-mesh --test link` (21 tests, the device's own code): a guest
  of one note asks for other files by name, in lists, reads and changes, and
  gets what a file that does not exist gives; only reading; the time of the link
  and of the grant; the end for all who came; a renamed, deleted, brought back and
  replaced note; a link written by the guest; 20 wrong passwords, tries broken
  off and many at once; what is sent and kept gives nothing to guess with; a
  removed device's links; a knock at the wrong device; a crowd.
- `crates/pkm-mesh-iroh/tests/service.rs`: a link to a note opens it on any
  device, over a real relay on this machine, until it is ended.
- `web_private_session.mjs`, new parts `link`, `linkwho`, `linkwrite` and
  `linkphone`: from the note's menu to "End now"; requests sent past the page;
  the secret is in no request, log, error or address after the page opened, and
  in no storage or file of the browser's profile; the older parts as before.
- `share-files.test.ts` (what a note leads to, over the built core),
  `link-address.test.ts`, `share-copy.test.ts`, `guest-store.test.ts`.
- Found on the way and fixed: a picture written as `![](Files/a.png)` did not come
  along with its note, as only `![[a.png]]` did (`share-files.test.ts`).
- Not run: two real networks, a real phone, Firefox and Safari, the links in the
  real desktop window (its code compiles and passes the type checks).

## Sync with the Android app closed (January 1, 2027)

Branch `claude/practical-goodall-rjpk51`. Synthetic vaults only. The Rust tests ran
directly in a session container, without `scripts/run_heavy.sh` (no systemd there);
the emulator ran in the CI job `background-sync`.

- `cargo test --lib -- background_sync vault_rename vault_trash sync_setup`: 23 passed.
  `a_notebook_let_go_a_moment_late_syncs_at_once` fails without the retry.
- `packages/ui/tests/phone-notices.test.ts`: a look at the permission does not answer
  for the user.
- `scripts/android_background_sync.sh` (Android 15, one computer as the other device):
  every part passed. On and off in the settings; a note with the app closed; pause and
  resume; killed four times in the middle of a sync; turns between the app and the
  service; a renamed notebook; only on Wi-Fi and only while charging; a restart of the
  phone; 16 minutes idle and 16 in Doze. The numbers are in
  [background sync](../background-sync.md#measured).
- That run printed 0 seconds awake, because the script read the wrong column. The
  numbers in the docs (1.8 and 7.5 seconds) come from the raw data the run saved, and
  the script now reads the right column and fails when it finds none.
- Errors found on the way: the notification was missing when the permission was asked
  for (a question from the reminders answered for the user), and a notebook let go a
  moment late was not synced until the next visit.
- Not run: a real phone, the way through a relay, Google Play's review.

## January 1, 2027: long notes, runs of edits, the Flake

Branch `claude/affectionate-thompson-27plzq`. Synthetic notes, Chromium, session
container without a graphics card. Times and causes:
[perf record](../perf/2027-01-01-long-notes-edits-graph.md).

- `web_long_note_speed_probe.mjs`: 300 and 6,000 lines, top, middle and end. Fails
  on the code before (a click took 94 ms, the limit is 70).
- `web_far_blocks_probe.mjs`, desktop and phone: every block where it is with all
  of them drawn, the same height while scrolled, every other byte kept while
  typing, splitting and joining, Ctrl+Home and End, Select all, PageDown,
  ArrowDown, another width and another space between blocks.
- `web_many_edits_probe.mjs`: 30 edits in the chat with Undo for each back to the
  first byte, 30 by another program, and 30 while one types. Fails on the code
  before (the file list was read 180 times in 11 s).
- Its part `ahead`: another program changes the note each time the app wants to save.
  Before, the save gave up after nine tries and put the typed text aside ("Your text
  was not saved"), on `main` too; now it waits for the run and saves.
- `web_graph_speed_probe.mjs`, and the large graph, look, panel and motion probes.
- A review of the paths that write found two faults of this branch, both fixed
  with a test that fails without the fix: a table cell could read new bytes at old
  places right after a save (found in the table on its own; not reached in the app,
  also not at 6x with 1,400 blocks), and a worker that could not load the core kept
  a long note from being saved and opened.
- `web_table_after_typing_probe.mjs`: cells opened at every turn of the page while
  a save lands hold their own text, and a letter in one changes only that cell.
- Every element of a note with all kinds of blocks, next to each other in every
  order, stands where it does on `main`: four layouts, 11,000 elements each.
- `web_spike.mjs` failed at random, on `main` too: the mark on a heading that a link
  led to was gone after 5 ms, with the next drawing of the note. It now stays its
  1.6 s, and the check looks again after 0.4 s.
- Unit tests: 2310 pass.
- `block_writer_property.mjs`: 15,211 random edits read back as edited.
- Not run: the user's laptop, a real phone, Firefox and Safari.

## Recording sound (January 1, 2027)

Branch `claude/practical-goodall-rjpk51-audio`. Run directly in a session
container, without `scripts/run_heavy.sh` (no systemd there). Synthetic vaults only.

- `web_recording_probe.mjs` (Chromium with its made-up microphone): from the slash
  menu and the phone's + menu into the note, light and dark; the place while the
  note is written in and left; quick capture and the Inbox's own button on
  desktop and phone; the bar in view in the Inbox, Tasks, Daily, files, Trash and other
  notes, while it goes on; New; cancel; a
  tab that ends without warning, whose recording is offered and saved afterwards;
  no microphone; a refused one. No question for the microphone before a recording
  starts.
- `desktop_recording.mjs` (the real Linux window, a PulseAudio server of its own
  whose microphone plays a tone): time, level, pause, stop, the file plays; killed
  after 6 seconds, 5.7 seconds were saved at the next start; the sound server ended
  while it recorded, and what there was, was saved; without a microphone it says so
  and leaves nothing. Found by it: WebKitGTK took half of all opened Ogg files for
  ones of no length, in the player that was there before too; fixed.
- Rust tests of `recordings.rs` and `microphone.rs`: a full disk, two windows, a cut
  file, another vault, a deleted vault. Unit tests of the Ogg writer with a real
  recording of Chromium; `ffprobe` and `ffmpeg` read whole and cut-off files.
- `android_recording.mjs` (the emulator in CI, whose microphone is made up too): the
  question for the microphone only when a recording starts; refused, paused, in the
  background, in a note and in quick capture; killed after 7 seconds in a note, 6.8
  to 7.0 seconds were saved. `android_capture_test.sh` passes too.
- `web_left_panel_probe.mjs`: the New menu stays over the headings below it. Found by
  `desktop_recording.mjs`: since the headings stop at the edge of the list, "Recent"
  covered a part of the menu. It fails without the fix.
- Not run: a real phone, Windows, Safari, Firefox, a built AppImage or Flatpak.

## January 1, 2027: new tasks as objects while one types on

Synthetic notes, Chromium. `web_new_tasks_probe.mjs` failed in 12 of 36 runs, on
`main` before this too. Three causes, each with a test that fails without its fix:

- A save in the middle of turning a task into an object ended it ("The note changed
  in the meantime"). It now starts anew from the task as it is (`task-actions.test.ts`).
- Each drawing of the editor forgot for a moment that new tasks become objects, so a
  line left just then stayed a line.
- When the link took the place of the task while lines below were not saved yet, those
  lines moved above it, and what was typed next was put behind the banner instead of in
  the note (`block-model.test.ts`, "what is written below a block stays below" in
  `web_note_editor_probe.mjs`).

Afterwards: 480 notes with two tasks each, typed without a pause: all objects, every
letter kept. `web_daily_probe.mjs` counted a picture in sight that got its height late
as a jump; it now allows what grew in sight, and still fails when the page does not
hold what is read.

## January 1, 2027: a press while a file is still being opened

`desktop_recording.mjs` failed once on `main`: a press on a note did nothing, because
the file before it was still being opened, and the whole list was switched off
meanwhile. Very likely this was also the drawing that did not open after a click
(`desktop_window.mjs`, the same day). Now another file or view can be asked for at any
time, and the last one asked for is shown; while something is moved, made or brought
back, the list is still switched off. `web_tab_bin_probe.mjs`, part `slow`, fails
without the fix. `web_vault_page_probe.mjs` pressed on a page that was just drawing
itself anew; it now presses again, and its page keeps what it said (32 runs).
`web_close_flush.mjs` failed in 5 of 48 runs because it read the page at the moment the
file was right; the sentence was on the page at most 42 ms later, in 48 of 48 runs.

## January 2, 2027: picture cards of Hearth, and links in tasks

`web_hearth_showcase_probe.mjs` uses Snowflake, Valley, Constellation, Snow globe and
Breathe as a first-time user: library, search, adding, pressing, the keyboard. Desktop
1440×1180 and phone 412×915, light and dark, an empty vault, a small one and one of
10,000 notes; four card sizes in both themes. No permission question, no request to
another machine, every note the same until a press, and Undo of a completed task puts
every byte back. Out of view, in a hidden window and with another window active nothing
moves; in a hidden window the page does not change for 4 seconds. With reduced motion
no movement is made.

Found on the way: a size in parts of the height was 0 in Chromium until the picture had a
basis of 0; falling snow took the presses meant for the windows; the two cards that listen
for a hidden window stopped with an error when they were told. The probe or a unit test
fails without each fix.

Movement, `--measure`, processor 4 times slower, no graphics card: desktop with all five
cards 59.7 pictures a second, 95% within 16.8 ms, worst 50 ms, no long task; each card
alone on a phone 59.8 to 60.2, worst 33 ms. Script 12 to 18 ms and style 145 to 394 ms of
each second, no layout.

With 10,000 notes in the browser each card was there 1 to 3 seconds after it was added; a
query of tasks alone takes about 2 seconds there, as for the Tasks card.

Links in tasks: the Tasks card showed `[[Note]]` as it is written. `task-links.test.ts`
runs over the real core: names instead of brackets, a press opens the note, the token
reads nothing and ends with its permission, a note that is not there says so. Saved cards
of the version before show the new one.

## January 2, 2027: what a day of use found in beta 0.1.3788

Synthetic notes, Chromium unless it says otherwise, desktop and phone.

- Two crashes of the Linux app, both found in its journal, with their input as a test:
  a label of two lines in a diagram (`any_operation.rs`), a search in a table row of
  one cell. A fault in a command now ends that command only.
- A chat whose last answer was cut off in a tool call was refused with "400" from then
  on (`wholeTurns`). Chats are kept in IndexedDB, no longer in the 5 MB of localStorage.
- Flake on the graphics card shows the picture the page paints
  (`web_graph_card_probe.mjs`: 1 of 255 apart), and the page takes over when the card
  goes away. Canvas in the real app, a window of 2880x1768 on an AMD card: no pause
  over 25 ms between the notches of a wheel, 19 in two gestures before
  ([numbers](../perf/2027-01-02-canvas-and-flake.md)).
- A file and its File object: to the trash and back in both directions, one file shown
  by two objects, a name a link cannot hold, a file ahead of its object in sync
  (`file-pairs.test.ts` with the real core; `object_notebook.rs`).
- A block's handle stays there on a slow way to it, over the gap and down the margin;
  columns and views of a base and the columns of a board are dragged into order and
  Undo brings them back (`web_note_editor_probe.mjs`, `web_bases.mjs`).
- Not tested: "Show in folder" in an installed Flatpak.

## January 2, 2027: widgets on Android's home screen

Branch `claude/vibrant-bardeen-x0ijyb`. Synthetic notes only. `scripts/android_widgets.sh`
in the `widgets` job (run 53314521539, all 13 steps): the widgets are added from Pixel
Launcher's own list as a user does it, on Android 15, 412 dp wide.

- Two Tasks widgets side by side with their own list, theme, background and text size;
  the setup again with a long press; one row high and tall.
- A tick with the app's process ended changes only its line, and taking it back gives every
  byte back. A plain checkbox in a note changes one character. A box whose line changed
  meanwhile is not ticked; the widget says so and shows the line as it is.
- + on Today's note saves a line to it, which then shows; a tap opens the note; shortcuts
  open theirs.
- After a restart of the phone the widgets are there and tick. With the notebook's folder
  gone none of its words are left on the home screen; with it back the tasks are.
- From beta 0.1.3788 with Tasks and Quick capture placed: same widget before and after,
  and a tick works. Both packages signed with a key made for the run.
- Found by it and fixed: with one row's height under the title, the other tasks were
  dropped without being counted, and with groups the task itself was cut off.
- Rust: `task_widget_tests.rs`, `captures_tests.rs`. Words, icons, colours, groups and
  filters are held to the app's by `widget-words.test.ts` and `widget-parity.test.ts`.
- Not run: a real phone, other launchers, adding from the app's Settings, a phone on its
  side, photos to today's note from a real camera. A session container has no heavy-job
  slots, so the local builds ran without `run_heavy.sh`.

Looked at: [setup](../testing/android-widgets-2027-01-02/setup.jpg),
[tasks](../testing/android-widgets-2027-01-02/tasks.jpg),
[notes](../testing/android-widgets-2027-01-02/notes.jpg),
[sizes](../testing/android-widgets-2027-01-02/sizes.jpg),
[light and dark](../testing/android-widgets-2027-01-02/light-dark.jpg),
[update, restart, no notebook](../testing/android-widgets-2027-01-02/update.jpg).
