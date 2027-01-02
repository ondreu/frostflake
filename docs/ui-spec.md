# UI spec

Design-first rule (author, December 11): define the intended interaction before adapting existing functionality. Approved design changes may reshape behavior; update this document when they do. Preserve format compatibility, local-first operation, data integrity, permissions and recovery. See [UI workflow](design/WORKFLOW.md).

The author-approved V9 design kit in `docs/design/README.md` governs visual and interaction design; the December 10 UI review records approved behavior. Use shared semantic Glacier tokens, 8px gaps, both density modes, and inspect actual desktop and phone screens in both themes before merging. Use stable i18n keys with English defaults; translate other locales before release, preferably through a low-cost subagent.

What every view and control of the UI does. The [approved design kit](design/README.md) governs visuals; this specification and the December 10 review govern behavior.

Every view is a view over plain files. Nothing a view shows lives only in the
app: tasks are Markdown checkboxes, the inbox and object views are bases,
daily notes are notes, canvases are JSON Canvas files. A vault opened in
Obsidian keeps working.

## Design principle: clear by design (user, December 10)

Frostflake is for everyday users as much as for power users. The first APK
felt like a typical self-hosted, developer-focused app: rough, and you have
to work things out yourself. Everything must be clear and easy, and that
comes from the design, not from explanatory text everywhere:

- Sensible defaults that work without setup; settings only refine them.
- One obvious next step on each screen; secondary options stay out of the way.
- Labels in plain words, never internal names, paths, variables or error
  codes (no "configure PKM_BATCH_STATE"); a problem says what happened and
  offers the fix as a button.
- Pick from what exists (notes, folders, fields, templates) instead of typing
  paths; create in place what does not exist yet.
- Help text only where a choice has consequences that design alone cannot show.
- Power features (MCP, sync internals, patterns) stay available but behind
  an Advanced section or a second step.
- The same ease holds in vaults that do not follow our layout (an existing
  Obsidian or plain Markdown vault; see Vault kinds). The app adapts to the
  vault, never the other way round: it detects what is there (the daily notes
  folder and date format, templates, property names and types, task format,
  bases) and offers it as the choice, so turning a feature on is one
  confirmation, not a configuration. The vault is edited only after the user
  confirms editing, in its own structure; nothing is created or rewritten without the
  user asking, a feature that cannot work with the vault says why in plain words,
  and the rest of the app keeps working.

## Vault kinds

| Kind | What the app adds |
| --- | --- |
| Frostflake vault (created by the app) | Inbox, Tasks, Daily, and object types, configured in Settings; their bases and templates are files in the vault. |
| Other people's vaults (opened, Obsidian or plain Markdown) | The first time a folder is opened the app asks once: read and edit, or only read (user decision, December 24); the answer is kept, and only reading can be changed to editing in Settings. When editing, notes are edited in place following the vault's own structure, never ours (user decision, December 10). Features adapt as far as the vault allows: the file explorer and tags work as is; object types are detected from the vault's folders, templates and properties where possible, otherwise the app asks or skips them, and then the sidebar shows all of the vault's bases and New object creates a note from a template the user picks. Tasks and Daily are offered from the conventions the app detects (folder, date format, task format), turned on with one confirmation. |

## Desktop shell

Four separate rounded panels with 8px gaps and a minimal draggable title strip: sidebar, document (with
tabs), context, and the agent dock under the context panel.

- **Side panels** open and close in one movement: the column and its content
  together, and at once when the system or Settings asks for less motion.
  The page has its new width at once and its lines are broken once; only
  pictures move. An edge in the hand moves the same way, and the page takes its
  width when it is let go. This holds for everything that moves: `transform` and
  `opacity`, never a size, and nothing behind it is blurred
  ([measured](perf/2026-12-31-movements.md)).
- **The start.** Every platform opens the last vault. "Welcome screen" in the
  vault switcher leads to the welcome screen (`?welcome=1` on the web).
- **Focus rings** show the keyboard's place, never the mouse's or a finger's.
  `focus-rings.css` holds their one look; no other sheet draws one. Where a
  scrolling box would cut a ring, it is drawn inside the control. A field to
  write in marks its border instead, a menu row lights up, and the text of a
  note shows only its caret. `scripts/web_focus_rings.mjs` checks it.
- **Dropdowns** are native controls with a list in the theme's colours
  (`themed-lists.ts`), a bottom sheet on the phone. A new `<select>` or
  `<datalist>` gets it without any code.

### Menus of the right button and of a long press

One menu, `context-menu.tsx`; what it lists comes from what is under the
pointer, and only what works there is listed. Nothing is greyed out.

| Place | Entries |
| --- | --- |
| Text | Undo, Redo, Cut, Copy, Paste, Select all, as far as each applies; in a note also the formatting of the selected text |
| Link | Open, Open in side panel (also Ctrl and a click), Copy; how the link is shown (link, content, card) |
| Image or embed | Copy image, and what its own bar offers |
| Table | The table's own menu |
| File or folder in the Explorer | Open, Rename, Copy path, Delete. Rename is there for notes, tables, bases, canvases and drawings; Delete for files the app can read as text |
| Tab | Close, Close others, Close to the right, Copy path, Reveal, Rename, Delete |
| Empty place | New, Today's note, Find in note, Search the vault, Settings |

A part with a menu of its own registers it in `menu-targets.ts` or answers the
event itself (the canvas, tasks).

Every menu looks the same: one block at the end of `workspace.css` styles the
box, the rows, the dividers and what deletes (red words and icon, in the class
`danger`) for all of them. A new menu adds its class there and no look of its
own.

### Renaming a vault

"Rename…" in a vault's menu on the welcome screen and in Settings → Vault, where
the open vault also gets its icon (`.frostflake/vault.json`), show one form (`vault-rename.tsx`). On a computer and in a
folder of the phone the folder gets the name too (`vault_rename.rs`): the vault
is closed, its folder renamed, the list saved, and what the app keeps by the
folder's place goes with it (drafts, backup settings, agents, profile). It is
refused when something of that name is beside it, when another program syncs the
vault, or when the folder is in another vault or holds one; nothing has changed
then. Programs that were connected with the folder's path are connected anew.
In a browser only the name in the list changes.

### Sidebar

| Control | Function |
| --- | --- |
| Vault switcher (mark, name, kind) | Switch or add vaults, or rename the open one (below); the second line says local, synced, or read-only. |
| Collapse | Sidebar becomes a rail of icons. |
| **New object** | Create a note from a template. In a vault without object types it creates a plain note. The arrow beside it lists the object types (Settings → Objects). In an object notebook the one **New** button opens a list of types, each with a line about what it holds, then a table, a drawing, a canvas and **New type**. |
| Home button (Hearth / Quick access) | Exactly one button beside Search, chosen in Settings → Workspace: Hearth by default, or Quick access when selected. It opens that home; the other is not offered as a second shortcut. Quick access itself holds recent notes and a searchable file and command list, and Ctrl/⌘ K still opens its command palette from any workspace. |
| Search (magnifier) | Opens Deep search ("Search" below). |
| Inbox | The inbox base (below), with the unprocessed count. Hidden when the inbox is off. |
| Tasks | The tasks view, with the open count. |
| Daily | Today's daily note; its title says the date. |
| Pinned | Pinned notes, shown once there is one, each with the icon and colour of its object; stored in the vault (`.frostflake/` settings) so they sync. |
| Explorer: Files / Objects / Tags | Files is the folder tree: a file stands under the icons of the folders beside it, one step in for each folder it is in. One New control on the heading's line makes things and imports a folder. Objects lists object types, each opening its base. Tags is the nested tag tree; a tag opens the list of its notes. Bases are also ordinary files in the tree, so Obsidian sees them. |
| Graph | Opens the graph view in a tab. |
| Settings | Appearance contains theme and density. The sync sign (an icon, its colour and at most one word) stands beside the settings. |

### Document panel

- **Tabs.** Notes, canvases, bases, the graph, tasks, settings, and the
  agent chat open as tabs. Open tabs are per device.
- **Editor toolbar** (notes; user, December 22): calm, one row, nothing in it
  moves with the caret. Everything that dresses words is on it: bold, italic,
  strikethrough, highlight, inline code, link, clear formatting, comment on
  the selection; undo, redo. It never has two rows: what a narrow panel has no
  room for goes into More, the least used first. Blocks are in its two menus: Block style (text,
  headings 1–6, lists, task, quote) and Insert (table, image or file, embed,
  All blocks… for the slash menu with everything else).
- **Blocks** (user, December 22). A note is edited as blocks. Selecting text in
  one block is ordinary text selection; a selection that reaches another block,
  by dragging or with Shift and the arrows, takes whole blocks. Delete, copy,
  cut, move (Alt+Up/Down or the handle), indent and "turn into" act on all of
  them. Ctrl/⌘ A selects the block, pressed again the note. On a phone, Select
  block in the style sheet turns the bar into block tools.
- **No Markdown in sight** (user, December 22). Outside Source the note shows
  no Markdown, HTML tags or entities, block ids or closing heading marks; the
  bytes stay as they are, and an edit changes only the bytes it touches.
- **Nothing moves on a click** (user, December 22). A click only places the
  caret. A table cell is edited where it stands, with its formatting shown.
- **Dropping** (user, December 23). While a block, a row or a column is dragged
  there is one drop position between two neighbours, and it is where the drop
  lands. The pointer may be left of the note. Every block has a handle, Mermaid
  diagrams too.
- **Title and properties are not text** (user, December 23). A note has one
  title: its first `#` heading when it opens the note, also when the file is
  called something else, otherwise the file name.
  Ctrl/⌘ A takes neither the title nor the properties, they have no block
  handle, and Backspace at the title's start leaves it a title.
- **Links, embeds and cards** (user, December 23). The menu of a link or an
  embed switches it between a link, the content and a card; one that is not
  surely the same text any more is not written.
- **Status of a checkbox** (user, December 23). A right click, a long press or
  the menu key on any checkbox, also in an embedded note or a callout, sets any
  status. One byte changes, in the note that holds the checkbox.
- **Find in note** (user, December 23). Ctrl/⌘ F, View options or the phone's
  More. It finds in Preview, with tables, callouts and embeds, and in Source.
  It writes nothing.
- **Code stays plain** (user, December 23). Bold, italic and strikethrough go
  around inline code, never into it.
- **Comments.** Choosing a comment marks only its words.
- **Spacing and caret** are settings on the Editor page: line spacing and block
  spacing apart, caret blink (off, soft, sharp) and caret movement (at once,
  smooth, slow). Reduced motion always wins. Full width says On or Off.
