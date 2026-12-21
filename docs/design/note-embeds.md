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
| Image | the image | large over the note, arrows go through the note's images | Enlarge, Open file | Small, Medium, Full width, Original size, Open file, open elsewhere, Show as a link |
| PDF | name, "2 of 12", the page | the page large | page steps, Enlarge | Open file, open elsewhere, Show as a link |
| Sound | one row with play and position | plays | | Speed, Open file, open elsewhere, Show as a link |
| Video | the player | plays | Open file | sizes as an image, Speed |
| Other file | tag, name, size | the name opens it | open elsewhere | Open file, Show as a link |
| Missing file | says so in words | | Edit link | |
| Note, Base | thin line and name; a long note starts folded | the name opens it | | |

**Markdown table.** Tab goes to the next cell and from the last one into a new
row, as Enter already did. The handle above a column and beside a row moves it
by dragging and opens the menu by a click; a right click, or Shift+F10 in a
cell, opens the same entries for the row and the column. Rows and columns are
deleted only from the menu. The + strips add at the end. Words are not broken
to fit: a wide table scrolls sideways under a fading edge. On touch, Row,
Column, Grid and Formula stand above the keyboard while a cell is edited.

**CSV.** One edit writes one cell, with the Grid's own write. Ctrl/Cmd+Z on a
cell takes back the last cell written there. Over 200 rows, the rest is in the
Grid.

**Width.** The grip on the right edge writes the width once, when it is let go;
a double-click removes it. Only that embed's own text changes.

**PDF.** Drawn by the app's own reader (pdf.js, loaded with the first PDF that
comes near), so it looks the same in every browser. `#page=3` starts there.

## Limits

- `![[file.png|words|300]]` is not read as an embed by the vendored parser (one
  `|` only; see `embed_parts_with_a_label_and_a_size` in
  `crates/pkm-syntax/src/unit.rs`). So an image with its own words in that form
  offers no size, rather than losing the words or the picture. `![words](file.png)`
  has room for both.
- "Show as a link" is taken back with Undo or in the source.
- No alignment or text wrapping around images: Markdown has no form for it.

## Evidence

`scripts/web_embeds_look_probe.mjs` (in `scripts/web_checks.sh`) goes through all
of this on a desktop and a phone, light and dark, and checks every write byte
for byte. Before and after: `docs/testing/note-embeds/`.
