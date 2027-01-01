// The ground under the notes: each note owns what is nearest to it, so the
// areas of the color groups touch and the graph stays one body. Paths are in
// the graph's own units and are kept while no note moves. Loaded with the drawing.

import { MANY, groupName } from "./graph-look.ts";

type Point = { x: number; y: number };
/** A corner of a note's ground, and the note on the other side of the edge that starts there; -1 is the outside. */
export type Corner = Point & { beyond: number };

const SIDES = 32;

const TURNS = Array.from({ length: SIDES }, (_, at) => ({ x: Math.cos(at * 2 * Math.PI / SIDES), y: Math.sin(at * 2 * Math.PI / SIDES) }));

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
  // The ground being cut and the one that is left of it take turns in the same lists.
  let xs: number[] = []; let ys: number[] = []; let beyond: number[] = [];
  let nextX: number[] = []; let nextY: number[] = []; let nextBeyond: number[] = [];
  return (index) => {
    const { x: px, y: py } = points[index];
    let corners = SIDES;
    for (let at = 0; at < SIDES; at += 1) { xs[at] = px + TURNS[at].x * reach; ys[at] = py + TURNS[at].y * reach; beyond[at] = -1; }
    const cx = cell(px); const cy = cell(py);
    let widest = reach;
    // Ring by ring around the note: the nearest cut the most, and once the rest
    // of the ground is closer than half way to a ring, nothing further cuts it.
    for (let ring = 0; (ring - 1) * side / 2 < widest; ring += 1) {
      const near: { other: number; far: number }[] = [];
      for (let ox = -ring; ox <= ring; ox += 1) {
        const inner = Math.abs(ox) < ring;
        for (let oy = -ring; oy <= ring; oy += inner ? ring * 2 : 1) {
          const list = grid.get(key(cx + ox, cy + oy));
          if (list) for (const other of list) {
            const dx = points[other].x - px; const dy = points[other].y - py;
            const far = Math.sqrt(dx * dx + dy * dy);
            if (other !== index && far > 0.01 && far < reach * 2 && far / 2 < widest) near.push({ other, far });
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
      const { x: ox, y: oy } = points[other];
      const dx = ox - px; const dy = oy - py;
      const middle = (dx * (ox + px) + dy * (oy + py)) / 2;
      let left = 0; let most = 0;
      const keep = (x: number, y: number, past: number) => {
        nextX[left] = x; nextY[left] = y; nextBeyond[left] = past; left += 1;
        const far = (x - px) * (x - px) + (y - py) * (y - py);
        if (far > most) most = far;
      };
      for (let at = 0; at < corners; at += 1) {
        const to = at + 1 === corners ? 0 : at + 1;
        const a = xs[at] * dx + ys[at] * dy - middle; const b = xs[to] * dx + ys[to] * dy - middle;
        if (a <= 0) keep(xs[at], ys[at], beyond[at]);
        if (a <= 0 !== b <= 0) {
          const part = a / (a - b);
          keep(xs[at] + (xs[to] - xs[at]) * part, ys[at] + (ys[to] - ys[at]) * part, a <= 0 ? other : beyond[at]);
        }
      }
      [xs, nextX, ys, nextY, beyond, nextBeyond] = [nextX, xs, nextY, ys, nextBeyond, beyond];
      corners = left;
      widest = Math.sqrt(most);
    }
    return Array.from({ length: corners }, (_, at) => ({ x: xs[at], y: ys[at], beyond: beyond[at] }));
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
    const half = (groupName(name).length * 4.8 + 6) * unit; const high = 12 * unit;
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
  spots: PlacedSpot[];
};
/** A group's name: the middle of its notes, and the step from there to where the name covers the fewest. */
export type PlacedSpot = GroupSpot & { x: number; y: number };

/** The names of the groups glide to their spots. */
export function spotGlide() {
  const steps = new Map<string, Point>();
  return (spots: readonly PlacedSpot[]) => {
    let gliding = false;
    const names = spots.map(({ name, slot, x, y, dx, dy }) => {
      const step = steps.get(name) ?? { x: dx, y: dy };
      const far = Math.hypot(dx - step.x, dy - step.y) > 0.5;
      gliding ||= far;
      const now = far ? { x: step.x + (dx - step.x) * 0.14, y: step.y + (dy - step.y) * 0.14 } : { x: dx, y: dy };
      steps.set(name, now);
      return { name, slot, x: x + now.x, y: y + now.y };
    });
    return { names, gliding };
  };
}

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
  // Every note has its ground, also one without links.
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
  let key: unknown = null;
  let placed = false;
  return (at: readonly Point[], groups: readonly (string | null)[], slots: ReadonlyMap<string, number>, moving: boolean): Areas | null | typeof UNFINISHED => {
    if (key !== slots) {
      key = slots; shapes = null; placed = false; work = null;
      // Until the notes stand, a name is in the middle of its group.
      spots = [...slots].filter(([name, slot]) => slot >= 0 && groups.filter((group) => group === name).length > 2)
        .map(([name, slot]) => ({ name, slot, dx: 0, dy: 0 }));
    }
    // The ground of thousands of notes waits until they stand.
    if (many && moving) { shapes = null; placed = false; work = null; return null; }
    if (moving || !shapes || !rim) {
      work ??= { find: groundFinder(at, reach), next: 0, lines: new Map(), edge: new Path2D() };
      const { find, lines, edge } = work;
      const until = performance.now() + SLICE;
      for (; work.next < at.length; work.next += 1) {
        // A large graph is worked out over many frames, so nothing stands still meanwhile.
        if (many && performance.now() > until) return UNFINISHED;
        const ground = find(work.next);
        const index = work.next;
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
    return { shapes, rim, trim, spots: spots.map((spot) => ({ ...spot, ...middleOf(at, groups, spot.name) })) };
  };
}
