// Deterministic force layout for the note graph. No WASM and no dependency:
// Barnes-Hut repulsion (O(n log n)), link springs, centre gravity and a
// grid-based collision pass keep 2,000 nodes interactive. The module is
// imported lazily by the graph view, so the core bundle never pays for it.

export type ForceOptions = {
  seed?: number;
  repulsion?: number;
  linkDistance?: number;
  /** The pull of one link for each unit it is too long. */
  linkStrength?: number;
  gravity?: number;
  collision?: number;
  damping?: number;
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

type Cell = {
  cx: number; cy: number; half: number;
  mass: number; mx: number; my: number;
  leaf: boolean; index: number; children: Cell[];
};

const DEFAULTS = {
  seed: 1, repulsion: 5200, linkDistance: 115, linkStrength: 0.02, gravity: 0.0035,
  collision: 34, damping: 0.82,
};
const THETA = 0.85;
const MAX_STEP = 13;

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

function makeCell(cx: number, cy: number, half: number): Cell {
  return { cx, cy, half, mass: 0, mx: 0, my: 0, leaf: true, index: -1, children: [] };
}

function childCell(parent: Cell, index: number): Cell {
  const half = parent.half / 2;
  return makeCell(parent.cx + (index & 1 ? half : -half), parent.cy + (index & 2 ? half : -half), half);
}

function childIndex(cell: Cell, node: ForceNode): number {
  return (node.x >= cell.cx ? 1 : 0) + (node.y >= cell.cy ? 2 : 0);
}

function insert(cell: Cell, index: number, nodes: ForceNode[], depth: number): void {
  cell.mass += 1;
  cell.mx += nodes[index].x;
  cell.my += nodes[index].y;
  if (cell.leaf) {
    if (cell.index < 0) { cell.index = index; return; }
    if (depth > 24) return; // coincident points: aggregate, do not recurse forever
    const previous = cell.index;
    cell.index = -1;
    cell.leaf = false;
    for (const other of [previous, index]) {
      const slot = childIndex(cell, nodes[other]);
      while (cell.children.length <= slot) cell.children.push(childCell(cell, cell.children.length));
      insert(cell.children[slot], other, nodes, depth + 1);
    }
    return;
  }
  const slot = childIndex(cell, nodes[index]);
  while (cell.children.length <= slot) cell.children.push(childCell(cell, cell.children.length));
  insert(cell.children[slot], index, nodes, depth + 1);
}

function tree(nodes: ForceNode[]): Cell {
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x);
    minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y);
  }
  const centreX = (minX + maxX) / 2;
  const centreY = (minY + maxY) / 2;
  const root = makeCell(centreX, centreY, Math.max(maxX - minX, maxY - minY, 1) / 2 + 1);
  for (let index = 0; index < nodes.length; index += 1) insert(root, index, nodes, 0);
  return root;
}

function repel(cell: Cell, node: ForceNode, self: number, strength: number, force: { x: number; y: number }): void {
  if (!cell.mass) return;
  if (cell.leaf) {
    if (cell.index === self) return;
    let dx = node.x - cell.mx / cell.mass;
    let dy = node.y - cell.my / cell.mass;
    let distance = Math.hypot(dx, dy);
    if (distance < 1e-3) {
      const angle = self * 2.399963229728653;
      dx = Math.cos(angle); dy = Math.sin(angle); distance = 1;
    }
    const magnitude = Math.min(60, strength / (distance * distance));
    force.x += (dx / distance) * magnitude;
    force.y += (dy / distance) * magnitude;
    return;
  }
  const dx = node.x - cell.mx / cell.mass;
  const dy = node.y - cell.my / cell.mass;
  const distance = Math.hypot(dx, dy);
  if (distance > 1e-3 && (cell.half * 2) / distance < THETA) {
    const magnitude = Math.min(60, strength * cell.mass / (distance * distance));
    force.x += (dx / distance) * magnitude;
    force.y += (dy / distance) * magnitude;
    return;
  }
  for (const child of cell.children) repel(child, node, self, strength, force);
}

