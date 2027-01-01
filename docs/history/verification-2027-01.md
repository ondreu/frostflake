# Verification, January 2027

## January 1: long notes, runs of edits, the Flake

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
