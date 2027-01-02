import type { Areas } from "./graph-areas";
import type { Motion } from "./graph-motion";
import { GROUP_COLORS, drawnRadius, groupName, namesAt, roomForNames, slotToken, type Camera, type GraphLook, type LabelBox } from "./graph-look.ts";

// Draws the graph: its picture (the areas, links and notes) and what lies over
// it (rings and names). The picture can be drawn in steps and away from the
// page, by graph-painter.ts, so it reads nothing of the document.

export type Colors = { line: string; accent: string; plain: string; back: string; ink: string; groups: string[]; font: string };
/** The notes, links and choices a picture is of. */
export type Scene = {
  /** x and y of each note in turn. */
  places: Float32Array | Float64Array;
  degree: ArrayLike<number>;
  /** 1 for a note that does not exist yet. */
  ghosts: ArrayLike<number>;
  /** Color numbers by note; -1 for none. */
  slots: ArrayLike<number>;
  /** Both ends of each link in turn. */
  links: Int32Array;
  similar: readonly { source: number; target: number; opacity: number; score: number }[];
  look: GraphLook;
  colors: Colors;
  /** Thousands of notes: they are drawn smaller and lighter. */
  many: boolean;
  /** The open note and the one in the side panel. */
  current: number;
  beside: number;
};
/** What is lit: numbers from 0 to 1 for each note, link and pair. */
export type Light = {
  focus: number;
  active: number | null;
  lit: ArrayLike<number>;
  over: ArrayLike<number> | null;
  links: ArrayLike<number>;
  pairs: ArrayLike<number>;
};
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type Window = ReturnType<typeof windowOf>;

const NAME = 12;
const LONGEST = 30;
/** So many links go into one stroke; one path with all of them is slower. */
const STROKE = 400;
/** Shades between a note that stepped back and a lit one; all of one shade are drawn at once. */
const SHADES = 12;
/** How strongly a group colors its ground. */
const GROUND = 0.09;
/** More names than this at once would fill the picture with words. */
const LIT_NAMES = 40;
/** So many notes or links are looked at before the work may pause. */
const PIECE = 5000;
const short = (name: string) => name.length > LONGEST ? `${name.slice(0, LONGEST - 1).trimEnd()}…` : name;
const between = (from: number, to: number, part: number) => from + (to - from) * part;

/** The theme's colors, as the page has them now. */
export function colorsOf(element: Element): Colors {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    line: token("--color-border-strong"), accent: token("--color-accent-ink"), plain: token("--graph-plain"),
    back: token("--color-surface-2"), ink: token("--color-text"),
    groups: Array.from({ length: GROUP_COLORS + 1 }, (_, slot) => token(slotToken(slot))), font: style.fontFamily,
  };
}

/** The part of the graph that is seen, and how large one pixel of the screen is in it. */
export function windowOf(camera: Camera, width: number, height: number, dpr: number, short = Math.min(width, height)) {
  const scale = short / camera.size;
  const px = 1 / scale;
  const left = camera.x + camera.size / 2 - width / 2 * px;
  const top = camera.y + camera.size / 2 - height / 2 * px;
  return { width, height, dpr, scale, px, left, top, right: left + width * px, bottom: top + height * px };
}
export function aim(ctx: Context, { dpr, scale, left, top }: Window): void {
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, -left * scale * dpr, -top * scale * dpr);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
}

