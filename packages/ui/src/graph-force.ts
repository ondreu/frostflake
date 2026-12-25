// Deterministic force layout for the note graph. No WASM and no dependency:
// Barnes-Hut repulsion (O(n log n)), link springs, centre gravity and a
// grid-based collision pass keep 2,000 nodes interactive. The module is
// imported lazily by the graph view, so the core bundle never pays for it.

import { flakePlaces } from "./graph-flake.ts";
import { startPlaces } from "./graph-start.ts";

export type ForceOptions = {
  seed?: number;
  repulsion?: number;
  linkDistance?: number;
  /** The pull of one link for each unit it is too long. */
  linkStrength?: number;
  gravity?: number;
  collision?: number;
  damping?: number;
  /** The number of each note's group, -1 for none; the notes of a group stay near one another. */
  groups?: number[] | null;
  /** Lay the notes out as a snowflake. */
  flake?: boolean;
  /** Where notes were before, so a filter does not scatter the picture. */
  start?: Map<string, { x: number; y: number }>;
};

export type ForceNode = {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
  degree: number;
};

export type Simulation = {
  nodes: ForceNode[];
  alpha: number;
  tick(times?: number): void;
  reheat(value?: number): void;
  pin(index: number, x: number, y: number): void;
  release(index: number): void;
  energy(): number;
  setOptions(next: Partial<ForceOptions>): void;
};

const DEFAULTS = {
  seed: 1, repulsion: 5200, linkDistance: 115, linkStrength: 0.02, gravity: 0.0035,
  collision: 34, damping: 0.82, flake: false, groups: null as number[] | null,
};
const THETA = 0.85;
const MAX_STEP = 13;
/** How much a note is drawn to the middle of its group. Links stay stronger, so the groups remain one graph. */
const COHESION = 0.007;
/** The part of the way to its place in the snowflake a note goes in one step. */
const GLIDE = 0.09;
/** Above this many notes the groups are laid out first. */
const USUAL = 1_000;

/** mulberry32: same seed, same layout, no platform randomness. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A quadtree in flat arrays, used again on every step: with 10,000 notes a
 * tree of objects costs more to build and collect than the forces themselves.
 */
class Quadtree {
  private child = new Int32Array(0);
  private point = new Int32Array(0);
  private next = new Int32Array(0);
  private mass = new Float64Array(0);
  private sumX = new Float64Array(0);
  private sumY = new Float64Array(0);
  private size = new Float64Array(0);
  private stack = new Int32Array(512);
  private count = 0;
  private x: Float64Array = new Float64Array(0);
  private y: Float64Array = new Float64Array(0);

  private cell(size: number): number {
    if (this.count === this.mass.length) this.grow(Math.max(256, this.count * 2));
    const at = this.count;
    this.count += 1;
    this.child.fill(-1, at * 4, at * 4 + 4);
    this.point[at] = -1;
    this.mass[at] = this.sumX[at] = this.sumY[at] = 0;
    this.size[at] = size;
    return at;
  }

  private grow(length: number): void {
    const wider = <T extends Int32Array | Float64Array>(old: T, size: number): T => {
      const grown = new (old.constructor as { new (length: number): T })(size);
      grown.set(old);
      return grown;
    };
    this.child = wider(this.child, length * 4);
    this.point = wider(this.point, length);
    this.mass = wider(this.mass, length);
    this.sumX = wider(this.sumX, length);
    this.sumY = wider(this.sumY, length);
    this.size = wider(this.size, length);
  }

  build(x: Float64Array, y: Float64Array): void {
    this.x = x; this.y = y;
    this.count = 0;
    if (this.next.length < x.length) this.next = new Int32Array(x.length);
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    for (let index = 0; index < x.length; index += 1) {
      minX = Math.min(minX, x[index]); maxX = Math.max(maxX, x[index]);
      minY = Math.min(minY, y[index]); maxY = Math.max(maxY, y[index]);
    }
    const size = Math.max(maxX - minX, maxY - minY, 1) + 2;
    const centreX = (minX + maxX) / 2;
    const centreY = (minY + maxY) / 2;
    this.cell(size);
    for (let index = 0; index < x.length; index += 1) {
      const px = x[index]; const py = y[index];
      let at = 0; let cx = centreX; let cy = centreY; let half = size / 2;
      this.next[index] = -1;
      for (let depth = 0; ; depth += 1) {
        this.mass[at] += 1; this.sumX[at] += px; this.sumY[at] += py;
        if (this.mass[at] === 1) { this.point[at] = index; break; }
        const held = this.point[at];
        // Notes in one place stay together in a leaf; splitting would never end.
        if (held >= 0 && depth > 24) { this.next[index] = held; this.point[at] = index; break; }
        half /= 2;
        if (held >= 0) {
          this.point[at] = -1;
          const slot = (x[held] >= cx ? 1 : 0) + (y[held] >= cy ? 2 : 0);
          const down = this.cell(half * 2);
          this.child[at * 4 + slot] = down;
          this.mass[down] = 1; this.sumX[down] = x[held]; this.sumY[down] = y[held]; this.point[down] = held;
        }
        const slot = (px >= cx ? 1 : 0) + (py >= cy ? 2 : 0);
        let down = this.child[at * 4 + slot];
        if (down < 0) { down = this.cell(half * 2); this.child[at * 4 + slot] = down; }
        cx += slot & 1 ? half : -half;
        cy += slot & 2 ? half : -half;
        at = down;
      }
    }
  }