- **Table "Grid" button** opens the table in the full-screen grid. It stands in
  the bar at the table's top right; Tab in the last cell adds a row.
- **Cells of every table** (user, December 23). A base, a Markdown table and a
  CSV table in a note select cells like the Grid does: drag, Shift, Ctrl, the
  arrow keys, and on a phone "Select cells" in the cell's menu. Copy, cut,
  paste, fill (Ctrl D or the corner) and clear work on what is selected; one
  Undo takes each back. A click still opens the cell. Values that do not fit a
  property are said and not written.
- **One grid** (user, December 23). CSV and Markdown tables open in the same
  grid, which behaves like Excel: `docs/design/grid-parity.md`. Formulas are in
  CSV only. A dialog has one primary button.
- **Tables and files** (user, December 25). An import or export that keeps
  everything goes ahead. Otherwise a dialog lists what is lost, with the cells,
  before anything is written: Cancel or go on. An exported CSV holds the values
  or the formulas' text, as chosen. The page of an XLSX file has **Import as a
  table**, which makes a CSV file or a note and leaves the file as it is. F4 in
  a formula holds a reference with `$`. When cells of a CSV file move, the
  formulas in the folder's other CSV files follow, "Saved." names those files, and
  one Undo takes all of it back.
  `docs/table-formulas.md`.
- **Insert formula…** (user, December 26) stands in a cell's menu, under Insert,
  beside the cell's field and on Shift+F3, for CSV tables. A panel beside the
  grid (under it on a phone) lists every function with what it does, searched by
  name or by what it should do. Then it asks for the arguments one by one, each
  with a hint; cells are picked in the grid by a click, a drag or a whole column.
  Words get their quotes by themselves. The formula and its result show all the
  time; nothing is written before Insert, and one Undo takes it back. In a
  Markdown table the same entry offers to make it a CSV table.
- **A row's menu** (right click on its number or a cell, or hold it on a phone)
  has Insert row above and below, Move row up and down and Delete row, as a
  column's has. The row that moved or was made is chosen afterwards.
- **Footnotes** (user, December 26). The button beside Comment asks for the text
  and writes `[^1]` at the caret and `[^1]: …` under the note's other footnotes,
  or at its end, with the next free number; one Undo takes both. At a footnote
  the same button goes to its text and, from there, back. A click on the number
  and on ↩ does the same. Not in code or a table's cell.
- **Images, files and embeds in a note** (user, December 21) show only their
  content at rest, with one bar and one menu for all of them:
  `docs/design/note-embeds.md`.
- **Pictures and PDFs** (user, December 23) are read and annotated in the
  middle panel, in the file's own tab, as a table is in the Grid: never in a
  window over the app. A click, **View larger**, **Annotate** and a link to the
  file open that tab, or the one the file has. Closing it returns to the note
  at the same place.
  - Reading and annotating are one page, with the same place and zoom:
    **Annotate** shows the tools, **Done** hides them. They lie as the panel's
    width allows. Previous and next go through the note's pictures.
  - On a phone the page fills the screen; Back puts the tools away, then leaves
    the file.
  - Unsaved marks stay when another tab is shown, and the tab has a dot.
    Closing the tab, switching the vault and closing the window ask first
    (Save, Discard, Keep editing). A file renamed meanwhile keeps its marks; of
    one deleted, the tab stays and Save makes another file.
  - In an object notebook a link to a file leads to its File object, whose
    preview opens the page.
