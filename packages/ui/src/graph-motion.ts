// What the pointer changes in the graph never jumps: every note, link and name
// has a number of its own that goes to its goal little by little. The brightness
// of the whole picture used to flip on every note the pointer crossed.

/** How long the pointer rests on a note before its links light up, and how long they stay after it left. */
export const REST = 110;
export const REST_NEXT = 80;
export const LET_GO = 220;

/** The wait before the graph answers to the note under the pointer. */
export const answerAfter = (under: number | null, shown: number | null): number =>
  under === null ? LET_GO : shown === null ? REST : REST_NEXT;

export type MotionGoal = {
  /** The notes to light up; null when nothing is pointed at. */
  lit: ReadonlySet<number> | null;
  /** The note whose links are lit; null for a group. */
  one: number | null;
  /** The other notes step back. */
  dims: boolean;
  /** The note right under the pointer. */
  over: number | null;
};
type Pair = { source: number; target: number };

/** A list of numbers on their way to their goals. Only those that have not arrived are looked at. */
function fades(length: number) {
  const values = new Float32Array(length);
  const going = new Set<number>();
  return {
    values, going,
    /** One step for all that are on their way; false when all have arrived. */
    step(goal: (index: number) => number, part: number): boolean {
      let busy = false;
      for (const index of going) {
        const to = goal(index);
        const left = to - values[index];
        if (Math.abs(left) < 0.005) { values[index] = to; going.delete(index); continue; }
        values[index] += left * part;
        busy = true;
      }
      return busy;
    },
  };
}

type Kept = { focus: number; lit: Float32Array; over: Float32Array; names: Float32Array; named: ReadonlySet<number>; ringed: ReadonlySet<number> };

export function createMotion(notes: number, links: readonly Pair[], pairs: readonly Pair[]) {
  const lists = { lit: fades(notes), over: fades(notes), names: fades(notes), links: fades(links.length), pairs: fades(pairs.length) };
  let last: MotionGoal = { lit: null, one: null, dims: false, over: null };
  let wanted: ReadonlyMap<number, number> = new Map();
  const touches = ({ source, target }: Pair, one: number | null) => one !== null && (source === one || target === one);
  const motion = {
    /** From 0 to 1: how much the picture has stepped back behind what is lit. */
    focus: 0,
    lit: lists.lit.values,
    over: lists.over.values,
    names: lists.names.values,
    links: lists.links.values,
    pairs: lists.pairs.values,
    /** The notes with a name on the screen. */
    named: new Set<number>(),
    /** The notes the pointer is on or has just left. */
    ringed: new Set<number>(),
    busy: true,
    /** What the drawing asked for: the names to be shown, and how clearly; the others go. */
    want(next: ReadonlyMap<number, number>): void {
      wanted = next;
      for (const index of motion.named) lists.names.going.add(index);
      for (const index of next.keys()) { lists.names.going.add(index); motion.named.add(index); }
      if (lists.names.going.size) motion.busy = true;
    },
    /** One step of `ms` milliseconds; false when everything has arrived. */
    step(ms: number, goal: MotionGoal): boolean {
      const { lit, one, over } = goal;
      if (lit !== last.lit) for (const set of [last.lit, lit]) for (const index of set ?? []) lists.lit.going.add(index);
      for (const index of [last.over, over]) if (index !== null && over !== last.over) { lists.over.going.add(index); motion.ringed.add(index); }
      if (one !== last.one) {
        links.forEach((link, index) => { if (touches(link, one) || touches(link, last.one)) lists.links.going.add(index); });
        pairs.forEach((pair, index) => { if (touches(pair, one) || touches(pair, last.one)) lists.pairs.going.add(index); });
      }
      last = goal;
      const part = (time: number) => 1 - Math.exp(-ms / time);
      let busy = false;
      const focus = lit && goal.dims ? 1 : 0;
      if (Math.abs(focus - motion.focus) < 0.005) motion.focus = focus;
      else { motion.focus += (focus - motion.focus) * part(140); busy = true; }
      const slow = part(120); const quick = part(60);
      busy = lists.lit.step((index) => lit?.has(index) ? 1 : 0, slow) || busy;
      busy = lists.over.step((index) => index === over ? 1 : 0, quick) || busy;
      busy = lists.names.step((index) => wanted.get(index) ?? 0, slow) || busy;
      busy = lists.links.step((index) => touches(links[index], one) ? 1 : 0, slow) || busy;
      busy = lists.pairs.step((index) => touches(pairs[index], one) ? 1 : 0, slow) || busy;
      for (const index of motion.named) if (!motion.names[index] && !wanted.has(index)) motion.named.delete(index);
      for (const index of motion.ringed) if (!motion.over[index] && index !== over) motion.ringed.delete(index);
      motion.busy = busy;
      return busy;
    },
    /** Goes on from another picture of the same notes; what is lit and named fades from there. */
    follow(before: Kept): void {
      motion.focus = before.focus;
      for (const key of ["lit", "over", "names"] as const) {
        motion[key].set(before[key]);
        motion[key].forEach((value, index) => { if (value) lists[key].going.add(index); });
      }
      for (const index of before.named) motion.named.add(index);
      for (const index of before.ringed) motion.ringed.add(index);
    },
  };
  return motion;
}
export type Motion = ReturnType<typeof createMotion>;