function paint(ctx: Context, areas: Areas, { groups, plain }: Colors): void {
  for (const [slot, shape] of areas.shapes) {
    ctx.globalAlpha = slot >= 0 ? GROUND : GROUND * 0.7;
    ctx.fillStyle = slot >= 0 ? groups[slot] : plain;
    ctx.fill(shape);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = areas.trim * 2;
}

export type Board = HTMLCanvasElement | OffscreenCanvas;
type Picture = { image: Board; key: string; x: number; y: number; wide: number; high: number };
/** So large an image of the areas is made at most; fewer notes are seen from closer. */
const GROUND_SIZE = { many: 2048, few: 3072 };
const pictures = new WeakMap<Path2D, Picture>();
/** The areas of thousands of notes are painted once: their outline is too long to draw on every frame. */
function picture(areas: Areas, places: Scene["places"], colors: Colors, board: (width: number, height: number) => Board): Picture {
  const key = [...colors.groups, colors.plain].join();
  const known = pictures.get(areas.rim);
  if (known?.key === key) return known;
  const made = ground(areas, places, colors, board, true);
  pictures.set(areas.rim, { ...made, key });
  return { ...made, key };
}
/** The areas as one image, and where it lies. */
export function ground(areas: Areas, places: Scene["places"], colors: Colors, board: (width: number, height: number) => Board, many: boolean): Omit<Picture, "key"> {
  const edge = areas.trim * 2;
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  for (let at = 0; at < places.length; at += 2) {
    left = Math.min(left, places[at]); right = Math.max(right, places[at]);
    top = Math.min(top, places[at + 1]); bottom = Math.max(bottom, places[at + 1]);
  }
  const wide = right - left + edge * 2; const high = bottom - top + edge * 2;
  const unit = Math.min(many ? 1 : 2, GROUND_SIZE[many ? "many" : "few"] / Math.max(wide, high));
  const image = board(Math.ceil(wide * unit), Math.ceil(high * unit));
  const made = { image, x: left - edge, y: top - edge, wide, high };
  const ctx = image.getContext("2d") as Context | null;
  if (ctx) {
    ctx.scale(unit, unit);
    ctx.translate(-made.x, -made.y);
    ctx.lineCap = "round";
    paint(ctx, areas, colors);
    ctx.globalCompositeOperation = "destination-out";
    ctx.stroke(areas.rim);
  }
  return made;
}

/** Close enough that an outline can be made out. */
export const closeOf = ({ many }: Scene, { scale }: Window) => !many || scale > 0.35;
/** How much of a note, a link or a name is left when others are lit. */
const restOf = (focus: number, least: number, part: number) => 1 - (1 - least) * focus * (1 - part);
const sizeOf = ({ degree, look, many }: Scene, px: number, over: Light["over"]) =>
  (index: number) => drawnRadius(degree[index], look, px, many) * (1 + 0.2 * (over?.[index] ?? 0));
export const thickOf = ({ look }: Scene, { scale, px }: Window) => Math.max(0.7, Math.min(1.5, scale ** 0.4)) * px * look.linkWidth / 100;

/** Links, all of one shade and color in one path. `only` are their numbers; without it all are drawn but those of the note `but`. */
export function* paintLinks(ctx: Context, scene: Scene, light: Light, seen: Window, only: readonly number[] | null = null, but = -1): Generator<void> {
  const { places, links, look, colors, many } = scene;
  const { scale, px, left, right, top, bottom } = seen;
  const { active, focus } = light;
  const count = links.length / 2;
  const size = sizeOf(scene, px, light.over);
  // Many links would turn into one grey patch: the more there are, the lighter each is.
  const calm = many ? (closeOf(scene, seen) ? 0.45 : 0.3) : Math.max(0.3, Math.min(0.55, 0.57 - count / 4000));
  const thick = thickOf(scene, seen);
  // Arrows come with the names of ordinary notes, and always on the links that are lit.
  const pointed = look.names === "all" ? 1 : namesAt(scale, 2);
  const strands = new Map<number, number[]>();
  for (let step = 0; step < (only?.length ?? count); step += 1) {
    if (step % PIECE === PIECE - 1) yield;
    const index = only ? only[step] : step;
    const source = links[index * 2]; const target = links[index * 2 + 1];
    if (!only && (source === but || target === but)) continue;
    const ax = places[source * 2]; const bx = places[target * 2];
    if (ax < left && bx < left || ax > right && bx > right) continue;
    const ay = places[source * 2 + 1]; const by = places[target * 2 + 1];
    if (ay < top && by < top || ay > bottom && by > bottom) continue;
    // Two lit notes of a picked group keep the link between them.
    const part = Math.max(light.links[index], active === null ? Math.min(light.lit[source], light.lit[target]) * 0.5 : 0);
    const shade = Math.round(part * SHADES);
    const list = strands.get(shade);
    if (list) list.push(index); else strands.set(shade, [index]);
  }
  for (const [shade, list] of [...strands].sort((a, b) => a[0] - b[0])) {
    const part = shade / SHADES;
    const alpha = between(calm * restOf(focus, 0.22, part), 0.95, active === null ? 0 : part);
    ctx.lineWidth = thick * (1 + 0.55 * part);
    // The accent fades in over the usual color, so a link changes color without a step.
    for (const [color, share] of part > 0 && active !== null ? [[colors.line, 1 - part], [colors.accent, part]] as const : [[colors.line, 1]] as const) {
      if (share <= 0) continue;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.globalAlpha = alpha * share;
      for (let from = 0; from < list.length; from += STROKE) {
        ctx.beginPath();
        for (let step = from; step < Math.min(list.length, from + STROKE); step += 1) {
          const a = links[list[step] * 2] * 2; const b = links[list[step] * 2 + 1] * 2;
          ctx.moveTo(places[a], places[a + 1]); ctx.lineTo(places[b], places[b + 1]);
        }
        ctx.stroke();
        yield;
      }
      const arrows = look.arrows ? Math.max(pointed, active === null ? 0 : part) : 0;
      if (arrows <= 0) continue;
      ctx.globalAlpha = alpha * share * arrows;
      ctx.beginPath();
      for (const index of list) {
        const a = links[index * 2] * 2; const b = links[index * 2 + 1] * 2;
        const angle = Math.atan2(places[b + 1] - places[a + 1], places[b] - places[a]);
        const tip = size(b / 2) + 2.5 * px;
        const arm = Math.min((4 + look.linkWidth / 160) * px, tip);
        const x = places[b] - Math.cos(angle) * tip;
        const y = places[b + 1] - Math.sin(angle) * tip;
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(angle - 0.38) * arm, y - Math.sin(angle - 0.38) * arm);
        ctx.lineTo(x - Math.cos(angle + 0.38) * arm, y - Math.sin(angle + 0.38) * arm);
      }
      ctx.fill();
      yield;
    }
  }
}

