// The arrow keys on the welcome screen: from one button to the nearest one
// that way, as they stand on the screen. Pure, so `node --test` runs it.

export type Place = { left: number; top: number; right: number; bottom: number };
const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as const;
export type Arrow = keyof typeof ARROWS;
export const isArrow = (key: string): key is Arrow => Object.hasOwn(ARROWS, key);

/** How far apart two spans are; 0 where they overlap. */
const apart = (from: number, to: number, start: number, end: number) => Math.max(0, start - to, from - end);

/** The place `key` leads to from `from`, or -1 when there is nothing that way. */
export function nearest(key: Arrow, from: Place, places: readonly Place[]): number {
  const [across, down] = ARROWS[key];
  let best = -1, least = Infinity;
  places.forEach((to, index) => {
    const ahead = across ? across * ((to.left + to.right) - (from.left + from.right)) / 2 : down * ((to.top + to.bottom) - (from.top + from.bottom)) / 2;
    if (ahead <= 1) return;
    const beside = across ? apart(from.top, from.bottom, to.top, to.bottom) : apart(from.left, from.right, to.left, to.right);
    // What stands straight ahead comes before what is only a little nearer.
    const far = ahead + beside * 30;
    if (far < least) { least = far; best = index; }
  });
  return best;
}
