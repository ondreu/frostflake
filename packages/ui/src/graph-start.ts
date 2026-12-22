// Where the notes of a large graph start. From a random cloud thousands of
// notes never untangle, and every topic ends up in one ball. Here notes that
// link to each other are first gathered into groups, the groups are laid out
// as if each were one big note, and then the notes are put into their group.

type Edge = { source: number; target: number };
type Level = { mass: Float64Array; edges: Map<number, number>[]; parent?: Int32Array };

/** Room for one note, so that groups keep the space their notes will need. */
const ROOM = 30;
const FEW = 260;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Each note joins its best linked neighbour that is still free to take it. */
function gather(level: Level): Level | null {
  const count = level.mass.length;
  const parent = new Int32Array(count).fill(-1);
  const pull = level.edges.map((near) => { let sum = 0; for (const weight of near.values()) sum += weight; return sum; });
  const order = Array.from({ length: count }, (_, index) => index).sort((a, b) => pull[b] - pull[a] || a - b);
  const total = level.mass.reduce((sum, mass) => sum + mass, 0);
  const most = total / 12;
  const mass: number[] = [];
  for (const at of order) {
    if (parent[at] >= 0) continue;
    // Join the group most of its links go to; else start one with the free neighbours.
    const votes = new Map<number, number>();
    for (const [other, weight] of level.edges[at]) if (parent[other] >= 0) votes.set(parent[other], (votes.get(parent[other]) ?? 0) + weight);
    let best = -1; let most_ = 0;
    for (const [group, weight] of votes) if (weight > most_ && mass[group] + level.mass[at] <= most) { best = group; most_ = weight; }
    if (best >= 0 && most_ * 2 >= pull[at]) { parent[at] = best; mass[best] += level.mass[at]; continue; }
    const group = mass.length;
    parent[at] = group;
    mass.push(level.mass[at]);
    for (const other of level.edges[at].keys()) {
      if (parent[other] >= 0 || mass[group] + level.mass[other] > most) continue;
      if ((level.edges[at].get(other) ?? 0) * 3 < pull[other]) continue;
      parent[other] = group;
      mass[group] += level.mass[other];
    }
  }
  if (mass.length > count * 0.9) return null;
  const edges = mass.map(() => new Map<number, number>());
  level.edges.forEach((near, from) => {
    for (const [to, weight] of near) {
      const a = parent[from]; const b = parent[to];
      if (a !== b) edges[a].set(b, (edges[a].get(b) ?? 0) + weight);
    }
  });
  level.parent = parent;
  return { mass: Float64Array.from(mass), edges };
}

/** Moves groups until linked ones are near and none covers another. */
function settle(level: Level, x: Float64Array, y: Float64Array, rounds: number): void {
  const count = level.mass.length;
  const radius = Float64Array.from(level.mass, (mass) => Math.sqrt(mass) * ROOM * 0.75);
  const moveX = new Float64Array(count); const moveY = new Float64Array(count);
  const size = Math.sqrt(level.mass.reduce((sum, mass) => sum + mass, 0)) * ROOM;
  for (let round = 0; round < rounds; round += 1) {
    const heat = 1 - round / rounds;
    moveX.fill(0); moveY.fill(0);
    for (let a = 0; a < count; a += 1) {
      for (let b = a + 1; b < count; b += 1) {
        let dx = x[a] - x[b]; let dy = y[a] - y[b];
        let distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 1e-6) { dx = Math.cos(a * GOLDEN); dy = Math.sin(a * GOLDEN); distance = 1; }
        const reach = radius[a] + radius[b];
        const push = distance < reach ? (reach - distance) / 2 + reach * 0.03 : reach * reach * 0.03 / distance;
        const share = level.mass[b] / (level.mass[a] + level.mass[b]);
        moveX[a] += dx / distance * push * share * 2; moveY[a] += dy / distance * push * share * 2;
        moveX[b] -= dx / distance * push * (1 - share) * 2; moveY[b] -= dy / distance * push * (1 - share) * 2;
      }
    }
    for (let a = 0; a < count; a += 1) {
      let sum = 0; let toX = 0; let toY = 0;
      for (const [b, weight] of level.edges[a]) {
        const dx = x[b] - x[a]; const dy = y[b] - y[a];
        const distance = Math.sqrt(dx * dx + dy * dy) || 1;
        const pull = Math.max(0, distance - radius[a] - radius[b]) / distance * weight;
        toX += dx * pull; toY += dy * pull; sum += weight;
      }
      if (sum > 0) { moveX[a] += toX / sum * 0.5 * heat; moveY[a] += toY / sum * 0.5 * heat; }
      moveX[a] -= x[a] * 0.02; moveY[a] -= y[a] * 0.02;
      const length = Math.sqrt(moveX[a] ** 2 + moveY[a] ** 2);
      const limit = size * (0.004 + 0.08 * heat);
      const kept = length > limit ? limit / length : 1;
      x[a] += moveX[a] * kept; y[a] += moveY[a] * kept;
    }
  }
}

