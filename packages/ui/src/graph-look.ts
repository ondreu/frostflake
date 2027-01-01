// How the graph looks and what it shows: the saved choices, the color groups,
// the camera that shows every note, and which names have room. Pure, so the
// view and its tests share it.
import type { ObjectType } from "./host";
import { typeColor, type TypeColor } from "./type-color.ts";

/** The layout has come to rest. */
export const RESTED = 0.012;
/** Above this many notes the layout runs in its own thread. */
export const LARGE = 1_000;

export type GraphColor = "folder" | "tag" | "none";
export type GraphNames = "auto" | "all" | "hover";
export type GraphSimilar = "focus" | "always";
export type GraphLook = {
  /** Links to notes that do not exist yet. */
  ghosts: boolean;
  /** The lines of the links between notes. */
  links: boolean;
  similar: boolean;
  /** Lines to similar notes only from the note pointed at, or all the time. */
  similarWhen: GraphSimilar;
  /** Of the similar notes only those that do not link each other yet. */
  unlinked: boolean;
  /** Notes without any link. */
  lonely: boolean;
  attachments: boolean;
  arrows: boolean;
  names: GraphNames;
  color: GraphColor;
  /** The ground of each color group, with its name. */
  areas: boolean;
  /** The other notes step back while a note is pointed at. */
  dim: boolean;
  /** All in percent of the usual value. */
  noteSize: number;
  linkWidth: number;
  repulsion: number;
  linkLength: number;
  linkStrength: number;
  gravity: number;
};

export const DEFAULT_LOOK: GraphLook = {
  ghosts: true, links: true, similar: true, similarWhen: "focus", unlinked: false, lonely: true, attachments: true, arrows: false,
  names: "auto", color: "folder", areas: true, dim: true,
  noteSize: 100, linkWidth: 100, repulsion: 100, linkLength: 100, linkStrength: 100, gravity: 100,
};

/** The range of each slider, in percent. */
export const LOOK_RANGE = {
  noteSize: [50, 200], linkWidth: [50, 300], repulsion: [0, 300],
  linkLength: [30, 250], linkStrength: [0, 300], gravity: [0, 300],
} as const;
export type LookSlider = keyof typeof LOOK_RANGE;

const BASE_FORCES = { repulsion: 2700, linkDistance: 54, linkStrength: 0.05, gravity: 0.0045, collision: 26 };
/** Thousands of notes need more room and a softer pull. */
const LARGE_FORCES = { repulsion: 5200, linkDistance: 115, linkStrength: 0.02, gravity: 0.0035, collision: 34 };

/** The saved choices, with anything missing or out of range back to the usual value. */
export function readLook(text: string | null): GraphLook {
  let saved: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    if (value && typeof value === "object") saved = value as Record<string, unknown>;
  } catch { /* Not ours or damaged: the usual look. */ }
  const look = { ...DEFAULT_LOOK };
  for (const key of ["ghosts", "links", "similar", "unlinked", "lonely", "attachments", "arrows", "areas", "dim"] as const) {
    if (typeof saved[key] === "boolean") look[key] = saved[key];
  }
  if (["auto", "all", "hover"].includes(saved.names as string)) look.names = saved.names as GraphNames;
  if (["focus", "always"].includes(saved.similarWhen as string)) look.similarWhen = saved.similarWhen as GraphSimilar;
  if (["folder", "tag", "none"].includes(saved.color as string)) look.color = saved.color as GraphColor;
  for (const key of Object.keys(LOOK_RANGE) as LookSlider[]) {
    const value = saved[key];
    const [low, high] = LOOK_RANGE[key];
    if (typeof value === "number" && value >= low && value <= high) look[key] = value;
  }
  return look;
}

export function forcesOf(look: GraphLook, large = false) {
  const usual = large ? LARGE_FORCES : BASE_FORCES;
  return {
    collision: usual.collision,
    repulsion: usual.repulsion * look.repulsion / 100,
    linkDistance: usual.linkDistance * look.linkLength / 100,
    linkStrength: usual.linkStrength * look.linkStrength / 100,
    gravity: usual.gravity * look.gravity / 100,
  };
}

