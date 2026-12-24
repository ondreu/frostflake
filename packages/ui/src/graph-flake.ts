// The graph as a snowflake: the best linked note in the middle, six equal arms
// with branches around it, and a place on them for every note. Notes that link
// to each other share an arm, the best linked ones closest to the middle.

type Edge = { source: number; target: number };
type Place = { x: number; y: number };

const ARMS = 6;
const TURN = Math.PI / 3;
/** From one note to the next along an arm. */
export const FLAKE_STEP = 46;
/** Notes that try to trade places with others of their arm, and how often. */
const TRADES = 24;

/** The places of one arm that points right, for `count` notes: its middle line and pairs of branches. */
function armPlaces(count: number): Place[] {
  for (let length = 1; ; length += 1) {
    const every = 2 + Math.floor(length / 14);
    const places: (Place & { off: number; out: number })[] = [];
    for (let out = 1; out <= length; out += 1) places.push({ x: out, y: 0, off: 0, out });
    for (let out = every; out < length; out += every) {
      // Longest in the middle of the arm; never as far as the next arm's branches.
      const reach = Math.floor(Math.min(out * 0.72, (length - out) * 0.8));
      for (let off = 1; off <= reach; off += 1) {
        for (const side of [-1, 1]) places.push({ x: out + off * Math.cos(TURN), y: side * off * Math.sin(TURN), off, out });
      }
    }
    if (places.length < count) continue;
    // What is not needed is left out at the ends of the branches, on both sides alike.
    return places.sort((a, b) => a.off - b.off || a.out - b.out || a.y - b.y).slice(0, count)
      .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || a.y - b.y);
  }
}

/** The notes of each arm: from a well linked one outwards, always the note most tied to the arm so far. */
function share(near: number[][], rest: Set<number>, sizes: number[]): number[][] {
  const byLinks = [...rest].sort((a, b) => near[b].length - near[a].length || a - b);
  const linked = byLinks.filter((index) => near[index].length).length;
  const part = linked / Math.max(1, rest.size);
  let first = 0;
  const arms = sizes.map((size) => {
    const most = Math.ceil(size * part);
    const arm: number[] = [];
    const ties = new Map<number, number>();
    while (arm.length < most) {
      let best = -1; let tied = 0;
      for (const [index, links] of ties) {
        const tie = links / near[index].length + links / 1e4;
        if (tie > tied) { best = index; tied = tie; }
      }
      if (best < 0) {
        while (first < byLinks.length && !rest.has(byLinks[first])) first += 1;
        if (first === byLinks.length) break;
        best = byLinks[first];
      }
      rest.delete(best); ties.delete(best);
      arm.push(best);
      for (const other of near[best]) if (rest.has(other)) ties.set(other, (ties.get(other) ?? 0) + 1);
    }
    return arm;
  });
  // Notes without links take what is left, at the ends.
  const left = [...rest];
  arms.forEach((arm, at) => { while (arm.length < sizes[at] && left.length) arm.push(left.shift()!); });
  return arms;
}

/** A place for each of `count` notes; the same graph always gets the same ones. */
export function flakePlaces(count: number, links: Edge[], step = FLAKE_STEP): Place[] {
  const places = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
  if (count < 2) return places;
  const sets = places.map(() => new Set<number>());
  for (const { source, target } of links) if (source !== target) { sets[source].add(target); sets[target].add(source); }
  const near = sets.map((set) => [...set]);
  let middle = 0;
  near.forEach((list, index) => { if (list.length > near[middle].length) middle = index; });
  const rest = new Set(places.keys());
  rest.delete(middle);
  const sizes = Array.from({ length: ARMS }, (_, arm) => Math.floor((count - 1 + ARMS - 1 - arm) / ARMS));
  const arms = share(near, rest, sizes);
  arms.forEach((arm, at) => {
    // The first arm points up, as a snowflake is drawn.
    const cos = Math.cos(at * TURN - Math.PI / 2); const sin = Math.sin(at * TURN - Math.PI / 2);
    armPlaces(arm.length).forEach(({ x, y }, index) => { places[arm[index]] = { x: (x * cos - y * sin) * step, y: (x * sin + y * cos) * step }; });
  });
  // Two notes of an arm trade places when that makes their links shorter.
  const reach = (index: number, at: Place, but: number) => {
    let sum = 0;
    for (const other of near[index]) if (other !== but) sum += Math.hypot(places[other].x - at.x, places[other].y - at.y);
    return sum;
  };
  let seed = 7;
  for (let round = 0; round < TRADES; round += 1) for (const arm of arms) for (const a of arm) {
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
    const b = arm[Math.floor(seed / 4294967296 * arm.length)];
    if (a === b) continue;
    const from = places[a]; const to = places[b];
    if (reach(a, to, b) + reach(b, from, a) < reach(a, from, b) + reach(b, to, a)) { places[a] = to; places[b] = from; }
  }
  return places;
}