  /** Adds the push of all the other notes on each note. */
  repel(strength: number, forceX: Float64Array, forceY: Float64Array): void {
    const { x, y, child, point, next, mass, sumX, sumY, size, stack } = this;
    for (let index = 0; index < x.length; index += 1) {
      const px = x[index]; const py = y[index];
      let fx = 0; let fy = 0; let top = 0;
      stack[top++] = 0;
      while (top > 0) {
        const at = stack[--top];
        let many = mass[at];
        let dx = px - sumX[at] / many;
        let dy = py - sumY[at] / many;
        let square = dx * dx + dy * dy;
        if (point[at] < 0) {
          if (size[at] * size[at] >= THETA * THETA * square) {
            for (let slot = at * 4; slot < at * 4 + 4; slot += 1) if (child[slot] >= 0) stack[top++] = child[slot];
            continue;
          }
        } else if (many === 1) {
          if (point[at] === index) continue;
        } else {
          // Notes in one place: this one does not push itself.
          let own = false;
          for (let other = point[at]; other >= 0; other = next[other]) own ||= other === index;
          if (own) many -= 1;
        }
        if (square < 1e-6) {
          const angle = index * 2.399963229728653;
          dx = Math.cos(angle); dy = Math.sin(angle); square = 1;
        }
        const distance = Math.sqrt(square);
        const push = Math.min(60, strength * many / square) / distance;
        fx += dx * push; fy += dy * push;
      }
      forceX[index] += fx; forceY[index] += fy;
    }
  }
}

function collide(x: Float64Array, y: Float64Array, nodes: ForceNode[], gap: number): void {
  if (gap <= 0) return;
  // A cell of the grid is found by a hash; `heads` starts a chain through `next`.
  const mask = (1 << Math.ceil(Math.log2(nodes.length * 2 + 2))) - 1;
  const heads = new Int32Array(mask + 1).fill(-1);
  const next = new Int32Array(nodes.length);
  const cellX = new Int32Array(nodes.length);
  const cellY = new Int32Array(nodes.length);
  const slot = (cx: number, cy: number) => (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & mask;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    cellX[index] = Math.floor(x[index] / gap);
    cellY[index] = Math.floor(y[index] / gap);
    const at = slot(cellX[index], cellY[index]);
    next[index] = heads[at];
    heads[at] = index;
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const cx = Math.floor(x[index] / gap);
    const cy = Math.floor(y[index] / gap);
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let other = heads[slot(cx + ox, cy + oy)]; other >= 0; other = next[other]) {
          if (other <= index || cellX[other] !== cx + ox || cellY[other] !== cy + oy) continue;
          let dx = x[index] - x[other];
          let dy = y[index] - y[other];
          const square = dx * dx + dy * dy;
          if (square >= gap * gap) continue;
          let distance = Math.sqrt(square);
          if (distance < 1e-3) {
            const angle = (index + other) * 2.399963229728653;
            dx = Math.cos(angle); dy = Math.sin(angle); distance = 1;
          }
          const push = (gap - distance) / 2 / distance;
          if (!nodes[index].pinned) { x[index] += dx * push; y[index] += dy * push; }
          if (!nodes[other].pinned) { x[other] -= dx * push; y[other] -= dy * push; }
        }
      }
    }
  }
}