export const GROUP_COLORS = 8;
/** The number after the group colors: the quiet one of a gray type. */
const QUIET = GROUP_COLORS;
const TYPE_SLOTS: Record<TypeColor, number> = { blue: 0, orange: 1, green: 2, violet: 3, rose: 4, amber: 5, teal: 6, gray: QUIET };
export const slotToken = (slot: number) => slot === QUIET ? "--graph-plain" : `--graph-${slot + 1}`;

/** The color number of each type's folder. */
export const typeSlots = (types: readonly ObjectType[]): Map<string, number> =>
  new Map(types.map((type) => [type.folder, TYPE_SLOTS[typeColor(type)]]));

/**
 * The folder at the top or the first tag; null for a note without one and for a note that does not exist.
 * `kinds` has the folders of object types: a note in one of them, however deep, is of that type and not of the top folder.
 */
export function groupOf(node: { id: string; tags: string[]; ghost: boolean }, color: GraphColor, kinds: ReadonlyMap<string, number> = new Map()): string | null {
  if (node.ghost || color === "none") return null;
  if (color === "tag") return node.tags[0]?.replace(/^#/, "").split("/")[0] || null;
  for (let end = node.id.lastIndexOf("/"); end > 0; end = node.id.lastIndexOf("/", end - 1)) {
    if (kinds.has(node.id.slice(0, end))) return node.id.slice(0, end);
  }
  const slash = node.id.indexOf("/");
  return slash > 0 ? node.id.slice(0, slash) : null;
}

/** How a group is named to people: a folder inside others by its own name. */
export const groupName = (group: string) => group.slice(group.lastIndexOf("/") + 1);

/**
 * A color number for each group, the biggest groups first; -1 when the colors
 * have run out. `known` keeps a group's color when the graph shows other notes;
 * `fixed` holds the folders of object types, which have a color of their own.
 */
export function colorSlots(groups: (string | null)[], known: Map<string, number>, fixed: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) if (group !== null) counts.set(group, (counts.get(group) ?? 0) + 1);
  const order = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
  for (const name of order) {
    if (fixed.has(name) || known.has(name)) continue;
    const used = new Set([...fixed.values(), ...known.values()]);
    let slot = 0;
    while (used.has(slot)) slot += 1;
    if (slot < GROUP_COLORS) known.set(name, slot);
  }
  return new Map(order.map((name) => [name, fixed.get(name) ?? known.get(name) ?? -1]));
}

export type Camera = { x: number; y: number; size: number };
export const MIN_VIEW = 120;
export const MAX_VIEW = 60000;

/**
 * The square the shorter side of the stage shows, so that every point has room
 * around it. `foot` is what the legend covers at the bottom.
 */
export function fitCamera(points: readonly { x: number; y: number }[], width: number, height: number, foot = 0): Camera {
  const room = 52;
  const short = Math.max(1, Math.min(width, height));
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (!points.length) { left = right = top = bottom = 0; }
  const inner = (side: number) => Math.max(side - 2 * room, side / 3);
  const scale = Math.min(1.25, inner(width) / Math.max(1, right - left), inner(height - foot) / Math.max(1, bottom - top));
  const size = Math.max(MIN_VIEW, Math.min(MAX_VIEW, short / scale));
  return { x: (left + right) / 2 - size / 2, y: (top + bottom) / 2 + foot * size / short / 2 - size / 2, size };
}

/** Zooms so that the point stays where it is on the screen. */
export function zoomAt(camera: Camera, factor: number, at: { x: number; y: number }): Camera {
  const size = Math.max(MIN_VIEW, Math.min(MAX_VIEW, camera.size * factor));
  const k = size / camera.size;
  return { x: at.x - (at.x - camera.x) * k, y: at.y - (at.y - camera.y) * k, size };
}

