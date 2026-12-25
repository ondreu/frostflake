// The ground under the notes: each note owns what is nearest to it, so the
// areas of the color groups touch and the graph stays one body. Paths are in
// the graph's own units and are kept while no note moves. Loaded with the drawing.

import type { ForceNode } from "./graph-force";
import { MANY } from "./graph-look.ts";

type Point = { x: number; y: number };
/** A corner of a note's ground, and the note on the other side of the edge that starts there; -1 is the outside. */
export type Corner = Point & { beyond: number };

const SIDES = 32;

/** Finds the ground of one note after another, up to `reach` from it. */
export function groundFinder(points: readonly Point[], reach: number): (index: number) => Corner[] {
  const grid = new Map<number, number[]>();
  const side = reach / 3;
  const cell = (value: number) => Math.floor(value / side);
  const key = (cx: number, cy: number) => cx * 1_000_003 + cy;
  points.forEach(({ x, y }, index) => {
    const at = key(cell(x), cell(y));
    const list = grid.get(at);
    if (list) list.push(index); else grid.set(at, [index]);
  });
  return (index) => {
    const point = points[index];
    let ground: Corner[] = Array.from({ length: SIDES }, (_, at) => ({
      x: point.x + Math.cos(at * 2 * Math.PI / SIDES) * reach, y: point.y + Math.sin(at * 2 * Math.PI / SIDES) * reach, beyond: -1 }));
    const cx = cell(point.x); const cy = cell(point.y);
    let widest = reach;
    // Ring by ring around the note: the nearest cut the most, and once the rest
    // of the ground is closer than half way to a ring, nothing further cuts it.
    for (let ring = 0; (ring - 1) * side / 2 < widest; ring += 1) {
      const near: { other: number; far: number }[] = [];
      for (let ox = -ring; ox <= ring; ox += 1) {
        const inner = Math.abs(ox) < ring;
        for (let oy = -ring; oy <= ring; oy += inner ? ring * 2 : 1) {
          for (const other of grid.get(key(cx + ox, cy + oy)) ?? []) {
            const far = Math.hypot(points[other].x - point.x, points[other].y - point.y);
            if (other !== index && far > 0.01 && far < reach * 2) near.push({ other, far });
          }
        }
      }
      near.sort((a, b) => a.far - b.far);
      for (const { other, far } of near) {
        if (far / 2 >= widest) break;
        cut(other);
      }
    }
    function cut(other: number) {
      const dx = points[other].x - point.x; const dy = points[other].y - point.y;
      const middle = (dx * (points[other].x + point.x) + dy * (points[other].y + point.y)) / 2;
      const past = (corner: Point) => corner.x * dx + corner.y * dy - middle;
      const left: Corner[] = [];
      ground.forEach((from, at) => {
        const to = ground[(at + 1) % ground.length];
        const a = past(from); const b = past(to);
        if (a <= 0) left.push(from);
        if (a <= 0 !== b <= 0) {
          const part = a / (a - b);
          left.push({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part, beyond: a <= 0 ? other : from.beyond });
        }
      });
      ground = left;
      widest = 0;
      for (const corner of ground) widest = Math.max(widest, Math.hypot(corner.x - point.x, corner.y - point.y));
    }
    return ground;
  };
}
export function groundOf(points: readonly Point[], reach: number): Corner[][] {
  const find = groundFinder(points, reach);
  return points.map((_, index) => find(index));
}

export type GroupSpot = { name: string; slot: number; dx: number; dy: number };

/** Where the name of each group covers the fewest notes, as a step from the middle of the group. */
export function groupSpots(points: readonly Point[], groups: readonly (string | null)[], slots: ReadonlyMap<string, number>, unit: number): GroupSpot[] {
  const every = Math.ceil(points.length / 1200);
  const some = points.map((point, index) => ({ ...point, group: groups[index] })).filter((_, index) => index % every === 0);
  const taken: { x: number; y: number; half: number }[] = [];
  return [...slots].filter(([name, slot]) => slot >= 0 && groups.filter((group) => group === name).length > 2).map(([name, slot]) => {
    const middle = middleOf(points, groups, name);
    // The middle of a scattered group may be on the ground of another one.
    let home = middle; let least = Infinity;
    points.forEach((note, index) => {
      const far = Math.hypot(note.x - middle.x, note.y - middle.y);
      if (groups[index] === name && far < least) { least = far; home = note; }
    });
    const half = (name.length * 4.8 + 6) * unit; const high = 12 * unit;
    let best = Infinity; let spot = { x: 0, y: 0 };
    for (let dx = -110; dx <= 110; dx += 10) for (let dy = -110; dy <= 110; dy += 10) {
      const x = home.x + dx * unit; const y = home.y + dy * unit;
      let cost = Math.hypot(dx, dy) * 0.012; let nearest = Infinity; let owner: string | null = null;
      for (const note of some) {
        const ax = Math.abs(note.x - x); const ay = Math.abs(note.y - y);
        if (ax < half + 7 * unit && ay < high + 7 * unit) cost += 1.4;
        const far = ax * ax + ay * ay;
        if (far < nearest) { nearest = far; owner = note.group; }
      }
      if (owner !== name) cost += 3;
      if (taken.some((other) => Math.abs(other.x - x) < other.half + half && Math.abs(other.y - y) < high * 2.8)) cost += 9;
      if (cost < best) { best = cost; spot = { x: x - middle.x, y: y - middle.y }; }
    }
    taken.push({ x: middle.x + spot.x, y: middle.y + spot.y, half });
    return { name, slot, dx: spot.x, dy: spot.y };
  });
}

