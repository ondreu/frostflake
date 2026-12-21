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

**Editing happens on the rendered picture.** Pele marks nodes, arrows, arrow
labels and groups with `data-id`, so the editor and the note show the same
diagram.

- Open: select the diagram and press Edit, or double-click it. Phone: tap, Edit.
- Add: `+` on the selected node adds a connected node with its text ready for
  typing. "Add box" adds a separate node.
- Rename: double-click and type on the picture; one write when typing ends.
- Connect: drag from a node's edge to another node. Phone: Connect, then tap
  the target.
- Selected node: Shape (eight common shapes, then More), Group, Delete.
- Selected arrow: Label, Style (solid, dotted, thick, no arrowhead), Delete.
- Direction: all four, in one menu.
- Source: beside the picture on a desktop, a tab on a phone. Selecting a node
  marks its line.
- Saving is automatic, also on close. Undo goes one step at a time.

**Syntax the visual editor does not know is never lost.**

- Every visual edit is a core operation (`planMermaidEdit`): a byte patch
  inside that one fence.
- Parts the core model does not know still show in the picture. Selecting one
  offers "Edit in source" and goes to its line.
- With a mistake in the source, the last good picture stays, dimmed, with the
  error and its line. The text is saved all the same.
- Other diagram types open with source and live preview. Sequence diagrams get
  visual editing next.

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
- Phone: full screen, main tools at the bottom, two fingers to move and zoom,
  Back returns to the note.

## Sketches

```
MERMAID, DESKTOP
+ Pump | Pump: diagram x +
+--------------------------------+----------------------+
| undo redo  + Add box  Direction v          [Source]   |
+--------------------------------+----------------------+
|        [Shape v Group Delete]  | flowchart LR         |
| (Order)-->[ In stock? ]+-->(Ship) A[Order] --> B      |
|                 | no           |> B{In stock?}        |
|                 v              |  B -->|no| D         |
|             [Reorder]          |                      |
|                      - 100% +  | Saved                |
+--------------------------------+----------------------+

MERMAID, PHONE              DRAWING, PHONE
+--------------------+      +--------------------+
| < Pump   undo redo |      | < Pump   undo redo |
| [Picture | Source] |      |                    |
|     (Order)        |      |     (  Tank  )     |
|        v           |      |                    |
|   [ In stock? ]+   |      |                    |
+--------------------+      +--------------------+
| Text Shape Link Del|      | select pen box ... |
+--------------------+      +--------------------+

DRAWING, DESKTOP
+ Pump | Pump - drawing x +
+-------------------------------------------------------+
| < Pump     Pump - drawing                       Saved |
|           select box diamond ellipse arrow pen ...    |
|                  ( Tank )--->                         |
+-------------------------------------------------------+
```

## Phases

Every PR carries before/after screenshots (desktop and phone, light and dark),
a browser scenario that fails before the change, unit tests for logic, and a
byte-preservation test: only that diagram's fence or file changes. New
libraries load lazily; `WEB_BROTLI_CAP` is never raised.

| PR | Content | Done when |
| --- | --- | --- |
| 0 | Source patch in bytes, CRLF kept | CI green |
| 1 | Mermaid problems 2 to 7 | Each has a test that failed first |
| 2 | Editing on the rendered picture | Editor and note show the same diagram, with groups and labels |
| 3 | `+`, typing on the picture, connect, shapes, arrows | The five-step scenario works without source |
| 4 | Source alongside, autosave, every diagram type with preview | Broken or unknown syntax is never lost |
| 5 | Mermaid on a phone | The scenario of PR 3 works by touch |
| 6 | Drawings: own tab, slim bar, names, way back | Create, draw, return and see it in the note |
| 7 | Drawings: hand-drawn embed, colours, phone tools | The embed matches the drawing in light and dark |
| 8 | Visual sequence diagrams | Add, rename and reorder participants and messages |

The move of Mermaid into a centre tab follows once the Grid's tab is on `main`.

## Out of bounds for these branches

The Grid and in-note tables, the canvas, settings, the side panel, and the rich
editor's input path. `rich-editor.tsx` changes only in the few lines that open
or embed a diagram.