type Stage = { left: number; top: number; width: number; height: number };
/** The camera that leaves everything where it was on the screen when the stage changed from `was` to `now`. */
export function keepPlace(camera: Camera, was: Stage, now: Stage): Camera {
  const unit = camera.size / Math.max(1, Math.min(was.width, was.height));
  const size = unit * Math.max(1, Math.min(now.width, now.height));
  const middle = (stage: Stage) => [stage.left + stage.width / 2, stage.top + stage.height / 2];
  const [[wasX, wasY], [nowX, nowY]] = [middle(was), middle(now)];
  return { x: camera.x + camera.size / 2 + (nowX - wasX) * unit - size / 2,
    y: camera.y + camera.size / 2 + (nowY - wasY) * unit - size / 2, size };
}

/** From here on, links and notes are drawn many at a time. */
export const MANY = 1_000;
/** How large a note is drawn, when one unit of the screen is `px`: never too small to see. */
export function drawnRadius(degree: number, look: GraphLook, px: number, many: boolean): number {
  // Seen from far, thousands of notes at the usual smallest size would cover one another.
  const least = many ? (1.2 + Math.min(3.2, Math.sqrt(degree) * 0.3)) * look.noteSize / 100 : 2.4 * look.noteSize / 100;
  // On the screen notes grow slower than the space between them, so zooming in makes room.
  const usual = (2.7 + Math.min(7.5, Math.sqrt(degree) * 1.75)) * look.noteSize / 100;
  return Math.max(usual * px ** 0.45, least * px);
}
/** How far from its middle a note is still pointed at: a little more than what is drawn, and more for a finger. */
export function reachOf(degree: number, look: GraphLook, px: number, many: boolean, finger: boolean): number {
  return Math.max(drawnRadius(degree, look, px, many) + (finger ? 10 : 3) * px, (finger ? 18 : 6) * px);
}

/** The note a point is on: of the notes it is within reach of, the one whose middle is nearest. */
export function noteAt(notes: readonly { x: number; y: number; degree: number }[], point: { x: number; y: number },
  look: GraphLook, px: number, finger: boolean): number | null {
  let nearest: number | null = null;
  let best = Infinity;
  /** No note reaches further; almost all are left out by this alone. */
  const most = reachOf(Infinity, look, px, notes.length > MANY, finger);
  notes.forEach((note, index) => {
    if (Math.abs(note.x - point.x) > most || Math.abs(note.y - point.y) > most) return;
    const distance = Math.hypot(note.x - point.x, note.y - point.y);
    if (distance < best && distance <= reachOf(note.degree, look, px, notes.length > MANY, finger)) { best = distance; nearest = index; }
  });
  return nearest;
}

/**
 * How clearly a name is shown at a zoom (pixels for one unit): not at all from
 * far, the best linked notes first. Where the groups have their names, those of notes come later.
 */
export function namesAt(scale: number, degree: number, grouped = false): number {
  const from = 1.2 - Math.min(8, degree) * 0.05 + (grouped ? 0.15 : 0);
  return Math.max(0, Math.min(1, (scale - from) / 0.3));
}

/** The pairs without a link between their two notes. */
export function withoutLinks<P extends { source: number; target: number }>(pairs: P[], links: readonly { source: number; target: number }[]): P[] {
  const key = (a: number, b: number) => a < b ? `${a} ${b}` : `${b} ${a}`;
  const linked = new Set(links.map(({ source, target }) => key(source, target)));
  return pairs.filter(({ source, target }) => !linked.has(key(source, target)));
}

export type LabelBox = { index: number; x: number; y: number; width: number; height: number };
/** The names that fit without covering one another; the first in the list win. */
export function roomForNames(boxes: LabelBox[]): LabelBox[] {
  const placed: LabelBox[] = [];
  for (const box of boxes) {
    if (placed.every((other) => box.x >= other.x + other.width || other.x >= box.x + box.width
      || box.y >= other.y + other.height || other.y >= box.y + box.height)) placed.push(box);
  }
  return placed;
}