/** Where the arc between two similar notes bends to. */
function bend({ places }: Scene, source: number, target: number) {
  const ax = places[source * 2]; const ay = places[source * 2 + 1]; const bx = places[target * 2]; const by = places[target * 2 + 1];
  return { ax, ay, bx, by, x: (ax + bx) / 2 - (by - ay) * 0.16, y: (ay + by) / 2 + (bx - ax) * 0.16 };
}

/** Similar notes: dotted arcs, so that they never read as links. */
function paintSimilar(ctx: Context, scene: Scene, light: Light, seen: Window): void {
  const { look, colors, similar } = scene;
  const thick = thickOf(scene, seen);
  const always = look.similarWhen === "always" || look.unlinked;
  ctx.strokeStyle = colors.accent;
  ctx.lineWidth = 2 * thick;
  ctx.setLineDash([0.1 * thick, 5.5 * thick]);
  similar.forEach(({ source, target, opacity }, index) => {
    // From far they would only cross the whole picture.
    const alpha = between(always && closeOf(scene, seen) ? opacity * restOf(light.focus, 0.2, 0) : 0, 0.95, light.pairs[index]);
    if (alpha < 0.01) return;
    const { ax, ay, bx, by, x, y } = bend(scene, source, target);
    ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(x, y, bx, by); ctx.stroke();
  });
  ctx.setLineDash([]);
}

