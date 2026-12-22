// How the graph looks and what it shows: the saved choices, the color groups,
// the camera that shows every note, and which names have room. Pure, so the
// view and its tests share it.

/** The layout has come to rest. */
export const RESTED = 0.012;
/** Above this many notes the layout runs in its own thread. */
export const LARGE = 1_000;

export type GraphColor = "folder" | "tag" | "none";
export type GraphNames = "auto" | "all" | "hover";
export type GraphLook = {
  /** Links to notes that do not exist yet. */
  ghosts: boolean;
  similar: boolean;
  /** Notes without any link. */
  lonely: boolean;
  attachments: boolean;
  arrows: boolean;
  names: GraphNames;
  color: GraphColor;
  /** All in percent of the usual value. */
  noteSize: number;
  linkWidth: number;
  repulsion: number;
  linkLength: number;
  linkStrength: number;
  gravity: number;
};

export const DEFAULT_LOOK: GraphLook = {
  ghosts: true, similar: true, lonely: true, attachments: true, arrows: false,
  names: "auto", color: "folder",
  noteSize: 100, linkWidth: 100, repulsion: 100, linkLength: 100, linkStrength: 100, gravity: 100,
};

/** The range of each slider, in percent. */
export const LOOK_RANGE = {
  noteSize: [50, 200], linkWidth: [50, 300], repulsion: [0, 300],
  linkLength: [30, 250], linkStrength: [0, 300], gravity: [0, 300],
} as const;
export type LookSlider = keyof typeof LOOK_RANGE;

const BASE_FORCES = { repulsion: 5200, linkDistance: 115, linkStrength: 0.02, gravity: 0.0035 };

/** The saved choices, with anything missing or out of range back to the usual value. */
export function readLook(text: string | null): GraphLook {
  let saved: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    if (value && typeof value === "object") saved = value as Record<string, unknown>;
  } catch { /* Not ours or damaged: the usual look. */ }
  const look = { ...DEFAULT_LOOK };
  for (const key of ["ghosts", "similar", "lonely", "attachments", "arrows"] as const) {
    if (typeof saved[key] === "boolean") look[key] = saved[key];
  }
  if (["auto", "all", "hover"].includes(saved.names as string)) look.names = saved.names as GraphNames;
  if (["folder", "tag", "none"].includes(saved.color as string)) look.color = saved.color as GraphColor;
  for (const key of Object.keys(LOOK_RANGE) as LookSlider[]) {
    const value = saved[key];
    const [low, high] = LOOK_RANGE[key];
    if (typeof value === "number" && value >= low && value <= high) look[key] = value;
  }
  return look;
}

export function forcesOf(look: GraphLook) {
  return {
    repulsion: BASE_FORCES.repulsion * look.repulsion / 100,
    linkDistance: BASE_FORCES.linkDistance * look.linkLength / 100,
    linkStrength: BASE_FORCES.linkStrength * look.linkStrength / 100,
    gravity: BASE_FORCES.gravity * look.gravity / 100,
  };
}

export const GROUP_COLORS = 8;

/** The folder at the top or the first tag; null for a note without one and for a note that does not exist. */
export function groupOf(node: { id: string; tags: string[]; ghost: boolean }, color: GraphColor): string | null {
  if (node.ghost || color === "none") return null;
  if (color === "tag") return node.tags[0]?.replace(/^#/, "").split("/")[0] || null;
  const slash = node.id.indexOf("/");
  return slash > 0 ? node.id.slice(0, slash) : null;
}

/**
 * A color number for each group, the biggest groups first; -1 when the colors
 * have run out. `known` keeps a group's color when the graph shows other notes.
 */
export function colorSlots(groups: (string | null)[], known: Map<string, number>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) if (group !== null) counts.set(group, (counts.get(group) ?? 0) + 1);
  const order = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
  for (const name of order) {
    if (known.has(name)) continue;
    const used = new Set(known.values());
    let slot = 0;
    while (used.has(slot)) slot += 1;
    if (slot < GROUP_COLORS) known.set(name, slot);
  }
  return new Map(order.map((name) => [name, known.get(name) ?? -1]));
}

export type Camera = { x: number; y: number; size: number };
export const MIN_VIEW = 120;
export const MAX_VIEW = 60000;

/**
 * The square the shorter side of the stage shows, so that every point has room
 * around it. `foot` is what the legend covers at the bottom.
 */
export function fitCamera(points: { x: number; y: number }[], width: number, height: number, foot = 0): Camera {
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
