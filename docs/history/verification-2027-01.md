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
- Unit tests: 2,306 pass.
- `block_writer_property.mjs`: 15,211 random edits read back as edited.
- Not run: the user's laptop, a real phone, Firefox and Safari.
