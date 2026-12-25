# Interactive note graph

Approved source: the Graph tab in `docs/design/examples/standalone.html`
(`interactiveGraph`, `startForce`, `canvasView`'s Filter/Fit toolbar). This
note records the implementation contract for task E of the December 14 triage.

## Intent and scope

The graph must behave like the draft: notes move under forces, dragging and
panning work, hover highlights neighbours, clicking a node opens the note, and
filters and force sliders live in a working toolbar. The "Graph relationships"
list is removed; the node buttons remain the accessible equivalent.

## Approaches

1. Extend the SVG renderer and the existing O(n²) `graph-layout.ts`. Rejected:
   SVG node/label elements and per-frame React state do not scale to 2,000
   nodes, and the current layout is a one-shot static computation.
2. Add a graph layout crate compiled to WASM. Rejected: it grows
   `pkm_web.wasm` past `WEB_BROTLI_CAP` and needs ABI/host changes.
3. Chosen: a small, self-contained TypeScript simulation (seeded PRNG,
   Barnes–Hut repulsion, link springs, centre gravity, collision resolution)
   in a lazily imported chunk. Canvas 2D draws edges and nodes; a transparent
   SVG layer holds one focusable circle per node for hit testing, keyboard and
   automation. No new dependency, no core/WASM change.

## Contract

- Scope: this note (local, with depth 1/2/3) or whole vault.
- Interaction: drag a note (it follows the pointer, the others make room), pan
  the background, zoom with the wheel or two fingers at the pointer, hover or
  focus to light up neighbours, click or Enter to open the note.
- Fit: every note is kept in view, above the legend, until the person zooms,
  pans or moves a note; the Fit button returns to that.
- Color: by top folder (default), by first tag, or none. Up to eight group
  colors, the biggest groups first, the rest plain. The legend names them and
  picks one group out. The open note and the note in focus have a ring, not a
  color of their own.
- Areas (Customize, Look): each note owns the ground nearest to it, up to a
  limit, tinted with its group's color. The grounds touch, so the graph is one
  body; its outer edge is trimmed to a smooth outline. A note not created yet
  stands on the ground of a note that links to it; a note without links has no
  ground. A weak pull keeps the notes of a group together, weaker than links.
  Over 1,000 notes the areas appear once the notes stand and are painted once.
- Pointing: links light up after 110 ms on a note (80 ms from another one) and
  are let go 220 ms after the pointer left. Every note, link and name has an
  eased value of its own (`graph-motion.ts`), so no frame changes the whole
  picture. The fades stay with reduced motion: a jump there would be a flash.
- Names: Auto shows those that fit without covering one another, the best
  linked first; also All, and On hover. From far the areas show group names.
- Customize: one panel beside the graph (below it on a phone), so a change is
  seen while it is made. Look (color, names, note size, link width, arrows),
  Show (similar notes, notes not created yet, notes without links,
  attachments), Layout (repulsion, link length, link strength, pull to center;
  in percent of the usual; or the snowflake below), and only these folders or tags. The choices are
  kept on the device, the folder and tag filters are not.
- The page is called Flake. As a snowflake (Customize, Layout, Shape) the best
  linked note is in the middle and every other note has a place on one of six
  equal arms, next to the notes it links to. There is nothing to push or pull,
  so those sliders are hidden. The same graph always gives the same snowflake.
- Similar notes come from the search model once it has read every note, else
  from the words notes share. They are lit for the note in focus, or always.
- Colours and shape come from tokens; both themes. With reduced motion only the
  finished layout is shown. At rest or behind another tab the graph does no work.
- 2,000 nodes render in one canvas.