export function middleOf(points: readonly Point[], groups: readonly (string | null)[], name: string): Point {
  let x = 0; let y = 0; let count = 0;
  groups.forEach((group, index) => { if (group === name && points[index]) { x += points[index].x; y += points[index].y; count += 1; } });
  return { x: x / Math.max(1, count), y: y / Math.max(1, count) };
}

export type Areas = {
  /** One shape for each color number; -1 for notes without a color. */
  shapes: Map<number, Path2D>;
  /** Everything's outer edge. It is drawn over with a wide line, which leaves an outline without scallops. */
  rim: Path2D;
  trim: number;
  names: { name: string; slot: number; x: number; y: number }[];
  /** A name is on its way to its place. */
  gliding: boolean;
};

/** The areas need more frames. */
export const UNFINISHED = "unfinished";
/** Milliseconds of one frame spent on the areas of a large graph. */
const SLICE = 6;

/** Keeps the areas up to date with the notes. */
export function areaKeeper(edges: readonly { source: number; target: number }[], ghosts: readonly boolean[]) {
  const many = ghosts.length > MANY;
  // The forces of a large graph keep its notes further apart.
  const reach = many ? 130 : 84;
  const trim = many ? 76 : 48;
  // A note without links has no ground: it would be an island beside the graph.
  const linked = [...new Set(edges.flatMap(({ source, target }) => [source, target]))];
  // A note that does not exist yet stands on the ground of a note that links to it.
  const host = ghosts.map((ghost, index) => ghost ? -1 : index);
  for (const { source, target } of edges) {
    if (host[target] === -1 && !ghosts[source]) host[target] = source;
    if (host[source] === -1 && !ghosts[target]) host[source] = target;
  }
  let shapes: Areas["shapes"] | null = null;
  let rim: Path2D | null = null;
  let work: { find: (index: number) => Corner[]; next: number; lines: Map<number, Path2D>; edge: Path2D } | null = null;
  let spots: GroupSpot[] = [];
  /** Where the names are drawn; they glide to their spots. */
  let steps = new Map<string, Point>();
  let key: unknown = null;
  let placed = false;
  return (at: readonly ForceNode[], groups: readonly (string | null)[], slots: ReadonlyMap<string, number>, moving: boolean): Areas | null | typeof UNFINISHED => {
    if (key !== slots) {
      key = slots; shapes = null; placed = false; work = null;
      steps = new Map();
      // Until the notes stand, a name is in the middle of its group.
      spots = [...slots].filter(([name, slot]) => slot >= 0 && groups.filter((group) => group === name).length > 2)
        .map(([name, slot]) => ({ name, slot, dx: 0, dy: 0 }));
    }
    // The ground of thousands of notes waits until they stand.
    if (many && moving) { shapes = null; placed = false; work = null; return null; }
    if (moving || !shapes || !rim) {
      work ??= { find: groundFinder(linked.map((index) => at[index]), reach), next: 0, lines: new Map(), edge: new Path2D() };
      const { find, lines, edge } = work;
      const until = performance.now() + SLICE;
      for (; work.next < linked.length; work.next += 1) {
        // A large graph is worked out over many frames, so nothing stands still meanwhile.
        if (many && performance.now() > until) return UNFINISHED;
        const ground = find(work.next);
        const index = linked[work.next];
        if (!ground.length) continue;
        const group = groups[host[index] >= 0 ? host[index] : index];
        const slot = group === null ? -1 : slots.get(group) ?? -1;
        let shape = lines.get(slot);
        if (!shape) { shape = new Path2D(); lines.set(slot, shape); }
        ground.forEach((corner, step) => {
          if (step) shape.lineTo(corner.x, corner.y); else shape.moveTo(corner.x, corner.y);
          if (corner.beyond >= 0) return;
          const next = ground[(step + 1) % ground.length];
          edge.moveTo(corner.x, corner.y); edge.lineTo(next.x, next.y);
        });
        shape.closePath();
      }
      shapes = lines; rim = edge; work = null;
      if (moving) placed = false;
      // The names are looked for on the next frame.
      if (many) return UNFINISHED;
    }
    if (!moving && !placed) {
      const span = at.reduce((most, { x, y }) => Math.max(most, Math.abs(x), Math.abs(y)), 1);
      spots = groupSpots(at, groups, slots, Math.max(1, span / 380));
      placed = true;
    }
    let gliding = false;
    const names = spots.map(({ name, slot, dx, dy }) => {
      const { x, y } = middleOf(at, groups, name);
      const step = steps.get(name) ?? { x: dx, y: dy };
      const far = Math.hypot(dx - step.x, dy - step.y) > 0.5;
      gliding ||= far;
      const now = far ? { x: step.x + (dx - step.x) * 0.14, y: step.y + (dy - step.y) * 0.14 } : { x: dx, y: dy };
      steps.set(name, now);
      return { name, slot, x: x + now.x, y: y + now.y };
    });
    return { shapes, rim, trim, names, gliding };
  };
}