- **Annotations** (user, December 23). Undo and Redo cover every mark. A finger
  or pen draws, two fingers move and zoom; after a pen was used, fingers only
  move.
  - **The same file** (user, December 24). Save writes the marks into the file
    itself, so every note that shows it or links to it shows the new version at
    once and no note is changed. The file as it was is stored in the version
    history first and read back. Where that fails, or where no history is kept
    (a picked folder in the browser, a server's vault), the file is not written:
    the marks go into a copy, `name (edited).png` or `name (marked).pdf`, and the
    app says why. So do marks on a picture that cannot be written again without
    loss of what it is (GIF, animated, HEIC and the like).
  - **Version history** in the three dots of a picture or a PDF lists the
    versions kept on this device, the first one as Original, shows each beside
    the file as it is now, and restores one byte for byte with one press. Undo
    stands in the message after it. It is refused over a file that changed
    meanwhile.
  - *Picture*: pen, arrow, box, text, highlighter, blur and crop; PNG, JPEG and
    WebP. The marks are kept in the file, so Annotate has them back as long as
    the original is on this device. Taking them all away brings the original's
    own bytes back. Of a blurred part the page says that the original in the
    version history still shows it. When a copy was made, the note it was opened
    from shows that copy, and **Back to the original** returns. SVG is not offered.
  - *PDF*: highlight, note and drawing, saved into the file as standard
    annotations after its own bytes. The PDF's text is never edited. A PDF that
    forbids annotations is refused; a signed one says so first.
  - *A PDF's annotations* (user, December 24) are listed under it in its File
    object: page, kind, the marked words or the comment. The list is read from
    the PDF each time and never written into the note. A click opens the PDF's
    own tab at the annotation, outlined, with its card. The side panel of an open
    PDF has the same list (December 26), on a phone under Links.
  - **Copy link**, in the list and on the card of a saved mark, gives a link for
    any note, `[[file.pdf#page=3&annotation=12R&mark=1a2b3c4d|…]]`, that does the
    same. If the annotation is gone, the PDF opens at the page and says so.
  - **Copy as quote** gives the words and a link: to the annotation for a saved
    mark, else to the page, `[[file.pdf#page=3]]`.
  - A file changed elsewhere since it was opened is not written over: a picture
    can be saved as another file, a PDF says what happened.
- **Version history** (user request, December 10), in the middle panel under
  the tabs, never over the whole window. A note's earlier versions
  on every device: a list with time and device, a compare view, and restore
  as a new version. It reads the versions sync already keeps (the server keeps
  every version; the mesh keeps append-only logs), not git.
  *Look and flow* (user, December 31): the same for notes, tables, canvases and
  drawings, and for pictures and PDFs. The list stands by day, and each version
  says when, which device and what changed in a few words ("Ticked off “Tent”
  and 1 more change"). Beside it is the comparison with the file as it is now,
  drawn as the file is drawn, never as Markdown, CSV or JSON: **Then** and
  **Now** in a note, changed cells in a table, the two pictures of a canvas or a
  drawing. **Whole version** shows it alone. Below stands what a restore does and
  one button, **Restore this version**; there is no second question, because the
  message after it has **Undo**, which writes only over the restored text. A
  note with unsaved typing is not restored. On a phone the list comes first and a
  version takes its place, with All versions to go back. The times of a server's
  versions are shown in the time of the device; an unknown one is called that.
  With direct sync it also lists what the other devices of the group keep
  (December 27): each version names its device, one that several keep shows once,
  and a text is fetched when it is chosen. A device that does not answer is named
  ("Off or not reachable: Desk. Versions kept only there are not shown now.")
  with Ask again; the list never waits for it.
- **Markdown as you type** (user, December 10). Markdown typed in the rich
  editor becomes structure as it is typed: `### ` makes a level-3 heading, and `- `, `1. `,
  `> `, `- [ ] `, and a code fence work the same way. The bytes are what
  was typed; the rendered node follows the reparse.
- **Slash menu** (user request, December 10). `/` opens a filterable menu at
  the caret: block formats (headings 1–4, quote, lists, task, checkbox, divider), a table, a
  callout, a Mermaid diagram, a code block whose language is picked or typed (any name), a task, and a new
  canvas created and embedded (`![[Name.canvas]]`). Excalidraw drawings
  (user decision, December 10): compatible with the Obsidian Excalidraw
  plugin's files (`.excalidraw.md`), created and embedded like a canvas; not
  urgent, a later slice. Each choice is one byte patch at the caret and takes
  the place of what was typed after `/`. The arrow keys keep the chosen entry in
  sight. A callout is written as its kind, title and text, and a double click opens it again. A math block opens for writing and is drawn as it is typed; a double
  click opens it again. Dates (user, December 23): `/today`, `/tomorrow`, a
  weekday (the next one) and `/date` with a picker insert a date link.
- **@ menu** (user request, December 10). `@` or `[[` opens link suggestions and
  inserts a wikilink: first "New object…" (also `@+`), then today's daily note,
  a date picker (that day's daily note) and existing notes matching the typed
  text (shared search). "New object…" asks for the type, takes the typed words or "Untitled <type>" as the name, creates an object of a chosen type (the core's
  `create_object`) and inserts its link. A daily or object note that does not
  exist yet is created through the core first; the link is inserted as one
  patch.
- **Links to what is not there** (user, December 31). A link that leads to no
  file is greyed, with a dashed line; a date is not, since its note is made when
  it is opened. A click offers to make the note: with a choice of the type in an
  object notebook, with one button in a folder notebook, in the folder the link
  names. In a text property `@` and `[[` offer notes the same way as in the text.
- **Look of both menus** (user, December 10): visual and easy to use,
  inspired by Capacities: a floating card with icons and short labels,
  grouped sections, live filtering as you type, keyboard and pointer
  navigation, and a preview or hint for the selected item. Inspiration only;
  nothing is copied.

### A formula or another block without text, clicked

One click selects the whole block, as its handle does; two clicks open its
source. On the selected block:

- Enter puts the caret under it, in a new place to type when no empty one is there.
- Backspace, Delete and Cut delete it; Undo brings it back.
- Typing replaces it, as with any selected blocks.

### When a save would change what was not edited

Before a note is written, and before a draft is kept, the editor checks that its
blocks are still those of the note and that no change reaches into a block that
was not edited. If one would, nothing is written, and the note is shown as it is
in the file. A change from another device is not merged into such an editor
either.

- A banner on the note says why and holds what was typed: text, headings, tasks,
  formulas, tables and pasted blocks, with "Copy my text" and "Dismiss".
- That text is stored on the device until it is copied or dismissed. It is there
  after a reload and after other notes were opened, only under its own note, and
  goes along when the note is renamed or moved. Once copied it stays in sight
  until it is dismissed or the note is opened again.
- It is never written into the note by itself.
- A draft from before the fault is put back into the note, as on opening it.

### Empty lines in a note

An empty line between two blocks is a blank line in the note's file, one for
one, over the single blank line that parts blocks anyway. It is there again
when the note is opened, and a note that is only read is never written.

- Enter makes one, and so does "Add an empty line below" (a plus) in the menu
  of a block's handle.
- "Move down", Alt+Shift+Down and a drag under the text move the last block
  lower, with an empty line above it.
- Empty lines above the first block and under the last one, and the place to
  type that the editor makes after a new formula or divider, are not written.

### Context panel

Follows what the document shows (design: `docs/design/side-panel.md`). Its
header names what it inspects (Note, Table, Graph, Tasks, ...). For a note,
sections share one frame (title, count, chevron; collapse remembered on the
device) in this order: Properties (frontmatter, editable), Outline (the note's
ATX headings outside frontmatter and code, indented by level; a click jumps to
the heading in the Preview or puts the caret on its line in the Source view;
the heading being read is marked), Backlinks, Links
from this note, Similar (from the local embedding index, with the score), and
Info (kind, folder, words; collapsed by default). A canvas, a drawing and a
CSV table have Properties here too, with Undo of the last change (user,
December 28); nothing is stored until something is filled in. Empty sections
say so in one line. Sections can be hidden and reordered (a checkbox and Up/Down per
section) from the panel header's Customise panel… and from Settings →
Workspace → Side panel; the phone sheet follows the same choice, and a
hidden section is not fetched. An open attachment (image, PDF, media, text or
any other non-note file) shows Backlinks and Info. Backlinks lists the notes
that link to or embed the file (wikilinks, embeds such as `![[Chart.png|300]]`,
Markdown links and images with relative or URL-encoded paths), with the same
rows and snippets as a note's backlinks; the shared core resolves the links
over every vault file the way Obsidian does (a written path, else the file of
that name in the note's folder, else the shortest path). The section appears
only when the host can run that query, so "No notes link here yet." always
means the vault was searched; it follows the Backlinks collapse and hidden
choice. Info (always open) gives Kind, Folder, Size ("70 bytes", "1.5 MB")
and Modified (a local date and time) when the store keeps one; the web's
IndexedDB and in-memory stores keep no modification time, so it is left out
there. On a phone the attachment's ⋯ menu has Links & info, which opens the
same sheet as a note's with Backlinks and Info. Recovery to review comes first. In the Source view Properties are shown
read-only. While a note is peeked beside the open note, the open note's
sections stay below the peek in one fold, and its properties stay there.
The AI dock opens and closes on its own: with the inspector open it sits
below it; alone it takes the whole right column, with a small head to show
the inspector again; with both closed the rail's Show context and AI buttons
each open only their own part. On a phone the panel has no column: the
note's ⋯ menu item Links & info opens a sheet (half height, a drag or tap on
the handle makes it full; Escape or Close dismisses it) with Outline,
Backlinks, Links from this note, Similar and Info, and a small chip under the
note ("3 backlinks", hidden at zero) opens the same sheet. Each
backlink row shows the surrounding sentence or block with the link
highlighted: the core returns `context` (the block text, trimmed to about
280 characters around the link with an ellipsis marker where cut),
`highlight` (the link's place in it, in UTF-16 code units and in bytes),
and the block's byte range in the source note. For other
views it explains and filters that view (graph legend and filters, canvas
counts, task details, inbox view settings). It collapses to the right edge.

### Agent

The AI workspace is a tab (and the phone's AI tab): conversations on the
left, the chat on the right. Once a model is set up in Settings → AI (an
OpenAI-compatible server such as Ollama, or Anthropic with a key kept on this
device only, encrypted, or in memory only where it cannot be encrypted), the dock under the context panel shows the same conversation in
compact form. While no model is set up there is no dock at all (user,
December 21); the workspace opens from the command switcher and offers
**Set up AI**. The AI searches and reads the vault through the same host
calls as the app; every change it wants is a card with the exact before and
after text, written only when the user presses **Apply**. Before the open note or
anything the AI read goes to the provider, a consent card names the host, the
notes and the size in characters, and nothing is sent until **Send**. Both are
the default; Settings → AI lets the user choose Ask once or Don't ask. The
workspace also has Agents, Skills and Connections. An agent of the app has its
own name, instructions, model and memory; "Frosty" is always there. An outside
agent such as Claude Code can be the one who answers. A line over the message
box says what is happening (waiting, thinking, a tool, writing); it keeps its
height, and the thread stays where the reader left it. A job that needs the
user is on top of the list under "Needs you" and counted on the AI buttons. An
artifact's or chart's actions are one menu in its corner. Nothing of AI shows in the app until a
model or an agent is set up, except in Settings and the command switcher.
Chats are kept per vault; older ones wait under "Older chats" until moved. The
With direct sync they are on all of the user's own devices, and so is the
provider with its key; joining asks "Whose device is it?". The
small chat shows the whole conversation, with the list and New chat in its bar.
The chat list is 280 px wide, cuts long names and never scrolls sideways.
Design: [ai-workspace.md](design/ai-workspace.md).

## Views

### Bases

A base is a table, list, cards, gallery, board, calendar or timeline over
notes. Its views are tabs; each keeps its own filters, sort, groups, columns
and summaries. Filter, Sort, Group and Properties are quiet buttons that open
a popover (a bottom sheet on a phone, behind one settings button); a formula
is the advanced way, never the first one. Active filters show as chips.

- **Saving.** Opening a base or a panel writes nothing. A change to a view or
  a value saves at once, as the smallest patch to one file, and offers Undo
  (also Ctrl+Z, and "Undo the last change" under the base's options). Undo goes
  back through the last 200 changes of a base, one by one, also after leaving it
  and coming back; a paste, a fill or a change of many rows is one step. A step
  is refused when the file has changed since. In the
  automatic base and a read-only vault changes last for the visit only; the
  automatic base can be saved as a file.
- **Values.** A click edits the value with a control for its kind: date,
  choice, tags or list, link, number, text; a checkbox ticks at once. The
  editor floats over the cell, so columns and rows never move.
- **Cells keep their place** (user, December 31). A copied column takes its empty
  cells along, to another column, to Excel or LibreOffice and back; an empty
  cell pasted on a value removes it.
- **Renaming a property** (user, December 31). A new name in a column's settings
  renames the property in every note the base lists. The window says how many
  notes first. Filters, sorts, formulas and columns of this base follow, and
  those of other bases whose notes were all renamed; a base that also lists
  notes with the old name is named and left alone. A note that changed meanwhile
  is skipped and named. One Undo takes it all back. "Only in this base" changes
  the heading alone. A property of an object type is renamed in the whole type.
- **A base written in a note** (user, December 31). A `base` block with filters
  and views is drawn as a base, `this` being the note. Its text never shows;
  "Edit source" in the block's menu opens it. A change to its view is written
  into the block.
- **A row's menu** has what the Explorer offers for the file and Delete, red,
  which moves it to the Trash with Undo; with several rows selected, all of
  them. A file the app has no view for opens in the system's app; in a browser
  it is downloaded.
- **New.** "New" makes a note that meets the view's filters and says what it
  still lacks. "New base" asks for a name and which notes, and starts with the
  properties those notes use.
- **A tag's list** (user, December 26). A click on a tag, wherever one is shown
  (text, properties, a task, a table, the tag tree), opens a base with every
  note that has it or a tag under it, as a table, cards or a gallery; the choice
  is kept on the device. It is not a file until **Save as a base**. A new note
  made there has the tag. A task's tags are changed under **Add detail** and in
  its window.
- **The file.** It stays a `.base` file Obsidian opens. Calendar and timeline
  are stored as `table`, gallery as `cards`, with our hint in a `frostflake`
  block; keys, comments and view types we do not know are kept.
- **Any number of notes** (user, December 26). A view counts, filters, sorts,
  groups, summarises and searches every note, and draws those in sight; more
  come while scrolling, and a row on its way is an empty line of its height.
  "Select every note here", copying cells and an export take every note of the
  view, not only those that were drawn. Notes with the same place in the sort,
  and a view without one, stand by their path, notes before other files. A
  board draws the first cards of each column; a view with more than 200 groups
  gives the others by "Show more groups".

### Inbox

Decided with the user on December 23, 2026.

**What belongs to it.** Without a rule of its own, a vault's Inbox is every
note with the property `inbox` and, in an object notebook, every Inbox item in
`Inbox/`. Settings → Inbox can say it differently for the vault: folders,
properties (with a value or any), tags, all of them or any of them. The card
says how many notes match, how many more or fewer than now, and lists them,
before Save. Saving changes no note. The rule is kept in
`.frostflake/rules.json`, syncs with the vault, and is decided by one core
(`crates/pkm-rules`) for the desktop, web, phone and MCP. A note that counts
as done (`processed: true`, `inbox: processed`, or as the vault's own setting
leaves it) is never in the Inbox, whatever the rule. A rule that no new
capture could meet is refused.

**A new capture** gets what the rule asks for: everything with "all of these",
the marked condition with "any of these". If the rules cannot be read, the
capture is kept the usual way; it is never lost.

**Its name** (user, December 24). A capture is saved as `YYYYMMDDHHmm.md`, by
the clock on the wall where it was made; a name that is taken anywhere in the
vault gets ` 2`, ` 3` and so on, and no file is written over. The title goes
into the `title` property as it was typed; only line breaks and blank edges
are taken out. Android keeps at most 500 characters of it. One rule in
`crates/pkm-inbox` serves every way in, and
`crates/pkm-inbox/tests/names.json` holds the web's copy to it.

- People see the title, not the number: Inbox, tabs, Recent, search, the
  switcher, links and backlinks, the graph, Trash and the phone. The file name
  stands in Explorer and in the rename field. The title at the top of the note
  can be edited; that changes the property and not the file.
- Finishing (the check, a move, Archive, a rule) gives the note its title as
  its file name, and links follow. A taken name is numbered; a title that
  gives no name (`???`) leaves the number. One Undo takes back the whole step.
  A note somebody wrote in since then keeps that text.
- After *Note…* or *Object…* the links lead to the new note. After *Task…*
  and *Append to…* they lead nowhere, as before; the original is in Trash.
- Captures from before this are not renamed, and only a note still named by its
  time is renamed on finishing. The ` (2)` that sync adds when two devices made
  the same name still counts as that.

**The view** is the same in a folder notebook and in an object notebook: one
box that is always there (Enter saves, Shift+Enter makes a new line, unsaved
text stays), then the captures by day. Each row has a round check at its
start, then Convert to, Append to… and More. One message with one Undo stands
under the box and is still there after a look elsewhere.

- **The check** does what Settings → Inbox says: move to Trash, change a
  property, move to a folder, or a property together with either. It always
  does something. Without a setting it adds `processed: true`.
- **Convert to** has two choices. *Task…* opens the task window with the
  capture as the name; "Save as" chooses a note of its own (an object in an
  object notebook) or a line in today's note, where the rest of the capture
  stands indented under the task. *Note…* (folder notebook) asks for a name, a
  folder, properties and a template; *Object…* (object notebook) for a type,
  its properties and a name. The capture's text and tags go along; the tag that
  means "Inbox" stays behind. Properties are not mapped.
- **Append to…** adds the text at the end of a note; in an object notebook
  under the day.
- After converting or appending, the capture is in Trash. If it cannot go
  there, nothing is made. Undo takes back what was made and restores the
  capture; it refuses, and touches nothing, when either was changed since.
- A drawing in the Inbox can only be checked, moved or opened.

Agents capture with the MCP tool `capture` and read the rules with
`vault_rules`.

**Android's quick capture.** "To the inbox of …" is a button: it lists the vaults
that can be written to, and the choice holds for this one capture. The vault that
is open stays open. When the chosen vault cannot be reached, the capture waits on
the phone and is saved there later; if that vault was taken out of the app's list,
it goes to the last one opened. A widget can be set up to save to one vault and to
today's note instead of the Inbox; the button then reads "To today's note of …".

### Search

Decided with the user on December 23, 2026.

**One search.** The field on Hearth, the switcher (Ctrl/⌘ K, Quick access), the
phone and Deep search ask the same index and list the same notes in the same
order. One row is one note, with its folder or type, and the passage that
matched with the words marked. A click opens the note at that passage; a note
found by its name or a property opens at its beginning.

**What it searches.** Names, headings, text, tags and properties. `#tag` and
`key:value` (`key:"two words"`) narrow it and mix with words. Accents and case
do not matter, and the last word may be unfinished. When no note has every
word, those with some of them follow under **Has some of the words**.

**Deep search.** A field, how to search (**Words and meaning**, **Words**,
**Meaning**), and filters for type, tag, folder and date (changed or created;
the last days, this year or a range). The filters offer what the vault has,
with counts. Results stand under **Found by words** or **Found by meaning**, so
it is always plain which it was. It searches while one types.

**Hearth** shows its results in a window of up to 720 by 640 pixels over the
cards, which do not move.

**The model.** Search by meaning needs a small model on the device. Deep search
offers it once, saying what it is for, how big it is and that nothing leaves
the device. **Not now** is remembered; choosing Meaning shows the offer again.
The download shows progress, can be stopped, and is used only when its SHA-256
is the pinned one. Settings → Search shows its state and size and removes it.
Everything else works without it. A web session on another's computer has no
model, as nothing may be stored there.

**Large vaults.** Typing never waits for the search. While notes are still
being read, results come from what is read and a line says how many remain.

**The index.** The desktop and Android apps keep what search read in their own
data, so that a start reads only changed notes. Settings → Search shows its
size for the open vault and **Rebuild**, which deletes it and reads every note
again in the background, with a bar. Removing a vault from the list deletes its
index. The card says in plain words what is saved and never suggests that
search may miss something. Nobody is asked anything about it: a missing, damaged or old one is made
again. The web app keeps none and shows no such card.

### Tasks

Decided with the user on December 22, 2026; the journey and its reasons are in
`docs/design/flows/tasks.md`.

**What a task is.** A checkbox line that carries the vault's task mark, or a
note of type Task. The mark (`filter` in `.frostflake/tasks.json`, `#task` by
default) is internal: no text, tag list, search or suggestion shows it. Only
Source view shows the raw file, and Settings → Tasks names it: there the user
picks another tag, or that every checkbox is a task, and sees how many tasks
that makes before saving. Saving changes no note. A checkbox without the mark is an
ordinary checkbox and changes only its one character. Fields are stored in
the Obsidian Tasks plugin's Dataview format (`[due:: 2026-12-12]`,
`[priority:: high]`, `[repeat:: every week]`, `[completion:: ...]`, ...),
which the app never shows either. A task can have a time of day on its dates:
`[time:: 15:00]`, a field of Frostflake's own, written before the others so that
the plugin still reads them. The app shows it with the date ("Tomorrow 15:00").
Emoji fields are read, and rewritten to
Dataview only when that task is edited.

- **In a note** a task is a panel: status, title, one chip for each detail,
  "Add detail" and the options menu. A chip edits its detail in place; dates
  have a calendar and accept words ("friday", "in 3 days"). A plain checkbox
  stays a small square.
- **One edit window** serves the panel, the overview, a query block, quick
  adding, the slash menu and the Daily note.
- **Status.** Empty: to do. Half: in progress. Tick on colour: done, struck
  out. Dash on grey: cancelled, struck out. A vault's own statuses appear only
  there. A click completes or reopens; right-click or hold offers all of them.
  Cancelling a repeating task ends the repeat.
- **More tasks than a list can hold** (December 26). The overview and a query
  block take up to 20,000 tasks from the core and say so: "Showing 20,000 of
  1,920,000 tasks. Filter to see the others." Counts and filters are of all
  tasks, and each board column gets its share. A query function that reads
  every task (`query.allTasks`) is refused in a vault with more than 100,000.
- **As an object.** "Turn into an object" moves the task's fields into the
  frontmatter of a new note in `Tasks/` and leaves a wikilink. Nothing is
  mirrored: the note is the only copy. A link alone on its line shows the
  panel, a link in a sentence shows a small chip with the status; both tick
  the object from anywhere. One Undo takes the whole step back. A repeating
  object stays one note: completing it moves its dates and keeps the day of
  the last completion.
- **Overview** (Tasks): List (grouped by due date, priority, status, tag, note,
  folder or not at all), Board (columns by status) and Matrix (important =
  priority high or highest; urgent = due within the days set in Settings →
  Tasks, or overdue). Cards are dragged on the Board and the Matrix. Chips
  narrow it to Open, Today & overdue, Upcoming and Done; Filter shows
  cancelled tasks.
- **Quick adding** reads English words as they are typed ("Call Ada tomorrow
  15:00 !high #phone every 2 weeks") and shows what it understood as chips. The task
  goes to today's daily note.
- **Phone** has its own layout: one column of cards, filter and sort in a
  sheet, the edit window and every picker as bottom sheets.
- **Query block** (`tasks`): title, "Edit overview" and a window that builds
  the query by clicking (`docs/tasks-query.md`).

#### Tasks contract (core and hosts)

The core reads tasks and plans every edit as a byte patch; the UI never edits
task text itself. Bytes outside the task do not change. The types are in
`packages/ui/src/host.ts`:

- `listTasks`, `noteTasks`, `queryTasks` read; `taskSettings` gives the mark
  and what a vault brought along (statuses, presets, global query).
- `addTask(text, target?, dailySettings?, details?)` adds one line.
- `planTaskEdit(source, task, edit)` plans a status, one field, a whole save of
  the edit window (`update`), and the change to and from an ordinary checkbox.
  The patch may carry `nextLine`, the next occurrence of a repeating task;
  the caller writes both in one revision-checked save.
- `convertTask(task, id)` writes the new object and the link, or neither, also
  when the app dies in between. The new object is taken back only while the
  task's own line is still in its note. A retry with the same `id` gets the
  first attempt's answer.
- `quickTask`, `taskDate`, `newTaskLine` turn words into fields.

Every one of them is a request to `pkm_retrieval::task_api`, which the web app
calls in its lazy tasks module, the desktop app and MCP natively. A UI host
without `listTasks` hides the Tasks view.

### Daily

One note per day (`Daily/YYYY-MM-DD.md` by default, a template from
Settings; an object vault keeps its templates in Objects, so there Settings has
no template row and a path saved before is ignored). Both views have the same
header, one low line: the month, a strip of days, Today, Add task and the
Editor/Timeline switch; in a narrow panel and on the phone the strip has a line
of its own. It asks for no typed date. Switching the view stays on the day.

- **The day is said once.** Its date is the page's title, with Today, Yesterday
  or Tomorrow beside it. A first heading in the note that is only this date is
  not drawn again; the file keeps it. A title with any other word shows.

- **What a daily note is.** Usually the note at the folder and file name format
  of this device. Settings → Daily notes can say it for the vault instead, with
  folders, properties and tags like the Inbox. The day is always read from the
  file name; a matching note without a day in its name belongs to no day, and
  the card says so. A new daily note gets what the rule asks for, and its day as
  the property `date`. A note that is there already is not written to: its day
  is read from the file name and shown as `date`, and `created` and `updated`
  from the file, until a person edits that note; then the day is saved with it.
- **The strip** shows whole days with the month and year above them. An arrow
  opens the day before or after and the strip glides along by that one day; a
  wheel, a drag or a swipe only looks. The month is that of the day in the
  middle. Pressing a day opens it. A dot marks a day with a note.
- **The calendar** opens from the month: days with a note are marked, arrows go
  by a month or a year, the arrow keys by a day or a week, Page Up and Page Down
  by a month. On the phone it is a sheet.
- **Keys**: Alt+Page Up the day before, Alt+Page Down the day after, Alt+Home
  today, in both views and in Settings → Keyboard.
- **Looking makes no note.** Opening Daily, or going to today, makes today's.
  Any other day without a note says so and offers to create it.
- **Editor** (default): one day. The toolbar stands under the title. Properties
  that repeat the day or that the app keeps (date, created, updated, the type)
  are folded, and "Add cover" and "Add picture" with them; the ⓘ at the title
  shows them. Properties of the type or of the person stay in sight, and so does
  a cover that is set.
- **Timeline** (optional, Settings → Daily notes): every daily note in one
  column, newest on top, each day editable in place, with one toolbar for the
  day written in. A day is its date and its text; its ⓘ opens the rest for that
  day alone, a set cover shows. An empty day is one line, "Write about this
  day…"; for a day without a note a click on it creates the note. The room under
  a day's last line is the same everywhere, and each month has its name.
  - The date opens that day in the editor. The strip, the calendar, Today and
    the keys scroll to a day; one without a note stands in its place meanwhile.
  - The strip follows the scrolling; the panel's card is about the day in view.
  - Texts are drawn near the screen only. What is read keeps its place when
    something above it changes its height. A day somebody worked in is never
    taken off the page, so its caret, unsaved text and Undo stay. With reduced
    motion the column goes to a day at once.
- **Carry-over** (optional, off by default): unfinished tasks of the last
  daily note are copied into today's note when it is created.

### Graph

Notes as dots, wikilinks as thin solid lines, similar notes as dotted arcs. Every note, linked or not, stands on a soft ground in the color of its object type (or its folder or tag, where it has no type); grounds that meet are adjoining areas of one map with one outline. Click opens the second editor; preserve graph state. Opening a note from the graph shows it as a peek in the side panel at the peek width (480 px by default, 360 to min(720, 50 % of the window)), which is remembered apart from the normal width (300 px by default, 240 to min(520, 40 % of the window)); double-clicking the grip resets either. Switching the main tab to another note closes the peek and restores the normal width.

- **Pointing.** The mouse takes a note only on it (its dot and 3 px around); a finger has more room. A click opens the note. On touch the first tap shows the note with its links, the second opens it, and a tap beside the notes lets go.
- **Calm.** The note under the pointer gets its ring at once. Its links light up, and the others step back, only when the pointer rests on it for about a tenth of a second, and softly; a pointer that crosses the graph changes nothing, and from one note to the next the graph does not brighten in between. Customize switches the stepping back off.
- **Zoom** glides to where the wheel sends it, around the pointer, and a dragged picture runs out softly. With reduced motion it is there at once.
- **Names.** From far the areas have the names of their groups. Closer in, those of notes fade in, the best linked first, and the arrows of links come with them; the open notes, and the note pointed at with its neighbours, always have theirs. Customize also has all names and only on hover.
- **Lines.** Similar notes are shown for the note in focus, with how alike they are; Customize also has them always, where similarity 30–100% maps to 0–70% opacity and below 30% there is no line. Customize switches links and similar notes separately; "Only similar but not linked" keeps the similar pairs that have no link yet.
- **Open notes.** The note in the main tab has a ring, the one in the side panel a ring in a halo.

### Comments

Obsidian `%%…%%` comments stay out of the note text, with a dotted anchor. On desktop the cards float in the free right margin; when that margin is small the text column gives up a little width but keeps its left edge. On phones a marker opens the comments in a sheet.

### Canvas

JSON Canvas files (`.canvas`), as Obsidian reads them: file, text, link, and
group nodes, labelled edges between side ports. Fields Frostflake does not
know are kept.

- **Export as image.** Right-click or long-press empty space to choose SVG
  or PNG, including on a read-only board. Both show the entire board in the
  current theme. SVG keeps the words and shapes editable. PNG starts at 2×.
  When it must be smaller, the confirmation gives the pixel dimensions and
  recommends SVG. Unavailable media and live embeds show their names.
- **Large boards.** Text is sharp whenever the board is at rest. Below 20% zoom
  the words of cards are not drawn; while the zoom changes, outlines and handles
  keep their size roughly, and exactly at rest. Cards have a crisp edge, no
  blurred shadow ([measurements](perf/2026-12-27-hearth-canvas.md)).
- **Moving around.** The left button on empty space draws a selection box;
  the middle and the right button pan, over cards too; one finger pans. The
  wheel scrolls and Ctrl+wheel zooms, or the wheel zooms by itself (Settings →
  Editor → Canvas). One notch or one press of a zoom button is a tenth.
- **Menu and clipboard.** The right button or a long press opens the canvas's
  own menu, for the board or for a card. Ctrl+C, X and V take cards with their
  connections, a group with what stands in it; other text becomes a card, and
  an address a link card. The middle button never pastes (Linux). A card with
  fields of another program is copied, never cut.
- **Arranging.** A dragged card stops at the edges and centres of others and at
  gaps equal to theirs; the lines show what it stopped at. A double click (two
  taps) on a corner, or "Fit to content" in the menu, fits a card to its
  words, picture or video and a group to its cards; the corner across stays.
- **Text size.** New text cards have larger text (22 px at 100%), kept in the
  file as `"textSize": "large"`; other apps ignore the field. Cards without it
  look as they always did. The menu changes it.
- **Web pages.** A link shows the page itself. A site that refuses frames is a
  card that says so, with title, address and "Open in browser". Any page can be
  made a card ("Show as a card") and a page again; the choice is remembered for
  the site on this device. With remote content off nothing is loaded before
  "Load" (`docs/web-embeds.md`).
- **Pictures.** A card moves by its picture too. Ctrl+V or Paste in the menu
  makes a picture or a screenshot from the clipboard a picture card where the
  pointer is, in the shape of the picture; the file goes where attachments go.
- **Groups.** A double click on a group's label, Enter or F2 on the group, or
  its menu names it there on the board. A selected group without a name shows
  "Name the group" in the label's place. An empty name takes the label away.
- **Dots.** They stand on the grid that cards snap to and stay where they are on
  the board while it moves and zooms; zoomed far out, every other one goes.
- **Order.** Cards lie over groups and a smaller group over a larger one, so
  everything can be selected and connected.

- **Editing.** Double-click, Enter or the pencil edits a text card or a note
  card in place; a note card saves in the note's own file. The formatting
  toolbar floats outside the card (above it, below it without room, never
  under the zoom buttons) and on phones sits at the foot of the screen. The
  card and every line in it keep their place when editing starts.
- **Edges** turn at right angles and go around the two cards they join. Either end of a selected edge has a handle; near an end the edge
  itself can be taken too. Dropped on another card or side it moves there as
  one change with one Undo. Dropped on nothing, or on Escape, it glides back
  and nothing is written.
- **Live cards.** A file card shows the same view of its file as an embed in a
  note: base, note, CSV table, drawing, PDF, picture, sound, video, web page,
  another canvas (as a picture). A text card that holds only a `tasks`,
  `base` or `hearth` fence is that view; a `hearth` fence holds the card's id
  and its name, and other apps show it as code. Contents take the pointer only
  while their card is the one selected, so the board still pans and zooms over
  them. Contents load when their card comes near the frame at a readable size.
- **In a note.** `![[Name.canvas]]` shows the whole canvas, arrows included, as
  a picture on the note itself, with no background or border; a press opens it.
  Its menu makes it a link, a card or an embed, as for a drawing.
- **Sound and video** have one player in a note, a card and their own tab, for a
  file of any size. What this device cannot decode names the codec and offers
  another app.
- **Record audio** (user, January 1, 2027) is in the slash menu, in the + menu of
  a note on a phone, in New, and in quick capture and the Inbox's box. A bar where
  notices stand shows the time and the level, with Pause, Stop and Delete; it
  stays while other notes are read and written, and there is one recording at a
  time. The microphone is asked for only then, and the bar says so when there is
  none, when it is not allowed, or when it went away (what there is, is saved).
  Saved, it is an ordinary file `Recording 20270131142530.ogg` in the attachments
  folder and stands in the player where the caret was; when that place is gone, at
  the end of its note, else in the Inbox. Delete asks from 3 seconds on. In quick
  capture the recording is a row of the form and is saved with the capture.
- A recording that was cut off is offered at the next start: Save it, or Delete.
- **Transcribe** has its place in the menu of a recording's player
  (`sound-menu.ts`) and is not shown until an app can do it (`NoteHost.transcribe`).
- **While the view moves** only the plane moves; at rest it stands on whole
  pixels so that words and lines are sharp.

### Export to PDF

"Export to PDF…" is in a note's options, in the phone's menu of the note and in
the command palette (user, December 26). It shows the real pages: what is seen
is what is saved. The note itself is never changed.

- **Pages.** Paper (A4, A5, Letter, Legal), margins, text size, the title on top,
  on a cover or not at all, and page numbers. The choice is kept on the device.
- **Breaks.** A heading stays with what follows it, a table is cut between rows
  and repeats its heading row, code and callouts are cut between lines, pictures,
  diagrams and formulas are not cut. A click (or a tap, then "New page here")
  between two lines starts a page; a break is dragged, or moved with the up and
  down arrows, and removed with × or Delete. Breaks are kept on the device for
  the note, beside the words they stand at. A page break written in the note as
  `<div style="page-break-after: always"></div>` is followed, and can be left
  out of the export.
- **In the file.** Always light, on white. Text can be selected, copied and
  searched; web links, links to a heading and footnotes work; headings are
  bookmarks. A link to another note is plain text, because the file cannot open
  it. Letters the app's fonts lack (emoji, Chinese, handwriting in a drawing) are
  small pictures with the text behind them. Videos and web pages are a card with
  the address. Collapsed callouts are open, and tables show every row.

### Diagrams and drawings

The diagram editor is a window over the note on desktop and fills the phone's
screen; its details are open from the start. A new Excalidraw shape is drawn
architect, solid, bold and with round edges.

### Objects

An object is a note created from a template with frontmatter (like
Capacities), for vaults organized around object types (Person, Project,
Source, ...). Settings → Objects defines each type: name, folder, template,
properties. Each type has a base listing its objects, created from the
settings and kept as a `.base` file in the vault, so it is visible in the file
explorer and in Obsidian.

A folder vault has no Settings → Objects (user, December 24); it still uses the
types its templates define.

In an object notebook (user, December 22):

- **The list** shows types by their plural with counts, and after them tables,
  drawings, canvases, views and files in the same list (user, December 24);
  all of them always, also those without anything (user, January 1). The Task type is
  listed as "Task pages", because the Tasks button counts open tasks written in
  any note; its overview gives both numbers and leads to Tasks. The open
  type's row has a "+".
- **An overview** is the type's base with its icon, name, count, **Edit type**
  and **New <type>**. Columns have the properties' names and controls. On the
  phone a table reads as a list. Selected objects can be given a property,
  another type, or go to the trash; each has Undo. A type whose properties are
  only its dates and links to files starts as cards (user, December 23).
- **Kinds of files** (user, December 23): tables, drawings, canvases, artifacts,
  views and files open a list of the same kind, as cards with a picture or as a
  table. Canvases and drawings start as a gallery of their pictures (user,
  December 24); the view chosen in a list is where it opens next time. Opening one writes nothing. Changes to it last for the session until
  **Keep them** saves the list as a base in `Views/`.
- **The object list** (user, December 25): types and kinds of files stand in one
  list, in the order the person gives it: drag a row, Alt+↑ and Alt+↓, or Move
  up and Move down in its menu, which is the same menu for both. **Settings →
  Objects** lists both too; a kind of file has an icon and a colour there. The
  order and those looks are in `.frostflake/objects.json`, so they follow the
  vault. The "@" menu, tabs and search draw the same icon and colour, and "@"
  finds canvases and artifacts beside notes.
- **Ready-made types** (user, December 25): a new object notebook also has
  Recipe, Place and Bookmark. **Add ready-made types…** in Settings, and the
  New type window, offer more with their properties, each added in one click.
- **An empty type stays in its place** (user, December 27): opening it, or
  leaving it, moves no row.
- **New in Files** (user, December 27) chooses a file and adds it; it never makes
  a File without one.
- **A task with an unknown status** has an empty box. Its word is kept and shown
  among the details; only a known status draws a sign.
- **The top of a note** (user, December 27): its type, title, tags, properties,
  text, in this order. Tags are added and removed right under the title. The
  toolbar stands above all of them. A title is shown once: a file name made by
  the type's own pattern (`2026-12-20 Garden plan` for a meeting) is not said
  again beside it; a file named otherwise still says its name.
- **Add property** (user, December 27) opens a window under its button, a sheet
  on the phone: a **Cover** and a **Picture** for any note, also when its type
  has neither, then a new property with its name and a tile for each kind. In
  an object notebook that one goes to every object of the type, and says so.
- **Links in properties** (user, December 28) are shown as the names of the
  notes, never as `[[…]]`. A link property can **Allow several**: its picker
  keeps the names as chips, finds an object or makes it, and a list can become
  one without losing a value. A base shows and filters them and, grouped by
  them, has a note in the group of every object it names; the note is counted
  once.
- **Every property is one line of the same height** (user, December 29): 28px,
  44px on a phone, whatever it holds. A link is text in the accent colour, not a
  padded pill. Only a value that does not fit makes its line taller.
- **Edit the property** has the same window as a new one: name, a tile for each
  kind, and what the kind asks for.
- **Cards and a gallery** draw the same face; they differ in the width of a card. On the phone a
  view keeps its place when its rows are read again.
- **A gallery** shows the picture (of a File, the file itself), the first page of
  a PDF, or how the note begins, as it reads and not as Markdown. The property a
  card draws is not written under it again; a view need not say so. Pictures
  away from the window are let go, so a list of 1,000 stays quick.
- **Cover and picture** (user, December 26): `cover` (or `banner`) is a band
  above the note; `picture`, `photo`, `logo`, `poster`, `portrait`, `headshot` or
  `avatar` is a tile above the title, over the band's lower edge. Both are
  large: the band 288px high, the tile 232px (208px and 176px on a phone). Both are
  chosen, never typed: a picture of the vault, an upload or a web address, and
  for a cover also a colour or a ready-made one. An empty one is a quiet "Add
  cover". They are not listed among the properties again. A cover whose shape
  does not fit the band is shown whole, on a blurred copy of itself. A picture
  that cannot be found says so. Emptying a property takes its line out of the
  note, here as in a table.
- **Several files in the Explorer** (user, December 25): Ctrl+click picks one
  more, Shift+click and Shift+arrows a range, Ctrl+A every row that is open to
  see; on a phone, hold a row and choose Select, then tap. Move to…, a drag and
  the Trash take all of them, and one Undo brings them back. A move into a
  folder that holds one of the names already moves nothing. Ctrl+Enter and the
  row's menu open a note in the side panel; Ctrl+click no longer does.
- **All notes at once** (user, December 23): a column's menu has "Rename in all
  notes…" and "Change kind in all notes…". Both show what will change first and
  have one Undo.
- **Templates** (user, December 23): **Edit type** lists them with the default
  first and "Make default" beside the others. A type with more than one asks
  which to start from, with the default chosen.
- **Views of an older vault** (December 30): people, gifts, things and cars open
  as a gallery and days as a table there too, once the list is opened. Only
  where the views still stand as the app made them, once per device, with a
  notice and Undo; an order that a person put back stays.
- **Templates of files** (user, December 30): Canvases, Drawings, Tables,
  Artifacts and Files have settings like a type: properties, templates, a
  default and further ones. A template opens as an ordinary file of its kind.
- **A canvas as an image** (user, December 30) is the canvas: its cards are
  drawn as the board shows them at 100%, with tables, names, drawings, bases
  and the dots, whatever the zoom is. Only a page of the internet stands as its
  address, because no app may read what such a frame shows.
- **All tabs at once** (user, December 30): with more than three open notes a
  bin stands before the tabs. Its lid lifts and tilts, the tabs fall in, and
  the home page is left. Reopen closed tab brings them back one by one. On the
  phone it stands in the head of the sheet with the open notes.
- **An object's page** has its type above the title (all of the type, edit the
  type, change the type) and its properties under it, one line each, edited in
  place: a date, options, stars, a link that finds or makes the other object.
  They fold to one line; Settings → Editor puts them in the side panel or hides
  them. Below the text are the objects that link here, by property, and other
  mentions.
- **Edit type** opens beside the overview or the object (a sheet on the phone):
  name, icon, properties with their order and options, templates. A property
  is added to and removed from every object and template of the type. Removing
  one that is filled in lists the notes and what they lose. Every change has
  Undo.
- **Created and Updated** are filled in by the app. **New type** lists both, with
  × to leave one out; in **Edit type** either can be removed. **Add dates kept by
  Frostflake…** there, and **Add dates to the types you have…** in Settings, show
  what changes first; an object that does not say when it was made gets an empty
  Created.
- **Split and merge** are under **More** in **Edit type**: **Split into two
  types…** by a tag, a property or a folder, **Merge into another type…** with a
  row for each property. Selecting objects offers **New type from these…** and,
  for two, **Merge the two…**; a note's menu has **Merge with another object…**.
  Each window says in plain words how many objects change and names them, asks
  about every value that differs, and has one Undo. Open notes follow objects
  that move.
- **A template** has one title, the chip *Title*; the template's own name is in the chip above it ("Book template ·
  Novel"). The text keeps `{{title}}`; only its look changes.
- **Variables** (user, December 28, 2026) are chips with a plain name in
  `--color-variable`, a colour nothing else uses; `{{…}}` is seen only in
  Source. They come from *Insert a variable* above a template, from the slash
  menu, and from *Variable* in the name of a new object and in a property's
  default. Every entry shows what it gives now. A click on a chip changes how
  it is written, or removes it.
- **A new object is made at once** (user, December 28, 2026): it opens as
  "Untitled recipe", then "Untitled recipe 2", with the title chosen. The
  file follows the title once the note is left; a type that names its files
  `{{date}} {{title}}` keeps the day in front.
- **Nothing asks for a name, anywhere** (user, December 30, 2026): *New* in a
  view, a column or a calendar's day makes the object the same way, with what
  its place there says. Only a type with more than one template asks, for the
  template.
- **An object is called what it is named** (user, December 30, 2026): no type
  comes with a pattern around the title; a Workout, which has no title, is
  named by its day. A meeting's day is its property. The pattern that
  the app wrote into older Meeting templates counts as none; one somebody
  chooses is kept.
- **Same names** (user, December 28, 2026): allowed in different folders. A
  link holds the name alone, and the folder only when the name is shared. The
  text never shows the folder; the @ menu, quick open, search and link pickers
  then say type and folder ("Person · People"). In one folder the name is
  refused with a sentence.
- **Converting a capture** picks the type and fills in only what the text
  says, by rules in English and Czech (`inbox-recognise.ts`); what is not said
  stays empty. The first line stays in the text when the name leaves words out.
- **New** scrolls when types are many; **New type** stays in view at its end.

The core design — where definitions live, the schema, creation, base
generation, and errors — is in [objects.md](objects.md).

### HTML files

A plain `.html` file opens as a page with its own look, with **Page** and
**Source** at the top right. The page stands still: its links go only to places in it. If
it has scripts, a line above it says so and offers **Run scripts**; running, it
has **Stop scripts**, and asks before it uses anything in the vault
([Attachments](attachments.md#security)).

### Artifact cards

A card that was open before in this session shows at once what it last showed,
and takes input when its own code has drawn (December 27).

An artifact card shows the rendered card and its controls only. It no longer
offers a "See raw text" disclosure (user, December 19). The Markdown source of
the underlying note stays reachable in the note's own Source view — open the
note, then choose **Source** in the note header (also available as the
`view-source` command). Under system reduced motion or the app's reduce
setting, Hearth stops the ember animation and keeps the motes visible as a
static warm glow at fixed, spread positions.

A card can follow an artifact of the vault: it then always runs the file as it
is now, and its menu has **Open the artifact**, **Follow another artifact** and
**Stop following the artifact**; a card with its own page has **Follow an
artifact**. A changed page that asks for more access waits: the card names what
is new and has **Run the new version**. A card that stopped always says why,
with the line for an error in its code, and has **Run again** (December 24;
[Hearth](design/hearth.md#cards-that-follow-an-artifact-december-24-2026)).

### Welcome

- **Two surfaces.** The notebooks stand on a page of snow, the other ways in on
  a winter morning beside it; on a phone the morning is a strip above and the
  ways in are a panel below. The kit is `welcome-art.tsx` and `welcome.css`.
- **The landscape** stands here and in Settings → About: one high faceted peak,
  two paler ranges in mist, folds of snow and a few pines, lit from the moon's
  side, in the theme's colours. Its shape decides how the mountains are put
  together: beside the notebooks, a tall window, a phone's strip, a long low
  band. No mountain stands behind words. Snow falls in three depths, from above
  the edge to the ground; it stops with its setting, with reduced motion and
  while the window is hidden. It is drawn after the screen's first frame.
- **Notebooks first.** The one opened last is large, with its cover, when it was
  opened, and Open. The next ones are rows; Show all opens the rest. "…", a
  right click or a long press gives Open and, on the desktop, Remove from this
  list and Move to trash…, on the web and Android Delete…. Move to trash and
  Delete are red in the menu and in the confirmation in the same place, which
  names the vault. Delete says that it cannot be undone.
- **Other ways in**: New notebook, Open a folder, Join a synced notebook,
  Import notes…, Restore a backup (apps only), Snowbox. With no notebook yet, the screen offers a notebook of
  objects, Snowbox and, smaller, My own way.
- **Snowbox** is the sample notebook. It is made once and opened after that;
  one made under its earlier name, Guide, opens too.
- **A folder** opened for the first time asks once how: read and edit, or only
  read. The answer belongs to the folder.
- **Keyboard**: the arrow keys go to what stands next, Escape goes back a step,
  and the focus returns to where the step was entered. Movement is short and is
  gone when the system or Settings asks for less motion.

### A new notebook and import

- **New notebook** asks what kind it is with two cards: Objects (recommended,
  larger) and My own way (an empty folder notebook). The recommended card is
  chosen to begin with. No step moves the mark.
- **Import** has three steps, then runs. *Source*: the folder or ZIP, the name
  of the new notebook, and Turn it into objects (recommended) or Keep it as it
  is. *What your notes are* (objects only): a card per type with a checkbox,
  the number of notes, the reasons in plain words and a few examples. Change
  opens its names, putting it together with another type, splitting it, its
  properties, and its notes one by one. Weak suggestions stand under Less
  certain, switched off; notes that fit two types stand last, as plain notes.
  *Ready to import*: how many of each, then folded lists of every change and
  everything left out. A file that could not be read is never folded away.
  On a phone, Android's own dialog chooses the folder or ZIP; the app then
  copies the notes into its cache (the count of files runs, Stop ends it) and
  imports that copy, which goes away afterwards. Only the notebook's name is
  asked for: the app keeps its notebooks itself.
- Back keeps every answer. Nothing is written before Import.
- An import begun in Settings ends the same way as one from the welcome screen:
  Open the notebook goes to the imported one, Stay here goes on with the open
  one. The notes are always in a new notebook.

### Backups and the way back

- **Settings → Safety → Daily backup** (desktop and Android) makes one checked
  ZIP a day while the notebook is open, whatever is on the screen, in a folder
  outside the notebook. Each notebook has its own choice and its own files:
  `frostflake-backup-<name>-<mark>-<day>.zip`. Only the oldest of the same
  notebook are removed; other files, and ZIPs of older versions, never.
- **Said quietly**: a notebook without a backup has a small dot beside Safety
  and one line there, "This notebook has no backup", with Set up and That is
  fine. The second one, or switching the backup off, ends it for good. The same
  place says when no backup has succeeded for three days. Nothing pops up.
- **Restore a backup**, on the start screen and in Safety, takes a daily backup
  or an export. The whole ZIP is read and checked first; then the number of
  notes, the size and the day of the last change are shown, with a name for the
  notebook. It always becomes a new one: a name that is taken gets a number,
  and nothing that is there is written to. What this device cannot hold is
  named. Sync is not set up in it.
- A half-written backup or restore never counts: it is removed, and the user
  is told.
- On Android the folder belongs to the phone, not to the app, so the backups
  stay when the app is removed.
- A browser cannot do either; it has Back up now, a download.

### Settings

**Vault → Export my vault** saves everything as one ZIP: also folders the daily
backup skips (`.git`, `node_modules`, caches) and hidden files, without temporary ones; "Include
the Trash" is a choice. "Exported and checked" appears only after the finished
ZIP was read back against what was put in. An older ZIP or a backup is never
removed or written over. In server mode the vault is on the server and this is
not offered.

Pages stand in groups (`settings-catalog.ts`); a page an app adds lands in its
group by id, and an unknown id shows under More, so nothing is ever hidden:

| Group | Pages |
| --- | --- |
| Look & writing | Appearance (colors, size and movement), Workspace (home, effects, side panel), Editor (note text, display) |
| Notes | Daily notes, Tasks, Inbox, Objects, Files (attachment and Excalidraw folders) |
| This vault | Vault (details, conventions, import), Sync, Safety |
| AI & privacy | AI (when an app provides it), Privacy (remote content, artifact permissions) |
| (no title) | Keyboard (not on phones), About |

- **Cards and rows.** Related settings share a titled card. A row has a name, a
  hint only where the choice needs one, and its control. Each page, or each
  card where they differ, says whether it applies to this device or this vault.
- **The same on the user's own devices.** With direct sync, settings go between
  the devices marked "Mine", never into the vault. Each setting has the time it
  was chosen and the newest counts, also after both were offline. A device that
  joins takes over what is there, defaults included. If it has at least as many
  choices of its own, other than those there, as there are, as a PC that joins the group a new phone
  made, they fill in what is not chosen there. Then the pages say "Shared
  with your other devices", and Appearance starts with one line and the switch
  "Use own settings on this device"; turning it off takes over the shared ones.
  Folders (attachments, drawings, daily notes and their format and template,
  processed captures) and the writing column are each notebook's own and go only
  to devices that have it. The start page counts for window and phone once it is
  chosen; until then each has its own default. Each device keeps to itself:
  interface text size, Reduce motion, panels, permissions, backups, MCP and the
  search model. How it works: [your own devices](design/ai-workspace.md#your-own-devices-december-27).
- **Dates** (Appearance): a short and a long form, each shown as an example.
  The system's locale is the default (`date-format.ts`). They change only what
  is shown, never a file name or a property.
- **Objects** uses the whole page.
- **About** also has the updates, the same in every app: the version that runs,
  "Check for updates" with what came of it, the channel, the switch for
  automatic updates and what changed. A package that does not update itself says
  where its versions come from. When a version waits, one small notice says
  "Update ready" with Restart (Install on Android) and Later; it also says why
  when a restart did not happen (docs/updates.md).
  At its end, closed, "Does something move unevenly?" records for up to 30
  seconds how evenly the app moves and gives a text file of times, without text,
  names or paths. Its bar lies over everything, at the top on a phone.
- **About**: logo, motto, source code, "Built with love in the EU",
  report a bug, suggest a feature. Links open in the system's browser.
- **Search** above the pages finds a setting by its name or a related word,
  opens its page, marks the row and focuses its control.
- **Color scheme** is a grid of small pictures in its own scrolling box, with a
  search. Light and Dark keep a scheme each, and a list offers only schemes that
  have that mode. A choice applies at once; a note says so when it is for the
  mode not shown now. A scheme is one entry in `THEMES` (`theme.ts`), data only:
  notes, code, Hearth, graph, canvas, tasks, tables, diagrams and AI follow it.
- **Adding a device** (`pairing.tsx`, December 24). On both devices the user
  chooses "Show a code" or "Scan or type a code" (without a camera "Type a
  code"), and numbered steps say what to do on the other one. The first shows a
  QR code and the same code to type, with the time left. A code waits for its
  relay and says so; a new one comes by itself when the relay changes. Three
  steps are always visible: Find it, Confirm, Copy notes. Nobody is asked how to connect. Both screens show the same number
  and each person confirms. A search ends after 30 seconds and counts down. A
  failure names what happened and lists what to do, most likely first, from what
  both devices know (VPN, local-network permission, relay, expired or wrong
  code), with Try again. If the relay was the way, the confirm screen says it
  stays in use and where to turn it off.
- **Joining needs no vault.** The start screen has "Join a synced notebook"
  beside making and opening one, at the same size. The notebook's folder is made
  only once the other person confirmed.
- **Private session** ([private-session.md](private-session.md), December 30).
  "Private session", the last way under "Join a synced notebook" on the web, opens a page with one sentence,
  two steps, the QR code and the code, Back, and a way to the mode for a vault
  with an own server. On the device it stands beside Add a device. The question
  there shows the number, 1, 4, 8 (chosen) or 24 hours, "Only read, change
  nothing" and what the session cannot do; Allow and Do not allow. A new device
  that comes in through this button is called that, with a warning. During the
  session a bar stands above the app: whether everything is on the devices, the
  time left and End session; a line below it when no device can be reached or
  there is no connection. The editor's own "Saved." is left out, because here it
  would mean only the tab. End session asks, names what is not saved and offers
  to copy it. The page after the end says why it ended, and keeps unsaved
  changes to copy until they are removed. Sessions are listed under the devices
  with End now and are not counted as devices.
- **Links** ([links.md](links.md), January 1, 2027). "Share…" in a note's menus
  (Explorer, tab, editor, phone) and "Invite to this notebook…" and "Share a
  note…" under Links in Settings → Sync open one dialog: what is shared with the
  list of files, for how long (1 day chosen), only read (chosen) or write, and who
  gets in: I allow each (chosen), password, or anybody, with a warning. Then only
  Copy link and Done; the link itself is never shown. Each link on the list says
  what it gives, until when, who is connected, Copy link (on the device that made
  it) and End now. A guest who waits is a card in the corner with their number,
  Allow and Do not allow; it does not stop the work. The guest's page and bar are
  those of a private session with "the owner" for "your devices". A guest of one
  note is offered nothing that makes, moves or deletes a file.
- **Private session through an own server** ([web-server-mode.md](web-server-mode.md#ui-copy),
  December 31). The same page, bar, questions and words as the private session
  above, with "your server" where that says "your devices". It adds the fields
  for the link and the code, the files on their way, a notebook that is too
  large, Try again when the server cannot be reached, and **Stay longer** in the
  last 15 minutes, which takes a new link and code while the notes stay open.
  Changes held after the time ran out can be sent by starting again.
- **Restore from the recovery kit** takes the 24 words or the passphrase; only
  kits from before December 24, 2026 with a passphrase need both.
- **Saved settings** keep their keys when a setting moves to another page.
- **Sync** (`sync-page.tsx`, `sync-view.ts`) opens with one card that says how
  sync is doing: synced, waiting, offline with the next try, or stopped with
  the reason. Conflicts, a server restore to confirm and files that are too
  large stand at the top, never in a fold. While sync is off there are three
  choices: set it up here, join a synced notebook, restore from the recovery kit.
  Setting up then asks where (between my devices or a server). Setup shows its
  steps. Below come Devices, with Add a device in the same card, and What syncs.
  Changing the way, or turning sync off and on, is the same on the web: every
  tab of the vault follows.
  With device-to-device
  sync each other device has Remove, which asks first and offers the devices
  that one added. A removal that could not be saved stays in the status card
  until it is. On an Android phone the card "While the app is closed" follows:
  Sync while the app is closed (off at first), and once on, Only on Wi-Fi and Only
  while charging. Switching it on asks for notifications; when they are refused
  the card says that sync goes on unseen. A pause made in the notification is
  shown with Resume. On the desktop, "Outside your home network" follows: Off,
  Frostflake relay or Own relay. Nothing is marked until the user chooses, and a
  line says that adding a device then also tries the Frostflake relay; a pairing that
  needed it turns it on and says so. With Off or an own relay it is never used. Own relay opens three steps (what you need and your
  domain; the file and two commands for the server; paste the link, tested
  before it counts) with a way straight to the last step for the next device.
  Once on, it shows the relay's host and state, never the link. "Your own server"
  comes next, on every platform: one step, Also use my server, with the address
  and a code (only the first device needs one) and the command that prints it.
  Then one line says how the server is and when this device last synced through
  it, with Turn off, and Connect again when a new code is needed. While the
  server works, nothing says that the app waits for other devices. The device map, key fingerprints, own file rules, values by hand and details
  are folded.

## Mobile

Made for one hand (user, December 22, 2026): everything used often sits at the
bottom, every menu is a bottom sheet, and Android's back steps out of one
thing at a time. Android and the mobile web share it. Styles: `phone.css`.
The Android app draws from edge to edge: the page keeps its controls clear of
the status bar, the gesture bar and the keyboard, whose sizes the window tells
it (`--safe-top`, `--safe-bottom`, `--keyboard-inset`).

- **Dock**: Home, Explorer (Objects in an object notebook), the add button,
  Tasks, Daily. When Tasks or Daily is off, Inbox takes its place. Inbox, AI
  and Graph are tiles on Home. Nothing is without a way to it.
- **Home**: Quick access (tiles, pinned notes, notes opened last) or Hearth.
  In Hearth a card's ⋯ menu, Add a card and its setup are bottom sheets.
  The phone keeps its own choice, Quick access unless Hearth was chosen: Home
  → More → Home page, or Settings → Workspace on the phone. Hearth's cards stay
  saved either way. "Find a note" sits above the dock. More also has Settings,
  Trash and Sync.
- **Explorer**: the tree with Files / Tags / Databases at the bottom. New
  folder, base, drawing and import are in More. A long press opens a row's
  actions in a sheet. Every file can be renamed, moved and deleted, a picture
  or a PDF like a note: links, properties and canvas cards follow it, Undo
  brings it back, and Trash lists it. An object notebook shows its types as tiles with counts;
  kinds without a file are folded. A type's list has "New <type>" at the bottom.
- **Note**: the title appears in the top line once it has scrolled away,
  beside the save and sync state. The bottom bar has Back, Tabs, AI (Search while
  no model is set up), add, Links with the backlink count, and More. Under the title
  one chip opens the properties in a sheet; an object shows its type above the
  title and its properties under it.
  Opening a note with text does not bring up the keyboard; a tap starts writing,
  and the line written in stays above the toolbar and the keyboard: after Enter
  and paste, when the keyboard opens or grows, and in Source and Daily.
  A note scrolled by hand stays there until something is written. Holding a
  block's handle lifts the block; it follows the finger, the note scrolls at its
  edges, and a line shows where it will land. A tap on the handle opens its menu. In the menus a
  touch chooses only when it is lifted where it was put down; a finger that moves
  scrolls, also one that starts on a handle or below the last block, and opens no
  keyboard. The margin left of a note's text is 28px (the right one 16px), room for
  a finger; the handle's touch area is the
  whole margin, 44px high beside a paragraph, and reaches 8px into the start of
  the line; while the note is being written in it stops at the text, so the
  caret can be put before the first letter. In a list it is one item high.
- **Open notes**: every opened note stays open, as a tab does on the desktop.
  Tabs, with their number, is in a note's bottom bar and beside "Find a note" on
  Home. Its sheet lists them: a tap goes to a note, the cross closes it, and
  "Open another note" opens Search. They are still open after a restart, which
  starts on Home. The desktop keeps its own list.
- **Toolbar**: on the keyboard, edge to edge, in place of the bottom bar while
  writing; the same for Preview and Source. Three states: one row, two rows,
  every tool with its name. Insert, Style and block, and Link open sheets. It
  slides up with the keyboard and grows and shrinks without a jump; with reduced
  motion it is there at once. Insert → All blocks is a sheet of the same kind, in
  groups; the slash menu typed in the text stays beside the line, whole between
  the top of the screen and the toolbar.
- **AI on a note**: a sheet with the note attached; Full screen goes to the AI
  screen and back returns to the note. Changes still ask first.
- **Search**: the field is on the keyboard and the best result right above it;
  one row per note, matches marked, then commands (`/` lists them all). The
  filter button opens Deep search with what was typed.
- **Add**: with an Inbox, quick capture in one field; unsent text stays on the
  device until it is saved. Below it, the other things to create. Without an
  Inbox the button opens that list.
- **Quick capture outside the app** (Android): one tap on the home screen
  widget, or a long press on the app's icon, opens a small native sheet with
  the keyboard up; the page does not start. It names the notebook it saves to.
  Save, Back and a tap outside all save; only the cross throws away, after
  asking. Text and files shared from other apps open the same sheet. Until a
  capture is in the Inbox it stays on the phone, and the message after closing
  says which of the two happened. Settings → Inbox puts the widget on the home
  screen: one cell wide and two high, Write above Photo. Made wider, it shows
  them side by side.
- **Dictation** (Android, quick capture): the microphone button turns speech into
  text with Android's own recognition, where the cursor stands, and the words are
  saved as they come. It goes on sentence by sentence until a second tap, silence,
  typing, or leaving the sheet. The microphone is asked for at the first use. The
  phone's own recognizer is used where there is one for the language; otherwise a
  window says first that speech may leave the phone, once. While it listens a line
  says which of the two it is. Frostflake keeps no recording.
- **Widgets** (Android; user, January 2, 2027): quick capture, Tasks, Today's note,
  Note and Shortcuts. Each one placed is set up on its own, on a screen that opens
  when it is added and again with a long press on it. The screen shows the widget as
  it will be, with "What it shows" above "Look". Nothing is kept before Save, and
  closing it while adding adds no widget. A widget nobody set up is as it always was.
  - **Every widget**: the notebook (the one opened last, or a chosen one), theme
    (System, Light, Dark, and the phone's colors since Android 12), how see-through
    the background is, and the text size. One row high, a widget is a bar with room
    above and below it.
  - **Tasks**: Open, Today & overdue, Upcoming, one tag or one folder, grouped as in
    the Tasks view. Done tasks: those completed today, in a group at the end. The box
    ticks a task, also with the app closed, and ticks it back for half a minute, until
    the list is made again; the words open the task's window in the app, + the form
    for a new one, the title the Tasks screen.
  - **Today's note**: its text, with boxes to tick. + opens quick capture for it, a
    tap opens the note. Looking at it makes no note: that is the first line added.
  - **Note**: the text of one chosen note; every box in it can be ticked, whether it
    is a task or not.
  - **Shortcuts**: up to 12 notes with their icon and the colour of their type; next
    to each other in one row, below each other when higher.
  - **Quick capture** saves to the Inbox or to today's note, at its end, with photos
    under the words. Its looks and buttons are the user's choice: writing and the
    camera, no microphone ([#390](https://github.com/ondreu/frostflake/pull/390)).
    Where the day's note cannot be made, or the notebook keeps its daily notes
    elsewhere than Frostflake is set to, the capture goes to the Inbox and says so.
  - A line that changed since the list was made is not ticked: the widget says so and
    shows it as it is. A notebook that was taken out, cannot be reached or read, and a
    note that was moved or deleted leave only a message that says it, and a tap leads
    to where it can be put right. What has no room is counted ("4 more"); widgets do
    not scroll.
  - The lists are made again after a tick, a capture, after the app was in front and
    after midnight. What sync brings while the app is closed shows with the next of
    these: a widget never wakes the phone for it.
  - Settings puts them on the home screen: Inbox, Tasks, Daily notes, and Workspace
    for Note and Shortcuts.
- **Reminders** (desktop and Android; user, December 30): Settings → Tasks →
  Reminders, off until switched on, each device for itself. The user picks the
  dates that count (due, scheduled, start) and what comes: a daily summary, a
  notification for each task on its day, each at a time the user picks, and
  one at the time of each task that has a time (these three in any mix). The
  summary says how many tasks the day has and how many are overdue, and names
  four; a day without any has none. More than six single ones at once end in
  one for the rest. Each comes once a day; a device that was off tells it as
  soon as it runs. A click opens the task, or the Tasks screen. They are for
  the notebook opened last. On Android they come with the app closed, too,
  within some minutes of the time, or to the minute once the user
  allows alarms in Android's settings ("To the minute"); on a computer Frostflake has to run. "Show
  one now" tries it. The web app sends none.
- **Photo** (Android): in the capture sheet the camera button takes a photo
  into the capture. In a note, Insert → Take a photo puts it at the caret, in
  Preview and in Source (second toolbar row). If the note cannot take it, it goes to the
  Inbox and the status says so.
- **Back** (user, December 23): keyboard, then sheet or dialog, then every
  screen the way it was reached (notes, Search, dock tabs), then Home; on Home
  the app says that another Back leaves it, and one within 2.5 s does. Home in the dock starts over: nothing is behind it.
  A note chosen in Search takes Search's place.
- **Graph, Canvas**: full screen. **Settings**: full screen, search and the
  same groups as a list; each category opens as a nested page with a back button,
  and Back returns to the list first. The phone has no line width setting: a note
  always has the whole width.

## Delivery order

1. Tokens and the desktop shell (this file's look: four panels, no top bar,
   sidebar structure, context panel, agent dock placeholder).
2. Context panel content (card, properties, backlinks, similar).
3. Tasks (parser for the Tasks plugin's Dataview format in the core, then
   list, board, matrix, query block).
4. Daily (editor, outliner, carry-over) and Inbox (base and settings).
5. Objects (settings, templates, bases).
6. Mobile dock and toolbar states.
7. Agent chat over MCP.
8. Slash menu and @ menu in the rich editor (after the Tiptap slice merges).
9. Excalidraw drawings compatible with the Obsidian Excalidraw plugin (built December 10 on `claude/inspiring-brown-4uek9d`; see `docs/excalidraw.md`).
10. Version history per note, from the versions sync keeps.

## Fidelity backlog

The user's Linux review of December 10 (51 findings) is planned in
[ui-review-2026-12-10.md](ui-review-2026-12-10.md); where it differs from
this file, the review wins.

User decision, December 9: usable UI first, refinement later. After the
feature slices land, each screen gets one pass against the prototypes with
side-by-side screenshots. Known gaps so far:

- Phone: pill shapes differ from `mobile.html`; Home lacks the Files / Tags /
  Objects switch and the folder controls; some buttons and the toolbar are
  too large.
- Shared: control sizes and pill radii across the phone dock, toolbar and
  pills (fix once in the shared styles).
- Placeholders: controls whose feature is not built yet appear disabled so
  the layout matches the draft.
- Phone, first APK install (user, December 10; overall "very good for a first
  install"): UI behaviour needs tuning; Settings is a dialog window instead of
  nested full-screen pages; positions of buttons and switches; help texts.
- Daily notes and object types: Settings asks for a template path inside the
  vault. It should also offer picking fields (properties) and creating the
  template from them in place, not only naming an existing file.
