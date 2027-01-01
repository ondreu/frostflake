/** The blocks from the first one that reaches below `top` to the last one that starts above `bottom`. They stand one under another: half of what is left goes with each look. */
export function blocksWithin(edges: { length: number; top: (at: number) => number; bottom: (at: number) => number }, top: number, bottom: number): [from: number, to: number] {
  const first = (is: (at: number) => boolean) => {
    let from = 0, to = edges.length;
    while (from < to) { const at = (from + to) >> 1; if (is(at)) to = at; else from = at + 1; }
    return from;
  };
  const from = first((at) => edges.bottom(at) > top);
  return [from, Math.max(from, first((at) => edges.top(at) >= bottom))];
}