/** The dots of the arcs between similar notes that are seen, for the graphics card: x, y and how clear each is. */
export function similarDots(scene: Scene, light: Pick<Light, "focus" | "pairs">, seen: Window): number[] {
  const always = (scene.look.similarWhen === "always" || scene.look.unlinked) && closeOf(scene, seen);
  const dots: number[] = [];
  const thick = thickOf(scene, seen);
  const { left, right, top, bottom } = seen;
  scene.similar.forEach(({ source, target, opacity }, index) => {
    const alpha = between(always ? opacity * restOf(light.focus, 0.2, 0) : 0, 0.95, light.pairs[index] ?? 0);
    if (alpha < 0.01) return;
    const { ax, ay, bx, by, x, y } = bend(scene, source, target);
    if (Math.max(ax, bx, x) < left || Math.min(ax, bx, x) > right || Math.max(ay, by, y) < top || Math.min(ay, by, y) > bottom) return;
    // The arc is almost straight, so equal steps along it look alike.
    const steps = Math.min(4000, Math.floor((Math.hypot(ax - bx, ay - by) + Math.hypot(ax - x, ay - y) + Math.hypot(bx - x, by - y)) / 2 / (5.6 * thick)));
    for (let step = 0; step <= steps; step += 1) {
      const part = step / Math.max(1, steps); const rest = 1 - part;
      const px = rest * rest * ax + 2 * rest * part * x + part * part * bx; const py = rest * rest * ay + 2 * rest * part * y + part * part * by;
      if (px > left - thick && px < right + thick && py > top - thick && py < bottom + thick) dots.push(px, py, alpha);
    }
  });
  return dots;
}

/** Notes, all of one shade and color at once. */
export function* paintNotes(ctx: Context, scene: Scene, light: Light, seen: Window, only: readonly number[] | null = null, but = -1): Generator<void> {
  const { places, ghosts, slots, colors } = scene;
  const { px, left, right, top, bottom } = seen;
  const size = sizeOf(scene, px, light.over);
  const open = (index: number) => index === scene.current || index === scene.beside;
  const batches = new Map<number, number[]>();
  const count = only?.length ?? places.length / 2;
  for (let step = 0; step < count; step += 1) {
    if (step % PIECE === PIECE - 1) yield;
    const index = only ? only[step] : step;
    if (!only && index === but) continue;
    const x = places[index * 2]; const y = places[index * 2 + 1];
    const r = size(index);
    if (x + r < left || x - r > right || y + r < top || y - r > bottom) continue;
    /** The open notes are always shown as themselves. */
    const shade = Math.round(restOf(light.focus, 0.24, open(index) ? 1 : light.lit[index]) * SHADES * 2);
    const key = shade * 100 + (ghosts[index] ? 0 : slots[index] + 2);
    const batch = batches.get(key);
    if (batch) batch.push(index); else batches.set(key, [index]);
  }
  function* dots(list: readonly number[], more: number, draw: () => void): Generator<void> {
    for (let from = 0; from < list.length; from += PIECE) {
      ctx.beginPath();
      for (const index of list.slice(from, from + PIECE)) {
        const r = size(index) + more;
        ctx.moveTo(places[index * 2] + r, places[index * 2 + 1]); ctx.arc(places[index * 2], places[index * 2 + 1], r, 0, Math.PI * 2);
      }
      draw();
      yield;
    }
  }
  const fill = () => ctx.fill();
  // Those of one shade keep the order in which they were found.
  for (const [key, batch] of [...batches].sort((a, b) => Math.floor(a[0] / 100) - Math.floor(b[0] / 100))) {
    const shade = Math.floor(key / 100); const slot = key % 100 - 2;
    // Links end at a note, also at a faint one.
    if (closeOf(scene, seen)) { ctx.globalAlpha = 1; ctx.fillStyle = colors.back; yield* dots(batch, 1.2 * px, fill); }
    ctx.globalAlpha = shade / SHADES / 2;
    if (slot === -2) {
      ctx.strokeStyle = colors.plain;
      ctx.lineWidth = 1.2 * px;
      ctx.setLineDash([2 * px, 2.5 * px]);
      yield* dots(batch, 0, () => ctx.stroke());
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = slot >= 0 ? colors.groups[slot] : colors.plain;
      yield* dots(batch, 0, fill);
    }
  }
}

