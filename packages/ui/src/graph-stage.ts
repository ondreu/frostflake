// Shows the picture of a graph with many notes. The picture is painted
// elsewhere (graph-painter.ts) and somewhat larger than the stage, so that
// panning, zooming and lighting up move and mix pictures instead of drawing
// every note on every frame. At rest it is exactly the picture drawn directly.

import { spotGlide, type PlacedSpot } from "./graph-areas.ts";
import { aim, drawOver, paintLinks, paintNotes, windowOf, type Light, type Scene, type Window } from "./graph-draw.ts";
import { fitCamera, type Camera } from "./graph-look.ts";
import type { Motion } from "./graph-motion.ts";
import { createPainter, type FromPainter, type PaintScene, type ToPainter } from "./graph-painter.ts";

/** How much further than the stage a picture reaches on each side, in pixels of the page. */
const MARGIN = 200;
/** Milliseconds of a frame for painting where no worker can. */
const SLICE = 6;
/** One picture fades into the next as fast as single notes do. */
const MIX = 120;

/** What is lit, by identity: another object is another picture. */
export type Lights = { lit: ReadonlySet<number> | null; one: number | null; dims: boolean };
type Image = ImageBitmap | HTMLCanvasElement;
type Picture = { image: Image; seen: Window; places: Float32Array; version: number; moving: boolean; look: number; lights: Lights | null; but: number; over: number | null; weight: number };
type Order = Omit<Picture, "image" | "weight"> & { base: boolean };

export type View = {
  width: number;
  height: number;
  dpr: number;
  camera: Camera;
  notes: readonly { x: number; y: number }[];
  /** Another number when a note has moved. */
  version: number;
  /** Notes are still on their way. */
  moving: boolean;
  /** The camera stands still. */
  steady: boolean;
  lights: Lights;
  over: number | null;
  /** The note in the hand, -1 for none. */
  held: number;
  motion: Motion;
  names: readonly string[];
};

const same = (a: Window, b: Window) => a.left === b.left && a.top === b.top && a.scale === b.scale && a.dpr === b.dpr;

