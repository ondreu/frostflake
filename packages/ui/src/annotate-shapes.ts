// The one drawn shape of the PDF editor. Self-contained, so `node --test` runs it.

/** The size of a note's bubble in points. */
export const BUBBLE = { width: 22, height: 20 };

type Place = [number, number];

/**
 * A speech bubble whose tip is at 0, 0, up being positive: a start, then curves
 * of three places each, as the PDF library takes an outline. `place` puts each
 * place on the page.
 */
export function drawnAs(place: (at: Place) => Place): number[] {
  const [left, right, top, bottom, r] = [-5, BUBBLE.width - 5, BUBBLE.height, 5, 4];
  const line = [NaN, NaN, NaN, NaN, ...place([0, 0])];
  let now: Place = [0, 0];
  const curve = (a: Place, b: Place, to: Place) => { line.push(...place(a), ...place(b), ...place(to)); now = to; };
  const straight = (to: Place) => curve([now[0] + (to[0] - now[0]) / 3, now[1] + (to[1] - now[1]) / 3], [now[0] + (to[0] - now[0]) * 2 / 3, now[1] + (to[1] - now[1]) * 2 / 3], to);
  /** A round corner at `corner`, ending at `to`. */
  const round = (corner: Place, to: Place) => curve([now[0] + (corner[0] - now[0]) * 0.55, now[1] + (corner[1] - now[1]) * 0.55], [to[0] + (corner[0] - to[0]) * 0.55, to[1] + (corner[1] - to[1]) * 0.55], to);
  straight([0, bottom]);
  straight([left + r, bottom]); round([left, bottom], [left, bottom + r]);
  straight([left, top - r]); round([left, top], [left + r, top]);
  straight([right - r, top]); round([right, top], [right, top - r]);
  straight([right, bottom + r]); round([right, bottom], [right - r, bottom]);
  straight([6, bottom]);
  straight([0, 0]);
  return line;
}
