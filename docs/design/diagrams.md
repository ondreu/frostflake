# Diagrams: Mermaid and drawings

Agreed with the user on December 21, 2026. This is the contract for the
`claude/diagrams-N` branches. The core behind it is described in
`docs/mermaid-editor.md` and `docs/excalidraw.md`; neither file format changes.

## Goal

Someone who has never seen Mermaid or Excalidraw builds a five-step flowchart
with a decision, or makes a sketch, inside a note, on a desktop or a phone,
without help and without touching source.

## Decisions (user, December 21)

1. Mermaid opens as a centre-pane tab, like the Grid. Until the Grid's tab
   lands on `main` it stays full screen, so two branches do not change the tab
   code at once.
2. Source saves by itself; there is no Apply button.
3. A node's internal name (`A`, `n1`) moves under More. The function stays.
4. A new drawing is named after the note it is made in, not by a timestamp.
   The folder setting is unchanged.
5. The Excalidraw library moves under More. Nothing is removed.
6. The accented-text fix ships at once, apart from the rest.

## Where it started (`41bee66`, paths in `packages/ui/src/`)

| | Mermaid | Drawings |
| --- | --- | --- |
| Create | `/` menu inserts a sample (`slash-menu.ts:49`) and opens the editor (`rich-editor.tsx:3714`) | `/` menu creates a file and embeds it (`rich-editor.tsx:3684`); New menu (`explorer-controls.tsx:55`) |
| Show | Rendered by Pele (`mermaid-view.tsx:85`) | Simplified static SVG (`drawing-embed.tsx`, `excalidraw-view.tsx`) |
| Open | Options menu, Visual editor (`mermaid-view.tsx:110`), full screen | Click the picture; it replaces the note in the same tab (`editor.tsx:693`) |
| Save | Each operation at once (`rich-editor.tsx:2925`); source through Apply (`rich-editor.tsx:2951`) | 800 ms after a change, with conflict recovery (`drawing-editor.tsx:101`, `:169`) |
| Phone | The same dialog with stacked controls | Fills the screen (`ui.css:748`) |

Problems seen in the browser, Mermaid:

1. The editor draws its own layout: no groups, no arrow labels, cut text.
2. The label field loses focus after each letter, so typing is lost.
3. Inserting a diagram above another one opens the other one.
4. Deleting the second of two parallel arrows deletes the first.
5. Renaming a node to a name with a space writes source that does not render.
6. Escape drops unsaved source.
7. Save errors go to the status line behind the dialog.
8. "Node", "Name" and "Reload" need prior knowledge; two close buttons; on a
   phone the controls take about a third of the screen.
9. Diagram types other than flowcharts get a text field without a preview.

Drawings: an empty drawing shows as one line of small text; the name is a
timestamp repeated in a large heading; the embed loses the hand-drawn look and
says so above every drawing; Excalidraw's colours do not match Glacier; there
is no obvious way back to the note.

## Mermaid

Two steers from the user on December 21 widened this part: anyone can build any
kind of Mermaid diagram, and the picture itself is edited, by clicking, typing
and dragging, not only through a side panel. Someone who sees it for the first
time has a neat diagram within a minute.

**Start.** `/mermaid` shows every kind of diagram (29) as a picture with a plain
name. The picked one opens as a finished example; "Clear the example" leaves
one part of it, ready for typing.

**On the picture**, the same one the note shows:

- One line above the picture says what can be done next.
- Click picks. Double click types where the words stand. Enter saves; Tab saves
  and adds the next part, so a flowchart is a few words and Tab.
- `+` under the picked part adds the next one, already connected. Dragged to
  another part, it connects to it.
- A small bar beside the picked part has its shape, line or number, and Delete.
  On a phone the bar keeps one place at the bottom.
- Dragging does what the kind of diagram means by it: connect two boxes, move a
  box into or out of a group, move an arrow's end, put messages, cards, ideas
  and tasks in another order, or change a number (bars, lines, points, pie
  slices, radar curves, faces, the start and length of a task). The picture
  follows while dragging.
- "+ Arrow" asks where it starts and where it goes.
- Touch: a finger picks first, then drags what is picked.
- A text written over several lines keeps them: it is one text, and its field
  shows every line (Shift+Enter in Details adds one).

**Details**, closed until asked for: all parts as a list with a form for each,
what belongs to the whole diagram (title, direction, axes), and the source.

**Save as PNG or SVG**, from the editor and from a diagram's menu in the note:
light on white, sharp enough for print, readable by any program.

**Saving** is automatic, also on close. A change made elsewhere is never
overwritten: the editor asks which version to keep.

**Nothing is lost.** The diagram stays text; the editor knows where each part
stands in it and replaces only that. Lines it does not know are listed and
open in the source. An edit is accepted only when the result reads back as
meant and still draws; several ways of quoting are tried. A mistake typed in
the source keeps the last good picture and says what is wrong.

## Drawings

Excalidraw and the Obsidian-compatible files stay; what surrounds them changes.

- Create: `/drawing` creates the file, embeds it and opens it, named after the
  note ("Pump – drawing"; a taken name gets a number).
- Tab: the drawing gets its own centre tab; the note stays open in its tab.
- Top bar: one line with the way back to the note, the name (click to rename)
  and the save state. No large heading.
- Toolbar: Excalidraw's own, in Glacier colours; the library and rarer tools
  under More.
- Embed: the hand-drawn look, no notice, Edit on hover. An empty drawing shows
  a framed "Empty drawing – click to draw".
- Start: a new drawing has the pen in hand, so the first stroke draws.
- Menu: Save as PNG or SVG, the library, and the tools seldom needed.
- Phone: full screen, main tools at the bottom, two fingers to move and zoom,
  Back returns to the note.

## Phases

The pull request carries before/after screenshots (desktop and phone, light and dark),
a browser scenario that fails before the change, unit tests for logic, and a
byte-preservation test: only that diagram's fence or file changes. New
libraries load lazily; `WEB_BROTLI_CAP` is never raised.

All of it is one pull request (user, December 21):

| Part | Done when |
| --- | --- |
| Source patch in bytes, CRLF kept; Mermaid problems 2 to 7 | Each has a test that failed first |
| Every kind of diagram built, and edited on the picture | The five-step scenario works without source, by mouse and by touch |
| Drawings: names, way back, slim bar, empty state | Create, draw, return and see it in the note |
| Drawings: hand-drawn embed, colours, phone tools | The embed matches the drawing in light and dark |

The move of Mermaid into a centre tab follows once the Grid's tab is on `main`.

## Out of bounds for these branches

The Grid and in-note tables, the canvas, settings, the side panel, and the rich
editor's input path. `rich-editor.tsx` changes only in the few lines that open
or embed a diagram.