/** A place for each of `count` notes; the same graph always gets the same ones. */
export function startPlaces(count: number, links: Edge[]): { x: number; y: number }[] {
  const near = Array.from({ length: count }, () => new Map<number, number>());
  for (const { source, target } of links) {
    if (source === target) continue;
    near[source].set(target, (near[source].get(target) ?? 0) + 1);
    near[target].set(source, (near[target].get(source) ?? 0) + 1);
  }
  // Notes without links stay out of it: they take the edge of the picture.
  const linked: number[] = []; const loose: number[] = [];
  near.forEach((edges, index) => (edges.size ? linked : loose).push(index));
  const position = new Map(linked.map((index, at) => [index, at]));
  const levels: Level[] = [{
    mass: new Float64Array(linked.length).fill(1),
    edges: linked.map((index) => new Map([...near[index]].map(([other, weight]) => [position.get(other)!, weight]))),
  }];
  while (levels[levels.length - 1].mass.length > FEW) {
    const next = gather(levels[levels.length - 1]);
    if (!next) break;
    levels.push(next);
  }
  let level = levels[levels.length - 1];
  const spread = Math.sqrt(linked.length) * ROOM;
  let x = Float64Array.from(level.mass, (_, index) => Math.cos(index * GOLDEN) * Math.sqrt((index + 0.5) / level.mass.length) * spread);
  let y = Float64Array.from(level.mass, (_, index) => Math.sin(index * GOLDEN) * Math.sqrt((index + 0.5) / level.mass.length) * spread);
  if (level.mass.length <= 3000) settle(level, x, y, level.mass.length <= FEW * 2 ? 300 : 60);
  for (let step = levels.length - 2; step >= 0; step -= 1) {
    const finer = levels[step];
    const parent = finer.parent!;
    const taken = new Float64Array(level.mass.length);
    const nextX = new Float64Array(finer.mass.length); const nextY = new Float64Array(finer.mass.length);
    // The biggest part of a group takes its middle, the rest go round it.
    const order = Array.from(finer.mass, (_, index) => index).sort((a, b) => finer.mass[b] - finer.mass[a]
      || finer.edges[b].size - finer.edges[a].size || a - b);
    for (const at of order) {
      const group = parent[at];
      const radius = Math.sqrt(taken[group]) * ROOM * 0.62;
      const angle = (taken[group] + group) * GOLDEN;
      nextX[at] = x[group] + Math.cos(angle) * radius;
      nextY[at] = y[group] + Math.sin(angle) * radius;
      taken[group] += finer.mass[at];
    }
    level = finer; x = nextX; y = nextY;
    if (level.mass.length <= 2500) settle(level, x, y, 40);
  }
  const places = new Array<{ x: number; y: number }>(count);
  let edge = 0;
  linked.forEach((index, at) => { places[index] = { x: x[at], y: y[at] }; edge = Math.max(edge, Math.hypot(x[at], y[at])); });
  loose.forEach((index, at) => {
    const radius = Math.sqrt(edge * edge + (at + 1) * ROOM * ROOM * 0.9);
    places[index] = { x: Math.cos(at * GOLDEN) * radius, y: Math.sin(at * GOLDEN) * radius };
  });
  return places;
}
