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
- Interaction: drag a node (pins while dragging, reheats on release), pan the
  background, wheel zoom, two-pointer pinch zoom, Fit, hover/focus neighbour
  highlight, click/Enter opens the note.
- Filters panel: tags, folders, orphans, attachments, ghost nodes, similar
  edges; sliders for repulsion, link distance and gravity. Controls are
  reachable by pointer, keyboard and touch at desktop and 412 px phone width.
- Colours and shape come from Glacier tokens; both themes and both densities,
  reduced motion pauses the continuous simulation. Titles use `t()` keys with
  English defaults.
- 2,000 nodes render in one canvas; fps is measured by a fixture test.
