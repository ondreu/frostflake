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

/** An edge: what its curve is between two cards, and a key that changes when it leaves by another side. */
export type GlideEdge = { id: string; key: string; curve: (box: (id: string) => Rect | undefined) => Curve | null };

type EdgeState = { key: string; shown: Curve; off: Curve | null };

export class CanvasGlide {
  private targets = new Map<string, Rect>();
  private shown = new Map<string, Rect>();
  private edges: GlideEdge[] = [];
  private drawn = new Map<string, EdgeState>();

  /** Where everything belongs now. What is new starts there; what is gone is forgotten. */
  aim(cards: Iterable<[string, Rect]>, edges: GlideEdge[]) {
    this.targets = new Map(cards);
    for (const id of this.shown.keys()) if (!this.targets.has(id)) this.shown.delete(id);
    for (const [id, box] of this.targets) if (!this.shown.has(id)) this.shown.set(id, { ...box });
    this.edges = edges;
    const known = new Set(edges.map((edge) => edge.id));
    for (const id of this.drawn.keys()) if (!known.has(id)) this.drawn.delete(id);
    for (const edge of edges) {
      const curve = edge.curve((id) => this.shown.get(id));
      if (!curve) continue;
      const before = this.drawn.get(edge.id);
      const off = !before ? null
        : before.key === edge.key ? before.off : before.shown.map((value, at) => value - curve[at]) as Curve;
      this.drawn.set(edge.id, { key: edge.key, off, shown: off ? curve.map((value, at) => value + off[at]) as Curve : curve });
    }
  }

  /** Moves the picture on by `ms`; true while something is still on its way. */
  step(ms: number): boolean {
    const left = Math.exp(-ms / FOLLOW);
    let moving = false;
    for (const [id, target] of this.targets) {
      const box = this.shown.get(id)!;
      for (const side of PLACE) {
        const off = (box[side] - target[side]) * left;
        box[side] = Math.abs(off) < NEAR ? target[side] : target[side] + off;
        if (box[side] !== target[side]) moving = true;
      }
    }
    for (const edge of this.edges) {
      const state = this.drawn.get(edge.id);
      const curve = edge.curve((id) => this.shown.get(id));
      if (!state || !curve) continue;
      const off = state.off?.map((value) => value * left) as Curve | undefined;
      state.off = off?.some((value) => Math.abs(value) >= NEAR) ? off : null;
      state.shown = state.off ? curve.map((value, at) => value + state.off![at]) as Curve : curve;
      if (state.off) moving = true;
    }
    return moving;
  }

  box(id: string) { return this.shown.get(id); }
  curve(id: string) { return this.drawn.get(id)?.shown; }
  /** Whether anything is drawn away from where it belongs. */
  get behind() {
    for (const [id, target] of this.targets) {
      const box = this.shown.get(id)!;
      if (PLACE.some((side) => box[side] !== target[side])) return true;
    }
    return [...this.drawn.values()].some((state) => state.off);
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