/** The areas, links and notes. It pauses often, so that it can be drawn over many frames. `but` is a note that is left out. */
export function* paintPicture(ctx: Context, scene: Scene, light: Light, seen: Window, areas: Areas | null,
  board: (width: number, height: number) => Board, but = -1): Generator<void> {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  aim(ctx, seen);
  if (areas && scene.many) {
    const { image, x, y, wide, high } = picture(areas, scene.places, scene.colors, board);
    ctx.drawImage(image, x, y, wide, high);
  } else if (areas) {
    paint(ctx, areas, scene.colors);
    ctx.strokeStyle = scene.colors.back;
    ctx.stroke(areas.rim);
  }
  yield* paintLinks(ctx, scene, light, seen, null, but);
  paintSimilar(ctx, scene, light, seen);
  yield* paintNotes(ctx, scene, light, seen, null, but);
}

/** What is not in the picture, since it changes from frame to frame: rings and names. */
export type Overlay = {
  names: readonly string[];
  groups: readonly { name: string; slot: number; x: number; y: number }[] | null;
  /** The note right under the pointer. */
  over: number | null;
  /** The notes that are lit. */
  lit: ReadonlySet<number> | null;
  motion: Motion;
};

/** How wide words are for each unit of their size; a name keeps that at every zoom. */
const widths = new Map<string, number>();
let widthsOf = "";

/** Names as they were drawn once, side by side in one image: words are the slowest thing to draw, and they only move. */
type Sprite = { x: number; y: number; wide: number; high: number; fresh: boolean };
const SHEET = 2048;
/** So many new names are drawn in one picture; the others come in the next ones. */
const FRESH = 16;
let sheet: { ctx: CanvasRenderingContext2D; known: Map<string, Sprite>; x: number; y: number; high: number } | null = null;
/** The image of a name; null when there can be none, or when it is a new one and may not be drawn `now`. */
function spriteOf(text: string, font: string, size: number, wide: number, ink: string, back: string, clear: number, now: boolean): Sprite | null {
  if (!sheet) {
    const ctx = Object.assign(document.createElement("canvas"), { width: SHEET, height: SHEET }).getContext("2d");
    if (!ctx) return null;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    sheet = { ctx, known: new Map(), x: 0, y: 0, high: 0 };
  }
  const key = `${font}|${ink}|${back}|${clear}|${text}`;
  const known = sheet.known.get(key);
  if (known || !now) return known ?? null;
  const edge = Math.ceil(size / 4) + 1;
  const sprite = { x: 0, y: 0, wide: Math.ceil(wide) + edge * 2, high: Math.ceil(size * 1.4) + edge * 2, fresh: true };
  if (sprite.wide > SHEET) return null;
  if (sheet.x + sprite.wide > SHEET) { sheet.x = 0; sheet.y += sheet.high; sheet.high = 0; }
  if (sheet.y + sprite.high > SHEET) { sheet.known.clear(); sheet.ctx.clearRect(0, 0, SHEET, SHEET); sheet.x = sheet.y = sheet.high = 0; }
  sprite.x = sheet.x; sprite.y = sheet.y;
  sheet.x += sprite.wide; sheet.high = Math.max(sheet.high, sprite.high);
  sheet.known.set(key, sprite);
  const { ctx } = sheet;
  ctx.font = font;
  ctx.lineWidth = size / NAME * 3;
  ctx.strokeStyle = back; ctx.fillStyle = ink;
  ctx.globalAlpha = 0.8; ctx.strokeText(text, sprite.x + sprite.wide / 2, sprite.y + edge);
  ctx.globalAlpha = clear; ctx.fillText(text, sprite.x + sprite.wide / 2, sprite.y + edge);
  return sprite;
}