function collide(nodes: ForceNode[], gap: number): void {
  const cells = new Map<string, number[]>();
  const size = Math.max(gap, 1);
  const key = (x: number, y: number) => `${Math.floor(x / size)},${Math.floor(y / size)}`;
  for (let index = 0; index < nodes.length; index += 1) {
    const id = key(nodes[index].x, nodes[index].y);
    const bucket = cells.get(id);
    if (bucket) bucket.push(index); else cells.set(id, [index]);
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const cx = Math.floor(node.x / size);
    const cy = Math.floor(node.y / size);
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        const bucket = cells.get(`${cx + ox},${cy + oy}`);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other <= index) continue;
          const peer = nodes[other];
          let dx = node.x - peer.x;
          let dy = node.y - peer.y;
          let distance = Math.hypot(dx, dy);
          if (distance >= gap) continue;
          if (distance < 1e-3) {
            const angle = (index + other) * 2.399963229728653;
            dx = Math.cos(angle); dy = Math.sin(angle); distance = 1;
          }
          const push = (gap - distance) / 2;
          const ux = dx / distance; const uy = dy / distance;
          if (!node.pinned) { node.x += ux * push; node.y += uy * push; }
          if (!peer.pinned) { peer.x -= ux * push; peer.y -= uy * push; }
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
  const spread = Math.max(320, Math.sqrt(specs.length) * 42);
  const nodes: ForceNode[] = specs.map((spec, index) => {
    const angle = index * 2.399963229728653 + random() * 0.05;
    const radius = Math.sqrt(random()) * spread;
    const before = options.start?.get(spec.id);
    return {
      id: spec.id, x: before?.x ?? Math.cos(angle) * radius, y: before?.y ?? Math.sin(angle) * radius,
      vx: 0, vy: 0, pinned: false, degree: spec.degree ?? 0,
    };
  });
  const links = edges.filter((edge) =>
    Number.isInteger(edge.source) && Number.isInteger(edge.target)
    && edge.source >= 0 && edge.target >= 0
    && edge.source < nodes.length && edge.target < nodes.length);
  const sim: Simulation = {
    nodes,
    alpha: 1,
    tick(times = 1) {
      for (let round = 0; round < times; round += 1) {
        if (!nodes.length) return;
        const alpha = sim.alpha;
        const forces = nodes.map(() => ({ x: 0, y: 0 }));
        const root = tree(nodes);
        for (let index = 0; index < nodes.length; index += 1) {
          repel(root, nodes[index], index, settings.repulsion * alpha, forces[index]);
        }
        for (const { source, target } of links) {
          const a = nodes[source]; const b = nodes[target];
          let dx = b.x - a.x; let dy = b.y - a.y;
          let distance = Math.hypot(dx, dy);
          if (distance < 1e-3) { dx = 1; dy = 0; distance = 1; }
          const magnitude = (distance - settings.linkDistance) * settings.linkStrength * alpha;
          forces[source].x += (dx / distance) * magnitude;
          forces[source].y += (dy / distance) * magnitude;
          forces[target].x -= (dx / distance) * magnitude;
          forces[target].y -= (dy / distance) * magnitude;
        }
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index];
          if (node.pinned) continue;
          const force = forces[index];
          force.x -= node.x * settings.gravity * alpha;
          force.y -= node.y * settings.gravity * alpha;
          node.vx = (node.vx + force.x) * settings.damping;
          node.vy = (node.vy + force.y) * settings.damping;
          const speed = Math.hypot(node.vx, node.vy);
          if (speed > MAX_STEP) { node.vx = node.vx / speed * MAX_STEP; node.vy = node.vy / speed * MAX_STEP; }
          node.x += node.vx; node.y += node.vy;
        }
        collide(nodes, settings.collision);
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
