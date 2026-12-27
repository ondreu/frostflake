import type { Curve, Rect } from "./canvas";

// Movement on the canvas. The view draws every card and edge where it belongs;
// this only decides how what is on the screen gets there. A card dragged from
// one grid line to the next, an undo, or an edge that takes another side of a
// card closes the distance over a moment instead of in one step. The pointer
// is never waited for: the target moves at once, the picture follows.

/** How quickly the picture closes in: after each such time, a third is left. */
const FOLLOW = 38;
/** Nearer than this, in canvas units, is there. */
const NEAR = 0.25;
const PLACE = ["x", "y", "width", "height"] as const;

/**
 * An edge: what its curve is between two cards, and a key that changes when it
 * leaves by another side. With `ends` its curve depends on those two cards
 * alone, and is worked out again only when one of them moves.
 */
export type GlideEdge = { id: string; key: string; ends?: [string, string]; curve: (box: (id: string) => Rect | undefined) => Curve | null };

type EdgeState = { key: string; shown: Curve; off: Curve | null };

const same = (a: Rect, b: Rect) => PLACE.every((side) => a[side] === b[side]);

export class CanvasGlide {
  private targets = new Map<string, Rect>();
  private shown = new Map<string, Rect>();
  private edges: GlideEdge[] = [];
  private drawn = new Map<string, EdgeState>();
  /** The cards on their way, and what moved since it was last painted. */
  private moving = new Set<string>();
  private paintNodes = new Set<string>();
  private paintEdges = new Set<string>();

  /** Where everything belongs now. What is new starts there; what is gone is forgotten. */
  aim(cards: Iterable<[string, Rect]>, edges: GlideEdge[]) {
    this.targets = new Map(cards);
    for (const id of this.shown.keys()) if (!this.targets.has(id)) { this.shown.delete(id); this.moving.delete(id); }
    for (const [id, box] of this.targets) {
      const shown = this.shown.get(id);
      if (!shown) this.shown.set(id, { ...box });
      else if (same(shown, box)) this.moving.delete(id);
      else { this.moving.add(id); this.paintNodes.add(id); }
    }
    this.edges = edges;
    const known = new Set(edges.map((edge) => edge.id));
    for (const id of this.drawn.keys()) if (!known.has(id)) this.drawn.delete(id);
    for (const edge of edges) {
      const before = this.drawn.get(edge.id);
      // The page has just been drawn as it will be in the end: what is still on its way is painted over.
      if (before?.off || !edge.ends || edge.ends.some((end) => this.moving.has(end))) this.paintEdges.add(edge.id);
      else if (before && before.key === edge.key) continue;
      const curve = edge.curve((id) => this.shown.get(id));
      if (!curve) continue;
      const off = !before ? null
        : before.key === edge.key ? before.off : before.shown.map((value, at) => value - curve[at]) as Curve;
      this.drawn.set(edge.id, { key: edge.key, off, shown: off ? curve.map((value, at) => value + off[at]) as Curve : curve });
      if (off) this.paintEdges.add(edge.id);
    }
  }

  /** Moves the picture on by `ms`; true while something is still on its way. */
  step(ms: number): boolean {
    const left = Math.exp(-ms / FOLLOW);
    const moved = new Set(this.moving);
    for (const id of moved) {
      const [target, box] = [this.targets.get(id)!, this.shown.get(id)!];
      let there = true;
      for (const side of PLACE) {
        const off = (box[side] - target[side]) * left;
        box[side] = Math.abs(off) < NEAR ? target[side] : target[side] + off;
        if (box[side] !== target[side]) there = false;
      }
      if (there) this.moving.delete(id);
      this.paintNodes.add(id);
    }
    let bending = false;
    for (const edge of this.edges) {
      const state = this.drawn.get(edge.id);
      if (!state || (!state.off && edge.ends && !edge.ends.some((end) => moved.has(end)))) continue;
      const curve = edge.curve((id) => this.shown.get(id));
      if (!curve) continue;
      const off = state.off?.map((value) => value * left) as Curve | undefined;
      state.off = off?.some((value) => Math.abs(value) >= NEAR) ? off : null;
      state.shown = state.off ? curve.map((value, at) => value + state.off![at]) as Curve : curve;
      if (state.off) bending = true;
      this.paintEdges.add(edge.id);
    }
    return bending || this.moving.size > 0;
  }

  box(id: string) { return this.shown.get(id); }
  curve(id: string) { return this.drawn.get(id)?.shown; }
  /** Whether anything is drawn away from where it belongs. */
  get behind() { return this.moving.size > 0 || [...this.drawn.values()].some((state) => state.off); }
  /** The cards and edges to paint since the last time this was asked. */
  changed(): { nodes: Set<string>; edges: Set<string> } {
    const found = { nodes: this.paintNodes, edges: this.paintEdges };
    [this.paintNodes, this.paintEdges] = [new Set(), new Set()];
    return found;
  }
}

export type View = { scale: number; x: number; y: number };

/** The view moved just enough to show a card, or as it is when the card is in sight. */
export function viewShowing(view: View, box: { x: number; y: number; width: number; height: number }, width: number, height: number, edge = 24): View {
  const along = (from: number, size: number, room: number) => {
    if ((from >= 0 && from + size <= room) || (from <= 0 && from + size >= room)) return 0;
    return from < 0 || size + 2 * edge > room ? edge - from : room - edge - size - from;
  };
  const x = along(view.x + box.x * view.scale, box.width * view.scale, width);
  const y = along(view.y + box.y * view.scale, box.height * view.scale, height);
  return x || y ? { ...view, x: view.x + x, y: view.y + y } : view;
}

/** The view between two others, `part` of the way: what both hold still under a point stays under it. */
export function viewBetween(from: View, to: View, part: number): View {
  if (part >= 1) return to;
  if (Math.abs(to.scale / from.scale - 1) < 1e-3) {
    return { scale: to.scale, x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
  }
  const scale = from.scale * (to.scale / from.scale) ** part;
  const way = (scale - from.scale) / (to.scale - from.scale);
  return { scale, x: from.x + (to.x - from.x) * way, y: from.y + (to.y - from.y) * way };
}

/** The view with its origin on a whole pixel of the screen, so that words and lines are drawn sharp. `at` is where the board starts. */
export function onPixels(view: View, at: { x: number; y: number }, ratio: number): View {
  const whole = (offset: number, start: number) => Math.round((start + offset) * ratio) / ratio - start;
  return { scale: view.scale, x: whole(view.x, at.x), y: whole(view.y, at.y) };
}

/** Where a picture of the board that was painted at `painted` has to stand to show `view`. */
export function cameraView(view: View, painted: View): View {
  const scale = view.scale / painted.scale;
  return { scale, x: view.x - painted.x * scale, y: view.y - painted.y * scale };
}