/** Draws the rings and names; true when more names wait for the next picture. */
export function drawOver(ctx: CanvasRenderingContext2D, scene: Scene, seen: Window, overlay: Overlay, active: number | null): boolean {
  const { places, degree, ghosts, slots, look, many, colors, current, beside } = scene;
  const { names, groups, over, lit, motion } = overlay;
  const { scale, px, left, right, top, bottom } = seen;
  const { accent, back, ink, plain } = colors;
  aim(ctx, seen);
  const size = sizeOf(scene, px, motion.over);
  const open = (index: number) => index === current || index === beside;
  const X = (index: number) => places[index * 2]; const Y = (index: number) => places[index * 2 + 1];
  const ring = (index: number, more: number) => { ctx.beginPath(); ctx.arc(X(index), Y(index), size(index) + more, 0, Math.PI * 2); };
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * px;
  for (const index of new Set([current, beside, ...motion.ringed])) {
    const strong = open(index) ? 1 : motion.over[index];
    if (index < 0 || !(strong >= 0.01)) continue;
    // The note in the side panel stands in a filled halo of its own color, the open one in a ring.
    if (index === beside) {
      ctx.globalAlpha = 0.28; ctx.fillStyle = slots[index] >= 0 ? colors.groups[slots[index]] : plain;
      ring(index, 9 * px); ctx.fill();
    }
    ctx.globalAlpha = strong;
    ring(index, 4 * px); ctx.stroke();
  }

  ctx.textAlign = "center";
  if (widthsOf !== colors.font || widths.size > 20_000) { widths.clear(); widthsOf = colors.font; }
  const long = (text: string, weight: number, high: number): number => {
    const key = `${weight} ${text}`;
    let wide = widths.get(key);
    if (wide === undefined) {
      ctx.font = `${weight} ${high}px ${colors.font}`;
      widths.set(key, wide = ctx.measureText(text).width / high);
    }
    return wide * high;
  };
  const taken: LabelBox[] = [];
  // The names of the groups, from far.
  const far = groups && look.names !== "hover" ? 1 - namesAt(scale, 2, true) : 0;
  if (groups && far > 0) {
    const high = Math.max(14, Math.min(18, 17 * scale ** 0.3)) * px;
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4 * px;
    ctx.strokeStyle = back;
    for (const { name: group, slot, x, y } of groups) {
      const name = short(groupName(group));
      const wide = long(name, 600, high);
      const box = { index: -1, x: x - wide / 2, y: y - high / 2, width: wide, height: high };
      if (roomForNames([...taken, box]).length === taken.length) continue;
      taken.push(box);
      ctx.font = `600 ${high}px ${colors.font}`;
      ctx.globalAlpha = far * between(1, 0.45, motion.focus);
      ctx.strokeText(name, x, y);
      // The group's color with some ink in it, to be read as words.
      ctx.fillStyle = colors.groups[slot]; ctx.fillText(name, x, y);
      ctx.globalAlpha *= 0.4;
      ctx.fillStyle = ink; ctx.fillText(name, x, y);
    }
  }

  // Names of notes: the one pointed at and the lit ones first, then the best
  // linked; one that is on the screen keeps its place.
  ctx.textBaseline = "top";
  const key = (index: number) => index === over || index === active || open(index) || (active !== null && lit!.has(index));
  const rank = (index: number) => (index === over || index === active ? 4e6 : open(index) ? 3e6 : key(index) ? 2e6 : 0)
    + degree[index] + (motion.names[index] > 0.3 ? 3 : 0);
  const clear = (index: number): number => {
    if (key(index)) return 1;
    const step = lit && !lit.has(index) ? between(1, 0.25, motion.focus) : 1;
    return look.names === "all" ? step : look.names === "hover" ? 0 : namesAt(scale, degree[index], !!groups) * step;
  };
  let wanted: number[] = [];
  const consider = (index: number) => {
    const x = X(index); const y = Y(index);
    if (x > left - 80 * px && x < right + 80 * px && y > top - 40 * px && y < bottom && clear(index) > 0.01) wanted.push(index);
  };
  // From far no note has a name by itself, not even the best linked one.
  if (look.names === "all" || (look.names === "auto" && namesAt(scale, Infinity, !!groups) > 0)) {
    for (let index = 0; index < degree.length; index += 1) consider(index);
  } else for (const index of new Set([over ?? -1, active ?? -1, current, beside, ...(active !== null ? lit! : [])])) if (index >= 0) consider(index);
  const ranks = new Map(wanted.map((index) => [index, rank(index)]));
  wanted.sort((a, b) => ranks.get(b)! - ranks.get(a)! || a - b);
  let words = 0;
  wanted = wanted.filter((index) => !key(index) || (words += 1) <= LIT_NAMES);
  if (look.names === "auto" || many) wanted.length = Math.min(wanted.length, 400);
  const weight = (index: number) => degree[index] > 7 ? 600 : 500;
  const tall = (index: number) => (degree[index] > 7 ? NAME + 1 : NAME) * px;
  const below = (index: number) => Y(index) + size(index) + (index === beside ? 12 : open(index) || index === over ? 8 : 5) * px;
  const boxes = wanted.map((index): LabelBox => {
    const wide = long(short(names[index]), weight(index), tall(index)) + 8 * px;
    return { index, x: X(index) - wide / 2, y: below(index), width: wide, height: (NAME + 3) * px };
  });
  // The lit notes keep their names also where a group has its own.
  const order = [...boxes.filter(({ index }) => key(index)), ...taken, ...boxes.filter(({ index }) => !key(index))];
  const room = roomForNames(order);
  motion.want(new Map((look.names === "all" && !many ? boxes : room).flatMap(({ index }) => index >= 0 ? [[index, clear(index)]] : [])));
  // They keep their size on the screen at every zoom, so they stand on its pixels.
  const zoomed = seen.dpr * scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  let fresh = 0; let waits = false;
  for (const index of [...motion.named].sort((a, b) => a - b)) {
    const shown = motion.names[index];
    if (shown < 0.01) continue;
    const x = X(index); const y = below(index);
    // A name that fades where it cannot be seen is not drawn.
    if (x < left - 200 * px || x > right + 200 * px || y > bottom || y < top - 40 * px) continue;
    const name = short(names[index]);
    const high = (degree[index] > 7 ? NAME + 1 : NAME) * seen.dpr;
    const sprite = spriteOf(name, `${weight(index)} ${high}px ${colors.font}`, high, long(name, weight(index), high), index === active ? accent : ink, back, ghosts[index] ? 0.7 : 1, fresh < FRESH);
    if (!sprite) { waits = true; continue; }
    if (sprite.fresh) { sprite.fresh = false; fresh += 1; }
    ctx.globalAlpha = shown;
    ctx.drawImage(sheet!.ctx.canvas, sprite.x, sprite.y, sprite.wide, sprite.high,
      Math.round((x - left) * zoomed - sprite.wide / 2), Math.round((y - top) * zoomed - Math.ceil(high / 4) - 1), sprite.wide, sprite.high);
  }
  aim(ctx, seen);

  // How alike the lit notes are, where that covers no name.
  const shares = scene.similar.flatMap(({ source, target, score }, index) => {
    const part = motion.pairs[index];
    if (!(part > 0.02)) return [];
    const { ax, ay, bx, by, x, y } = bend(scene, source, target);
    return Math.hypot(ax - bx, ay - by) > 90 * px ? [{ x: (ax + bx + 2 * x) / 4, y: (ay + by + 2 * y) / 4, text: `${Math.round(score * 100)} %`, alpha: 0.95 * part }] : [];
  });
  const covered = shares.length && shares.length <= LIT_NAMES ? room.filter(({ index }) => index < 0 || key(index)) : [];
  ctx.textBaseline = "middle";
  for (const { x, y, text, alpha } of shares.length > LIT_NAMES ? [] : shares) {
    ctx.font = `600 ${NAME * px}px ${colors.font}`;
    const wide = ctx.measureText(text).width + 12 * px;
    const box = { index: -1, x: x - wide / 2, y: y - 9 * px, width: wide, height: 18 * px };
    if (roomForNames([...covered, box]).length === covered.length) continue;
    covered.push(box);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = accent;
    ctx.beginPath(); ctx.roundRect(x - wide / 2, y - 9 * px, wide, 18 * px, 9 * px); ctx.fill();
    ctx.fillStyle = back;
    ctx.fillText(text, x, y + 0.5 * px);
  }
  ctx.globalAlpha = 1;
  return waits;
}
