import type { Areas } from "./graph-areas";
import type { ForceNode } from "./graph-force";
import type { Motion } from "./graph-motion";
import { GROUP_COLORS, MANY, drawnRadius, groupName, namesAt, roomForNames, slotToken, type Camera, type GraphLook, type LabelBox } from "./graph-look.ts";

// Draws one frame of the graph. Loaded with the layout, on the first open.

export type DrawnGraph = {
  nodes: { id: string; name: string; ghost: boolean }[];
  edges: { source: number; target: number }[];
};
export type Frame = {
  graph: DrawnGraph;
  /** Color numbers by node; -1 for none. */
  slots: number[];
  at: ForceNode[];
  similar: { source: number; target: number; opacity: number; score: number }[];
  look: GraphLook;
  camera: Camera;
  current: string | null;
  /** The note open in the side panel. */
  beside: string | null;
  /** The notes that are lit, and the one whose links are. */
  lit: ReadonlySet<number> | null;
  active: number | null;
  /** The note right under the pointer. */
  over: number | null;
  motion: Motion;
  areas: Areas | null;
  width: number;
  height: number;
};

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
const short = (name: string) => name.length > LONGEST ? `${name.slice(0, LONGEST - 1).trimEnd()}…` : name;
const between = (from: number, to: number, part: number) => from + (to - from) * part;

