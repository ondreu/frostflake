// Paints the picture of a graph away from the page: with thousands of notes
// one picture takes longer than a frame, and the view must follow the hand
// meanwhile. As a worker it paints on a canvas of its own; where a browser
// gives workers no canvas, graph-stage.ts runs the same work in small steps.

import { UNFINISHED, areaKeeper, type Areas, type PlacedSpot } from "./graph-areas.ts";
import { paintPicture, type Board, type Scene, type Window } from "./graph-draw.ts";

/** What a picture is of, without the places of the notes. */
export type PaintScene = Omit<Scene, "places"> & {
  /** The links of notes that do not exist yet: such a note stands on the ground of its neighbor. */
  hosts: { source: number; target: number }[];
  groups: (string | null)[];
  /** The color numbers of the groups; null without areas. */
  kinds: Map<string, number> | null;
};
export type PaintOrder = {
  /** Null while no note has moved since the last order. */
  places: Float32Array | null;
  seen: Window;
  /** The size of the picture on the screen's own pixels. */
  wide: number;
  high: number;
  lit: number[] | null;
  active: number | null;
  dims: boolean;
  over: number | null;
  /** A note in the hand, which the view draws itself; -1 for none. */
  but: number;
  moving: boolean;
};
export type ToPainter = { op: "scene"; scene: Partial<PaintScene> } | { op: "paint"; order: PaintOrder };
/** No image where the browser has no canvas for a worker. */
export type FromPainter = { image: ImageBitmap | null; spots: PlacedSpot[] | null };

export function createPainter(board: (width: number, height: number) => Board) {
  let scene: PaintScene | null = null;
  let keeper: ReturnType<typeof areaKeeper> | null = null;
  let places: Float32Array = new Float32Array(0);
  let areas: Areas | null = null;
  /** The areas are of these places and groups. */
  let fresh = false;
  return {
    change(next: Partial<PaintScene>): void {
      scene = { ...scene, ...next } as PaintScene;
      if (next.hosts || next.ghosts) keeper = null;
      if (next.hosts || next.ghosts || next.groups || "kinds" in next) fresh = false;
    },
    *paint(order: PaintOrder, on: (width: number, height: number) => Board): Generator<void, { image: Board; spots: PlacedSpot[] | null }> {
      if (order.places) { places = order.places; fresh = false; }
      const shown: Scene = { ...scene!, places };
      const { ghosts, degree, links, similar, groups, kinds, hosts } = scene!;
      if (!kinds) areas = null;
      else if (!fresh) {
        keeper ??= areaKeeper(hosts, Array.from(ghosts, Boolean));
        const points = Array.from(degree, (_, index) => ({ x: places[index * 2], y: places[index * 2 + 1] }));
        let found = keeper(points, groups, kinds, order.moving);
        while (found === UNFINISHED) { yield; found = keeper(points, groups, kinds, order.moving); }
        areas = found;
        fresh = !order.moving;
      }
      const lit = new Float32Array(degree.length);
      for (const index of order.lit ?? []) lit[index] = 1;
      const over = new Float32Array(degree.length);
      if (order.over !== null) over[order.over] = 1;
      const strong = new Float32Array(links.length / 2);
      if (order.active !== null) for (let at = 0; at < links.length; at += 1) if (links[at] === order.active) strong[at >> 1] = 1;
      const light = { focus: order.lit && order.dims ? 1 : 0, active: order.active, lit, over, links: strong,
        pairs: similar.map(({ source, target }) => order.active !== null && (source === order.active || target === order.active) ? 1 : 0) };
      const image = on(order.wide, order.high);
      const ctx = image.getContext("2d") as CanvasRenderingContext2D | null;
      if (ctx) yield* paintPicture(ctx, shown, light, order.seen, areas, board, order.but);
      return { image, spots: areas?.spots ?? null };
    },
  };
}

if (typeof document === "undefined" && typeof postMessage === "function" && typeof self !== "undefined") {
  const board = (width: number, height: number) => new OffscreenCanvas(width, height);
  const painter = createPainter(board);
  let own: OffscreenCanvas | null = null;
  const on = (width: number, height: number) => {
    own ??= board(width, height);
    if (own.width !== width || own.height !== height) { own.width = width; own.height = height; }
    return own;
  };
  self.onmessage = ({ data }: MessageEvent<ToPainter>) => {
    if (data.op === "scene") { painter.change(data.scene); return; }
    const say = (answer: FromPainter) => self.postMessage(answer, { transfer: answer.image ? [answer.image] : [] });
    if (typeof OffscreenCanvas === "undefined" || !on(1, 1).getContext("2d")) { say({ image: null, spots: null }); return; }
    const work = painter.paint(data.order, on);
    let step = work.next();
    while (!step.done) step = work.next();
    say({ image: own!.transferToImageBitmap(), spots: step.value.spots });
  };
}