export function createStage(makeWorker: () => Worker | null = () => typeof OffscreenCanvas === "undefined" ? null
  : new Worker(new URL("./graph-painter.ts", import.meta.url), { type: "module" })) {
  let scene: PaintScene | null = null;
  let look = 0;
  let places: Float32Array = new Float32Array(0);
  let sentVersion = -1;
  let layers: Picture[] = [];
  /** The whole graph, small: seen beyond the picture until the next one is there. */
  let base: Picture | null = null;
  let order: Order | null = null;
  let spots: PlacedSpot[] | null = null;
  let glide = spotGlide();
  let arrived = false;
  let mixing = false;
  let held = { note: -1, look: -1, links: [] as number[] };

  // Without a worker the same painter runs here, a few milliseconds on each frame.
  let here: ReturnType<typeof createPainter> | null = null;
  let steps: ReturnType<ReturnType<typeof createPainter>["paint"]> | null = null;
  const spare: HTMLCanvasElement[] = [];
  const board = (width: number, height: number) => Object.assign(document.createElement("canvas"), { width, height });
  const on = (width: number, height: number) => {
    const canvas = spare.pop() ?? board(width, height);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    return canvas;
  };
  const drop = (image: Image) => { if ("close" in image) image.close(); else spare.push(image); };

  let worker: Worker | null = null;
  const stayHere = () => {
    worker?.terminate();
    worker = null;
    here = createPainter(board);
    if (scene) here.change(scene);
    order = null;
    sentVersion = -1;
  };
  try { worker = makeWorker(); } catch { /* No workers: it is painted here. */ }
  if (worker) {
    worker.onmessage = ({ data }: MessageEvent<FromPainter>) => { if (data.image) take(data.image, data.spots); else stayHere(); };
    worker.onerror = stayHere;
  } else stayHere();
  const tell = (message: ToPainter) => {
    if (worker) worker.postMessage(message);
    else if (message.op === "scene") here!.change(message.scene);
    else if (message.op === "paint") steps = here!.paint(message.order, on);
  };

  function take(image: Image, found: PlacedSpot[] | null): void {
    if (!order) { drop(image); return; }
    const { base: whole, ...made } = order;
    order = null;
    if (whole) { if (base) drop(base.image); base = { ...made, image, weight: 1 }; return; }
    arrived = true;
    spots = found;
    const last = layers.at(-1);
    if (last && last.lights === made.lights) { drop(last.image); layers[layers.length - 1] = { ...made, image, weight: last.weight }; return; }
    layers.push({ ...made, image, weight: last ? 0 : 1 });
    // A quick pointer leaves pictures behind; the faintest goes first.
    if (layers.length > 4) drop(layers.splice(layers[0].weight < layers[1].weight ? 0 : 1, 1)[0].image);
  }

  function ask(next: Omit<Order, "places" | "look">, wide: number, high: number): void {
    const { seen, lights, but, over, version, moving } = next;
    order = { ...next, places, look };
    const sends = sentVersion !== version;
    sentVersion = version;
    tell({ op: "paint", order: { places: sends ? places.slice() : null, seen, wide, high, lit: lights?.lit ? [...lights.lit] : null, active: lights?.one ?? null,
      dims: lights?.dims ?? false, over, but, moving } });
  }

  return {
    /** No picture is being painted: the notes may take their next step. */
    get idle() { return !order; },
    get ready() { return layers.length > 0; },
    /** A picture came, or pictures still mix. */
    get busy() { return arrived || mixing; },
    /** The notes, links, colors or choices are others now. */
    change(next: Partial<PaintScene>): void {
      scene = { ...scene, ...next } as PaintScene;
      if ("kinds" in next) glide = spotGlide();
      look += 1;
      tell({ op: "scene", scene: next });
    },
    /** A step of painting, where it is done here. */
    work(): void {
      if (!steps) return;
      const until = performance.now() + SLICE;
      let step = steps.next();
      while (!step.done && performance.now() < until) step = steps.next();
      if (!step.done) return;
      steps = null;
      take(step.value.image as HTMLCanvasElement, step.value.spots);
    },
    /** Orders the next picture when the one that is there is not what the view shows. */
    want(view: View): void {
      if (order || !scene) return;
      const { width, height, dpr, camera, version, moving, steady, lights, held: but } = view;
      const more = Math.round(MARGIN * dpr);
      const short = Math.min(width, height);
      const last = layers.at(-1);
      const seen = windowOf(camera, width + 2 * more / dpr, height + 2 * more / dpr, dpr, short);
      const stage = windowOf(camera, width, height, dpr, short);
      const over = view.over !== null && view.over === lights.one ? view.over : null;
      const reserve = MARGIN / 4 * stage.px;
      // While the picture is on the move it is painted again only for what it does not show.
      const fits = last && (steady ? same(last.seen, seen) : last.seen.scale === seen.scale && last.seen.dpr === dpr
        && last.seen.left + reserve < stage.left && last.seen.right - reserve > stage.right && last.seen.top + reserve < stage.top && last.seen.bottom - reserve > stage.bottom);
      const due = !last || !fits || last.version !== version || last.look !== look || last.lights !== lights || last.but !== but || last.over !== over
        || (last.moving && !moving);
      if (!due && (moving || !steady || (base?.version === version && base.look === look))) return;
      if (version !== sentVersion || places.length !== view.notes.length * 2) {
        places = new Float32Array(view.notes.length * 2);
        view.notes.forEach(({ x, y }, index) => { places[index * 2] = x; places[index * 2 + 1] = y; });
      }
      if (due) ask({ seen, version, moving, lights, but, over, base: false }, Math.round(width * dpr) + 2 * more, Math.round(height * dpr) + 2 * more);
      else ask({ seen: windowOf(fitCamera(view.notes, width, height), width, height, 1), version, moving, lights: null, but: -1, over: null, base: true },
        Math.round(width), Math.round(height));
    },
    /** Draws what there is; false when there is no picture yet. */
    draw(canvas: HTMLCanvasElement, view: View, ms: number): boolean {
      const ctx = canvas.getContext("2d");
      const last = layers.at(-1);
      if (!ctx || !last || !scene) return false;
      arrived = false;
      const { width, height, dpr, camera, motion, lights, notes, names } = view;
      const wide = Math.round(width * dpr); const high = Math.round(height * dpr);
      if (canvas.width !== wide || canvas.height !== high) { canvas.width = wide; canvas.height = high; }
      const seen = windowOf(camera, width, height, dpr);
      if (layers.length > 1) {
        const part = 1 - Math.exp(-ms / MIX);
        for (const layer of layers) layer.weight *= 1 - part;
        last.weight += part;
        if (last.weight > 0.99) { for (const layer of layers.slice(0, -1)) drop(layer.image); layers = [last]; last.weight = 1; }
      }
      mixing = layers.length > 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, wide, high);
      const spot = (picture: Picture) => {
        const size = seen.scale * dpr;
        const k = size / (picture.seen.scale * picture.seen.dpr);
        const x = (picture.seen.left - seen.left) * size; const y = (picture.seen.top - seen.top) * size;
        // At its own size a picture stands on whole pixels, as sharp as it was painted.
        return Math.abs(k - 1) < 1e-6 ? { x: Math.round(x), y: Math.round(y), w: picture.image.width, h: picture.image.height }
          : { x, y, w: picture.image.width * k, h: picture.image.height * k };
      };
      const put = (picture: Picture, alpha: number) => { const { x, y, w, h } = spot(picture); ctx.globalAlpha = alpha; ctx.drawImage(picture.image, x, y, w, h); };
      const { x, y, w, h } = spot(last);
      if (base && (x > 0 || y > 0 || x + w < wide || y + h < high)) {
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, wide, high); ctx.rect(x, y, w, h); ctx.clip("evenodd");
        put(base, 1 - 0.76 * motion.focus);
        ctx.restore();
      }
      // The parts of pictures that mix add up to one.
      if (mixing) ctx.globalCompositeOperation = "lighter";
      for (const layer of layers) put(layer, layer.weight);
      ctx.globalCompositeOperation = "source-over";

      const { but } = last;
      const shown: Scene = { ...scene, places: last.places };
      const light: Light = { focus: motion.focus, active: lights.one, lit: motion.lit, over: motion.over, links: motion.links, pairs: motion.pairs };
      aim(ctx, seen);
      // The note in the hand follows it on every frame, with its links.
      if (but >= 0 && notes[but]) {
        if (held.note !== but || held.look !== look) {
          held = { note: but, look, links: [] };
          for (let at = 0; at < scene.links.length; at += 1) if (scene.links[at] === but && held.links.at(-1) !== at >> 1) held.links.push(at >> 1);
        }
        last.places[but * 2] = notes[but].x; last.places[but * 2 + 1] = notes[but].y;
        for (const _ of paintLinks(ctx, shown, light, seen, held.links));
      }
      const grown = [...motion.ringed].filter((index) => index !== but && (mixing || last.over !== index));
      if (but >= 0) grown.push(but);
      if (grown.length) for (const _ of paintNotes(ctx, shown, light, seen, grown));
      const placed = spots && glide(spots);
      if (placed?.gliding) arrived = true;
      if (drawOver(ctx, shown, seen, { names, groups: placed?.names ?? null, over: view.over, lit: lights.lit, motion }, lights.one)) arrived = true;
      return true;
    },
    stop(): void { worker?.terminate(); steps = null; order = null; for (const { image } of layers) drop(image); if (base) drop(base.image); layers = []; base = null; },
  };
}
export type Stage = ReturnType<typeof createStage>;
