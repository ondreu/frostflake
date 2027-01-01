# Long notes, runs of edits, and the Flake (January 1, 2027)

Measured in a session container with 4 cores and no graphics card, in the
preinstalled Chromium, on synthetic notes. "4x" is the browser's own slowing of
the page's thread. Times of a key or a click run from the press to the picture.
They vary by about a fifth from run to run.

## Long notes

`scripts/web_long_note_speed_probe.mjs`: a note of 6,000 lines with all kinds of
Markdown, edited in the middle. Middle value, ms.

| | before | now | a note of 300 lines | before, 4x | now, 4x | 95% now, 4x |
|---|---|---|---|---|---|---|
| click | 94 | 18 | 14 | 444 | 108 | 136 |
| letter | 238 | 18 | 15 | 749 | 101 | 255 |
| select | 67 | 14 | 11 | 551 | 56 | 129 |
| delete selected | 437 | 25 | 10 | 623 | 92 | 92 |
| backspace | 313 | 18 | 15 | 699 | 122 | 175 |
| enter | 575 | 47 | 16 | 1,729 | 247 | 323 |
| join | 358 | 48 | 14 | 1,595 | 273 | 286 |

### Cause

1. **Every letter went through the whole note.** All decorations were made anew,
   and every block was read again for its menu.
2. **Styles that look at a block's neighbours** (`.unit + .unit`) or at what is
   in something (`:has()` on the pane around the note) had Chromium work out the
   style of the note again with each block that came or went: about 97 ms for one
   block. Once a browser has looked in an element for `:has()` it goes on doing
   so, also when the rule no longer applies. That is why the page of a note is
   now drawn with `data-text` instead of getting it a moment later.
3. **The browser itself** goes through everything that can be edited with each
   letter: about 40 ms in a plain page with the same text and none of our code.
4. **What is beside the text** (the toolbar, the margins) was drawn before the
   letter.

### Now

- Only the blocks that changed are read and decorated again
  (`block-decorations.ts`); the space above a block is a class.
- Blocks more than a window's height away are marked `far` and left out by the
  browser (`content-visibility: auto`), each with the height and margins it had
  (`far-blocks.ts`). Notes under 150 blocks are as before. Find in page, Select
  all and screen readers still reach them.
- The toolbar follows right after the picture with the letter in it.
- The draft is still written with every letter, and holds what a save would write.

### Left

Enter and joining two blocks are over 100 ms at 4x. Most of that is the browser
working out the style of the new block, and the editor asking where the caret is
before the picture.

## Many edits in a row

`scripts/web_many_edits_probe.mjs`: 30 edits in an open note of 1,500 lines, in a
vault of 400 notes. Each edit stays a step of its own in Undo.

| | pictures a second | time in gaps over 50 ms | longest gap | file list read |
|---|---|---|---|---|
| another program, before | 48 | 13 % | 150 ms | 180 times |
| another program, now | 60 | 0 % | 17 ms | 30 times |
| the same while one types, now | 60 | 0 % | 17 ms | 36 times |
| the app's own chat, now | 59 | 1 % | 300 ms | 90 times |

With 12 edits at 4x before, the chat had 73 % of the time in gaps over 50 ms and a
longest one of 717 ms.

What follows a change (lists, tasks, views, the open note) ran once per edit, and
now once for all that came meanwhile, at most once a second; the open note is
read one read at a time, and always once more after the last change
(`burst.ts`). Tables and callouts were taken down and built again with each edit,
and are now kept.

At 4x the chat still has one gap of 2.3–2.6 s. It is a single garbage collection
of a heap under 100 MB, and is not there without the slowing (longest gap 267–300 ms).

## Flake

Time between two pictures while something moves, middle value, ms (17 is 60 a second).

| | 1,000 before | now | 10,000 before | now | 50,000 before | now |
|---|---|---|---|---|---|---|
| settling | 50 | 17 | 33 | 17 | 183 | 17 |
| pan | 17 | 17 | 33 | 17 | 150 | 17 |
| zoom | 17 | 17 | 33 | 17 | 150 | 17 |
| hover | 17 | 17 | 17 | 17 | 50 | 17 |
| drag a note | 33 | 17 | 17 | 17 | 167 | 17 |
| settling, 4x | 217 | 50 | 167 | – | 933 | 33 |
| pan, 4x | 100 | 17 | 150 | – | – | 17 |
| zoom, 4x | 100 | 67 | 133 | – | – | 50 |
| drag, 4x | 150 | 33 | 67 | – | 817 | 17 |

"–" was not measured. Each picture drew every note and link on the page's thread,
and moved an element for each of the first 200 notes. With more than 200 notes a
worker now paints the graph, a move shifts the painted picture, and the elements
follow once it stands still. `scripts/web_graph_speed_probe.mjs` counts what is
drawn per picture, as times vary.

## The desktop app

Not solved. The user's recording (WebKitGTK 2.54.4, Wayland, 120 Hz, AMD Renoir,
Flatpak):

- The page makes 125 frames a second; the window gets a picture every 16–17 ms.
- The renderer is the graphics card, and WebKitGTK's limit of 60 is already off.

So pictures are lost between the page and the window. With a clock of 120 Hz put
in place of the container's 60, a plain page in the same webview got 110 pictures
a second, so nothing in WebKitGTK or GTK holds it at 60 as such: a picture that
takes longer than 8.3 ms comes one later.

| The real app, side panel, software drawing | ms between pictures |
|---|---|
| as it is | 31 |
| without rounded corners | 26 |
| without the note | 21 |
| without shadows | 29 |
| drawing only what changed (`UseDamagingInformationForCompositing`) | 35, and 34 without it |

Software drawing says little about a graphics card. `FROSTFLAKE_DRAW_ONLY_CHANGES=1`
starts the app with that last setting, and a recording says so: two recordings on
the laptop, with and without it, decide.