function paint(ctx: CanvasRenderingContext2D, areas: Areas, colors: string[], plain: string): void {
  for (const [slot, shape] of areas.shapes) {
    ctx.globalAlpha = slot >= 0 ? GROUND : GROUND * 0.7;
    ctx.fillStyle = slot >= 0 ? colors[slot] : plain;
    ctx.fill(shape);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = areas.trim * 2;
}

type Picture = { image: HTMLCanvasElement; key: string; x: number; y: number; wide: number; high: number };
const pictures = new WeakMap<Path2D, Picture>();
/** The areas of thousands of notes are painted once: their outline is too long to draw on every frame. */
function picture(areas: Areas, at: readonly ForceNode[], colors: string[], plain: string): Picture {
  const key = [...colors, plain].join();
  const known = pictures.get(areas.rim);
  if (known?.key === key) return known;
  const edge = areas.trim * 2;
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  for (const { x, y } of at) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  const wide = right - left + edge * 2; const high = bottom - top + edge * 2;
  const unit = Math.min(1, 2048 / Math.max(wide, high));
  const image = document.createElement("canvas");
  image.width = Math.ceil(wide * unit); image.height = Math.ceil(high * unit);
  const made: Picture = { image, key, x: left - edge, y: top - edge, wide, high };
  const ctx = image.getContext("2d");
  if (ctx) {
    ctx.scale(unit, unit);
    ctx.translate(-made.x, -made.y);
    ctx.lineCap = "round";
    paint(ctx, areas, colors, plain);
    ctx.globalCompositeOperation = "destination-out";
    ctx.stroke(areas.rim);
  }
  pictures.set(areas.rim, made);
  return made;
}

export function drawGraph(canvas: HTMLCanvasElement, frame: Frame): void {
  const { graph, slots, at, similar, look, camera, current, beside, lit, active, over, motion, areas, width: w, height: h } = frame;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(w * dpr);
  const height = Math.round(h * dpr);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const line = token("--color-border-strong");
  const accent = token("--color-accent-ink");
  const plain = token("--graph-plain");
  const back = token("--color-surface-2");
  const ink = token("--color-text");
  const colors = Array.from({ length: GROUP_COLORS + 1 }, (_, slot) => token(slotToken(slot)));

  const scale = Math.min(w, h) / camera.size;
  const px = 1 / scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, width, height);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale,
    dpr * (w / 2 - (camera.x + camera.size / 2) * scale), dpr * (h / 2 - (camera.y + camera.size / 2) * scale));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const many = at.length > MANY;
  const size = (index: number) => drawnRadius(at[index].degree, look, px, many) * (1 + 0.2 * motion.over[index]);
  /** The open notes are always shown as themselves. */
  const open = (index: number) => at[index].id === current || at[index].id === beside;
  const left = camera.x + camera.size / 2 - w / 2 * px; const right = left + w * px;
  const top = camera.y + camera.size / 2 - h / 2 * px; const bottom = top + h * px;
  const outside = (a: ForceNode, b: ForceNode) =>
    Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right || Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom;
  /** Close enough that an outline can be made out. */
  const close = !many || scale > 0.35;
  /** How much of a note, a link or a name is left when others are lit. */
  const rest = (least: number, part: number) => 1 - (1 - least) * motion.focus * (1 - part);

  if (areas && many) {
    const { image, x, y, wide, high } = picture(areas, at, colors, plain);
    ctx.drawImage(image, x, y, wide, high);
  } else if (areas) {
    paint(ctx, areas, colors, plain);
    ctx.strokeStyle = back;
    ctx.stroke(areas.rim);
  }

  // Links. All of one shade and color go into one path.
  // Many links would turn into one grey patch: the more there are, the lighter each is.
  const calm = many ? (close ? 0.45 : 0.3) : Math.max(0.3, Math.min(0.55, 0.57 - graph.edges.length / 4000));
  const thick = Math.max(0.7, Math.min(1.5, scale ** 0.4)) * px * look.linkWidth / 100;
  // Arrows come with the names of ordinary notes, and always on the links that are lit.
  const pointed = look.names === "all" ? 1 : namesAt(scale, 2);
  const strands = new Map<number, number[]>();
  graph.edges.forEach(({ source, target }, index) => {
    if (!at[source] || !at[target] || outside(at[source], at[target])) return;
    // Two lit notes of a picked group keep the link between them.
    const part = Math.max(motion.links[index], active === null ? Math.min(motion.lit[source], motion.lit[target]) * 0.5 : 0);
    const shade = Math.round(part * SHADES);
    const list = strands.get(shade);
    if (list) list.push(index); else strands.set(shade, [index]);
  });
  for (const [shade, list] of [...strands].sort((a, b) => a[0] - b[0])) {
    const part = shade / SHADES;
    const alpha = between(calm * rest(0.22, part), 0.95, active === null ? 0 : part);
    ctx.lineWidth = thick * (1 + 0.55 * part);
    // The accent fades in over the usual color, so a link changes color without a step.
    for (const [color, share] of part > 0 && active !== null ? [[line, 1 - part], [accent, part]] as const : [[line, 1]] as const) {
      if (share <= 0) continue;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.globalAlpha = alpha * share;
      for (let from = 0; from < list.length; from += STROKE) {
        ctx.beginPath();
        for (let step = from; step < Math.min(list.length, from + STROKE); step += 1) {
          const { source, target } = graph.edges[list[step]];
          ctx.moveTo(at[source].x, at[source].y); ctx.lineTo(at[target].x, at[target].y);
        }
        ctx.stroke();
      }
      const arrows = look.arrows ? Math.max(pointed, active === null ? 0 : part) : 0;
      if (arrows <= 0) continue;
      ctx.globalAlpha = alpha * share * arrows;
      ctx.beginPath();
      for (const index of list) {
        const a = at[graph.edges[index].source]; const b = at[graph.edges[index].target];
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const tip = size(graph.edges[index].target) + 2.5 * px;
        const arm = Math.min((4 + look.linkWidth / 160) * px, tip);
        const x = b.x - Math.cos(angle) * tip;
        const y = b.y - Math.sin(angle) * tip;
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(angle - 0.38) * arm, y - Math.sin(angle - 0.38) * arm);
        ctx.lineTo(x - Math.cos(angle + 0.38) * arm, y - Math.sin(angle + 0.38) * arm);
      }
      ctx.fill();
    }
  }

  // Similar notes: dotted arcs, so that they never read as links.
  const shares: { x: number; y: number; text: string; alpha: number }[] = [];
  const always = look.similarWhen === "always" || look.unlinked;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * thick;
  ctx.setLineDash([0.1 * thick, 5.5 * thick]);
  similar.forEach(({ source, target, opacity, score }, index) => {
    const a = at[source]; const b = at[target];
    if (!a || !b) return;
    const part = motion.pairs[index];
    // From far they would only cross the whole picture.
    const alpha = between(always && close ? opacity * rest(0.2, 0) : 0, 0.95, part);
    if (alpha < 0.01) return;
    const x = (a.x + b.x) / 2 - (b.y - a.y) * 0.16; const y = (a.y + b.y) / 2 + (b.x - a.x) * 0.16;
    ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(x, y, b.x, b.y); ctx.stroke();
    if (part > 0.02 && Math.hypot(a.x - b.x, a.y - b.y) > 90 * px) {
      shares.push({ x: (a.x + b.x + 2 * x) / 4, y: (a.y + b.y + 2 * y) / 4, text: `${Math.round(score * 100)} %`, alpha: part });
    }
  });
  ctx.setLineDash([]);

  // Notes, all of one shade and color at once.
  const batches = new Map<string, number[]>();
  for (let index = 0; index < at.length; index += 1) {
    const { x, y } = at[index];
    const r = size(index);
    if (x + r < left || x - r > right || y + r < top || y - r > bottom) continue;
    const shade = Math.round(rest(0.24, open(index) ? 1 : motion.lit[index]) * SHADES * 2);
    const key = `${shade} ${graph.nodes[index].ghost ? -2 : slots[index]}`;
    const batch = batches.get(key);
    if (batch) batch.push(index); else batches.set(key, [index]);
  }
  const dots = (list: number[], more = 0) => {
    ctx.beginPath();
    for (const index of list) { const r = size(index) + more; ctx.moveTo(at[index].x + r, at[index].y); ctx.arc(at[index].x, at[index].y, r, 0, Math.PI * 2); }
  };
  for (const [key, batch] of [...batches].sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10))) {
    const [shade, slot] = key.split(" ").map(Number);
    // Links end at a note, also at a faint one.
    if (close) { ctx.globalAlpha = 1; ctx.fillStyle = back; dots(batch, 1.2 * px); ctx.fill(); }
    ctx.globalAlpha = shade / SHADES / 2;
    if (slot === -2) {
      ctx.strokeStyle = plain;
      ctx.lineWidth = 1.2 * px;
      ctx.setLineDash([2 * px, 2.5 * px]);
      dots(batch); ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = slot >= 0 ? colors[slot] : plain;
      dots(batch); ctx.fill();
    }
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * px;
  for (let index = 0; index < at.length; index += 1) {
    const ring = open(index) ? 1 : motion.over[index];
    if (ring < 0.01) continue;
    // The note in the side panel stands in a filled halo of its own color, the open one in a ring.
    if (at[index].id === beside) {
      ctx.globalAlpha = 0.28; ctx.fillStyle = slots[index] >= 0 ? colors[slots[index]] : plain;
      dots([index], 9 * px); ctx.fill();
    }
    ctx.globalAlpha = ring;
    dots([index], 4 * px); ctx.stroke();
  }

  ctx.textAlign = "center";
  const taken: LabelBox[] = [];
  // The names of the groups, from far.
  const far = areas && look.names !== "hover" ? 1 - namesAt(scale, 2, true) : 0;
  if (areas && far > 0) {
    const high = Math.max(14, Math.min(18, 17 * scale ** 0.3)) * px;
    ctx.font = `600 ${high}px ${style.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4 * px;
    ctx.strokeStyle = back;
    for (const { name: group, slot, x, y } of areas.names) {
      const name = groupName(group);
      const long = ctx.measureText(short(name)).width;
      const box = { index: -1, x: x - long / 2, y: y - high / 2, width: long, height: high };
      if (roomForNames([...taken, box]).length === taken.length) continue;
      taken.push(box);
      ctx.globalAlpha = far * between(1, 0.45, motion.focus);
      ctx.strokeText(short(name), x, y);
      // The group's color with some ink in it, to be read as words.
      ctx.fillStyle = colors[slot]; ctx.fillText(short(name), x, y);
      ctx.globalAlpha *= 0.4;
      ctx.fillStyle = ink; ctx.fillText(short(name), x, y);
    }
  }

  // Names of notes: the one pointed at and the lit ones first, then the best
  // linked; one that is on the screen keeps its place.
  ctx.textBaseline = "top";
  const key = (index: number) => index === over || index === active || open(index) || (active !== null && lit!.has(index));
  const rank = (index: number) => (index === over || index === active ? 4e6 : open(index) ? 3e6 : key(index) ? 2e6 : 0)
    + at[index].degree + (motion.names[index] > 0.3 ? 3 : 0);
  const clear = (index: number): number => {
    if (key(index)) return 1;
    const step = lit && !lit.has(index) ? between(1, 0.25, motion.focus) : 1;
    return look.names === "all" ? step : look.names === "hover" ? 0 : namesAt(scale, at[index].degree, !!areas) * step;
  };
  let wanted: number[] = [];
  motion.wanted.fill(0);
  for (let index = 0; index < at.length; index += 1) {
    const { x, y } = at[index];
    if (x > left - 80 * px && x < right + 80 * px && y > top - 40 * px && y < bottom && clear(index) > 0.01) wanted.push(index);
  }
  wanted.sort((a, b) => rank(b) - rank(a) || a - b);
  let words = 0;
  wanted = wanted.filter((index) => !key(index) || (words += 1) <= LIT_NAMES);
  if (look.names === "auto" || many) wanted.length = Math.min(wanted.length, 400);
  const font = (index: number) => `${at[index].degree > 7 ? 600 : 500} ${(at[index].degree > 7 ? NAME + 1 : NAME) * px}px ${style.fontFamily}`;
  const below = (index: number) => at[index].y + size(index) + (at[index].id === beside ? 12 : open(index) || index === over ? 8 : 5) * px;
  const boxes = wanted.map((index): LabelBox => {
    ctx.font = font(index);
    const long = ctx.measureText(short(graph.nodes[index].name)).width + 8 * px;
    return { index, x: at[index].x - long / 2, y: below(index), width: long, height: (NAME + 3) * px };
  });
  // The lit notes keep their names also where a group has its own.
  const order = [...boxes.filter(({ index }) => key(index)), ...taken, ...boxes.filter(({ index }) => !key(index))];
  for (const { index } of look.names === "all" && !many ? boxes : roomForNames(order)) {
    if (index >= 0) motion.wanted[index] = clear(index);
  }
  ctx.lineWidth = 3 * px;
  ctx.strokeStyle = back;
  for (let index = 0; index < at.length; index += 1) {
    const shown = motion.names[index];
    if (shown < 0.01) continue;
    const name = short(graph.nodes[index].name);
    ctx.font = font(index);
    ctx.globalAlpha = 0.8 * shown;
    ctx.strokeText(name, at[index].x, below(index));
    ctx.globalAlpha = (graph.nodes[index].ghost ? 0.7 : 1) * shown;
    ctx.fillStyle = index === active ? accent : ink;
    ctx.fillText(name, at[index].x, below(index));
  }

  // How alike the lit notes are, where that covers no name.
  const covered = roomForNames(order).filter(({ index }) => index < 0 || key(index));
  ctx.font = `600 ${NAME * px}px ${style.fontFamily}`;
  ctx.textBaseline = "middle";
  for (const { x, y, text, alpha } of shares.length > LIT_NAMES ? [] : shares) {
    const long = ctx.measureText(text).width + 12 * px;
    const box = { index: -1, x: x - long / 2, y: y - 9 * px, width: long, height: 18 * px };
    if (roomForNames([...covered, box]).length === covered.length) continue;
    covered.push(box);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = accent;
    ctx.beginPath(); ctx.roundRect(x - long / 2, y - 9 * px, long, 18 * px, 9 * px); ctx.fill();
    ctx.fillStyle = back;
    ctx.fillText(text, x, y + 0.5 * px);
  }
  ctx.globalAlpha = 1;
}