export function createSimulation(
  specs: { id: string; degree?: number }[],
  edges: { source: number; target: number }[],
  options: ForceOptions = {},
): Simulation {
  let settings = { ...DEFAULTS, ...options };
  const random = seededRandom(settings.seed);
  const links = edges.filter((edge) =>
    Number.isInteger(edge.source) && Number.isInteger(edge.target)
    && edge.source >= 0 && edge.target >= 0
    && edge.source < specs.length && edge.target < specs.length);
  const large = specs.length > USUAL;
  const spread = Math.max(320, Math.sqrt(specs.length) * 42);
  // Mostly known places are kept; else a large graph starts from its groups.
  const known = specs.filter((spec) => options.start?.has(spec.id)).length;
  const planned = large && known < specs.length / 2 ? startPlaces(specs.length, links) : null;
  // The groups of a small graph start side by side; from one cloud they would not untangle.
  const starts = !large && settings.groups ? settings.groups : null;
  const kinds = starts ? Math.max(1, ...starts.map((group) => group + 1)) : 1;
  const nodes: ForceNode[] = specs.map((spec, index) => {
    const group = starts?.[index] ?? -1;
    const angle = index * 2.399963229728653 + random() * 0.05;
    const radius = Math.sqrt(random()) * (group >= 0 && kinds > 1 ? spread / Math.sqrt(kinds) : spread);
    const turn = group / kinds * Math.PI * 2;
    const away = group >= 0 && kinds > 1 ? spread * 0.6 : 0;
    const before = planned?.[index] ?? options.start?.get(spec.id);
    return {
      id: spec.id, x: before?.x ?? Math.cos(turn) * away + Math.cos(angle) * radius, y: before?.y ?? Math.sin(turn) * away + Math.sin(angle) * radius,
      vx: 0, vy: 0, pinned: false, degree: spec.degree ?? 0,
    };
  });
  // In a large graph a link of a note with few of them pulls more than one of
  // a hub, and the middle pulls less, or everything would fall into one ball.
  const ends = new Float64Array(specs.length);
  for (const { source, target } of links) { ends[source] += 1; ends[target] += 1; }
  const grip = links.map(({ source, target }) => large ? Math.min(12, 24 / Math.min(ends[source], ends[target]))
    : Math.min(1, 3 / Math.min(ends[source], ends[target])));
  const calm = large ? USUAL / specs.length / 4 : 1;
  let flake: { x: number; y: number }[] | null = null;
  const tree = new Quadtree();
  const x = new Float64Array(nodes.length);
  const y = new Float64Array(nodes.length);
  const forceX = new Float64Array(nodes.length);
  const forceY = new Float64Array(nodes.length);
  const sim: Simulation = {
    nodes,
    alpha: 1,
    tick(times = 1) {
      for (let round = 0; round < times; round += 1) {
        if (!nodes.length) return;
        const alpha = sim.alpha;
        if (settings.flake) {
          // Every note has its place, so nothing pushes or pulls.
          flake ??= flakePlaces(nodes.length, links);
          nodes.forEach((node, index) => {
            if (node.pinned) return;
            node.vx = (flake![index].x - node.x) * GLIDE; node.vy = (flake![index].y - node.y) * GLIDE;
            node.x += node.vx; node.y += node.vy;
          });
          sim.alpha = Math.max(0.01, alpha * 0.96);
          continue;
        }
        for (let index = 0; index < nodes.length; index += 1) { x[index] = nodes[index].x; y[index] = nodes[index].y; }
        forceX.fill(0); forceY.fill(0);
        tree.build(x, y);
        tree.repel(settings.repulsion * alpha, forceX, forceY);
        for (let at = 0; at < links.length; at += 1) {
          const { source, target } = links[at];
          let dx = x[target] - x[source]; let dy = y[target] - y[source];
          let distance = Math.sqrt(dx * dx + dy * dy);
          if (distance < 1e-3) { dx = 1; dy = 0; distance = 1; }
          const pull = (distance - settings.linkDistance) * settings.linkStrength * grip[at] * alpha / distance;
          forceX[source] += dx * pull; forceY[source] += dy * pull;
          forceX[target] -= dx * pull; forceY[target] -= dy * pull;
        }
        const { groups } = settings;
        if (groups) {
          const middles = new Map<number, { x: number; y: number; count: number }>();
          for (let index = 0; index < nodes.length; index += 1) {
            if (!(groups[index] >= 0)) continue;
            let middle = middles.get(groups[index]);
            if (!middle) { middle = { x: 0, y: 0, count: 0 }; middles.set(groups[index], middle); }
            middle.x += x[index]; middle.y += y[index]; middle.count += 1;
          }
          for (let index = 0; index < nodes.length; index += 1) {
            const middle = middles.get(groups[index]);
            if (!middle) continue;
            forceX[index] += (middle.x / middle.count - x[index]) * COHESION * calm * alpha;
            forceY[index] += (middle.y / middle.count - y[index]) * COHESION * calm * alpha;
          }
        }
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index];
          if (node.pinned) continue;
          node.vx = (node.vx + forceX[index] - x[index] * settings.gravity * calm * alpha) * settings.damping;
          node.vy = (node.vy + forceY[index] - y[index] * settings.gravity * calm * alpha) * settings.damping;
          const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
          if (speed > MAX_STEP) { node.vx *= MAX_STEP / speed; node.vy *= MAX_STEP / speed; }
          x[index] += node.vx; y[index] += node.vy;
        }
        collide(x, y, nodes, settings.collision);
        for (let index = 0; index < nodes.length; index += 1) { nodes[index].x = x[index]; nodes[index].y = y[index]; }
        sim.alpha = Math.max(0.01, alpha * 0.985);
      }
    },
    reheat(value = 1) { sim.alpha = Math.max(sim.alpha, Math.min(1, Math.max(0.01, value))); },
    pin(index, x, y) {
      const node = nodes[index];
      if (!node) return;
      node.x = x; node.y = y; node.vx = 0; node.vy = 0; node.pinned = true;
      sim.reheat(0.6);
    },
    release(index) {
      const node = nodes[index];
      if (!node) return;
      node.pinned = false;
      sim.reheat(0.6);
    },
    energy() {
      if (!nodes.length) return 0;
      let total = 0;
      for (const node of nodes) total += Math.hypot(node.vx, node.vy);
      return total / nodes.length + sim.alpha * 0.01;
    },
    setOptions(next) { settings = { ...settings, ...next }; },
  };
  return sim;
}
