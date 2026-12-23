# Tables, images, files and embeds in a note

Agreed with the user on December 21, 2026 (variant A everywhere). It covers how
these look and work inside a note. The Grid, Settings and file formats do not
change: every write goes through the path it used before.

## Rules for all of them

- At rest only the content shows: no frame around it, no buttons.
- A click does the commonest thing: a picture enlarges, a cell is edited, a
  sound plays.
- One small bar at the top right comes with the pointer or the keyboard. Its
  three dots are always last. On touch only the dots show, always.
- One menu component (`pop-menu.tsx`). On a phone it is a bottom sheet.
- Read-only vaults keep viewing and lose grips, handles, + strips and every
  menu entry that writes.

## Each kind

| | At rest | Click | Bar | Dots |
| --- | --- | --- | --- | --- |
| Markdown table | the table | edits the cell | Grid | Add formula |
| CSV file or block | name, row count, first ten rows, "Show all" | edits the cell; a formula opens the Grid | Grid | Open file, open elsewhere; block: Convert back to Markdown table |
| Image | the image | the file's own tab, arrows go through the note's images | View larger, Annotate | Small, Medium, Full width, Original size, Open file, open elsewhere, Show as a link |
| PDF | name, "2 of 12", the page | the file's own tab at that page | page steps, View larger, Annotate | Open file, open elsewhere, Show as a link |
| Sound | one row with play and position | plays | | Speed, Open file, open elsewhere, Show as a link |
| Video | the player | plays | Open file | sizes as an image, Speed |
| Other file | tag, name, size | the name opens it | open elsewhere | Open file, Show as a link |
| Missing file | says so in words | | Edit link | |
| Note, Base | thin line and name; a long note starts folded | the name opens it | | |

**Link, content, card** (asked for on December 23; the card's syntax is a proposal of that change). Every embed's dots, and the menu of
every wiki link (right click, long press), offer the other two forms:

| | Written as |
| --- | --- |
| Link | `[[Note]]`, `[[Note\|words]]` |
| Content | `![[Note]]` |
| Card | `![[Note\|card]]`, `![[Note\|card: words]]` |

A card shows the name and the first words. Other apps read the part after `|`
as the embed's words and show the note's content. Only that link's own text
changes.

**Markdown table.** Tab goes to the next cell and from the last one into a new
row, as Enter already did. The handle above a column and beside a row moves it
by dragging and opens the menu by a click; a right click, or Shift+F10 in a
cell, opens the same entries for the row and the column. Rows and columns are
deleted only from the menu. The + strips add at the end. Words are not broken
to fit: a wide table scrolls sideways under a fading edge. On touch, Row,
Column, Grid and Formula stand above the keyboard while a cell is edited.

**CSV.** One edit writes one cell, checked against the file (`cell-write.ts`,
which the Grid uses too). Ctrl/Cmd+Z on a cell takes back the last cell written
there. Over 200 rows, the rest is in the Grid.

- When the file changed meanwhile, the block is looked up by its content and the
  cell by its value and its row. If either is not certain, nothing is written
  and the table says so. The same holds for taking a cell back.
- After a failed write the cell shows what the file holds. The table names the
  cell and what was typed until that cell is saved or the message is dismissed;
  saving another cell does not hide it.

**Callouts and cells.** Images and files in a callout (also one inside another)
and in a Markdown table's cell have the same grip, bar and menu. In a cell the
embed's own `|` is written `\|`, so the cell stays one cell.

**Width.** The grip on the right edge writes the width once, when it is let go;
a double-click removes it. Only that embed's own text changes. Typed text is
saved first and the embed is looked up after that; if it is not surely there,
nothing is written. An escaped `\|` outside a table belongs to the words.

**PDF.** Drawn by the app's own reader (pdf.js, loaded with the first PDF that
comes near), so it looks the same in every browser. `#page=3` starts there.

## Limits

- `![[file.png|words|300]]` is not read as an embed by the vendored parser (one
  `|` only; see `embed_parts_with_a_label_and_a_size` in
  `crates/pkm-syntax/src/unit.rs`). So an image with its own words in that form
  offers no size, rather than losing the words or the picture. `![words](file.png)`
  has room for both.
- A size does not survive becoming a link or a card.
- A picture written `![words](a.png)` can become a link, but not go back or
  become a card from there; Undo takes it back.
- No alignment or text wrapping around images: Markdown has no form for it.

- The link index still reads `![[file.png\|300]]` in a cell as a link to
  `file.png\`, so the side panel lists it as missing. The picture itself shows.
- `![words\|300](file.png)` outside a table is drawn 300 px wide, because the
  parser hands over the words without the backslash; a change keeps it as words.

## Evidence

`scripts/web_embeds_look_probe.mjs` (in `scripts/web_checks.sh`) goes through all
of this on a desktop and a phone, light and dark, and checks every write byte
for byte. Before and after: `docs/testing/note-embeds/`.
