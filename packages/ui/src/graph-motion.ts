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

export function createMotion(notes: number, links: readonly Pair[], pairs: readonly Pair[]) {
  const motion = {
    /** From 0 to 1: how much the picture has stepped back behind what is lit. */
    focus: 0,
    lit: new Float32Array(notes),
    over: new Float32Array(notes),
    names: new Float32Array(notes),
    /** What the drawing asked for; `names` goes there. */
    wanted: new Float32Array(notes),
    links: new Float32Array(links.length),
    pairs: new Float32Array(pairs.length),
    busy: true,
    /** One step of `ms` milliseconds; false when everything has arrived. */
    step(ms: number, goal: MotionGoal): boolean {
      let busy = false;
      const part = (time: number) => 1 - Math.exp(-ms / time);
      const go = (list: Float32Array, index: number, to: number, step: number) => {
        const left = to - list[index];
        if (Math.abs(left) < 0.005) { list[index] = to; return; }
        list[index] += left * step;
        busy = true;
      };
      const { lit, one, over } = goal;
      const focus = lit && goal.dims ? 1 : 0;
      if (Math.abs(focus - motion.focus) < 0.005) motion.focus = focus;
      else { motion.focus += (focus - motion.focus) * part(140); busy = true; }
      const slow = part(120); const quick = part(60);
      const touches = ({ source, target }: Pair) => one !== null ? source === one || target === one : false;
      for (let index = 0; index < notes; index += 1) {
        go(motion.lit, index, lit?.has(index) ? 1 : 0, slow);
        go(motion.over, index, index === over ? 1 : 0, quick);
        go(motion.names, index, motion.wanted[index], slow);
      }
      links.forEach((link, index) => go(motion.links, index, touches(link) ? 1 : 0, slow));
      pairs.forEach((pair, index) => go(motion.pairs, index, touches(pair) ? 1 : 0, slow));
      motion.busy = busy;
      return busy;
    },
  };
  return motion;
}
export type Motion = ReturnType<typeof createMotion>;
