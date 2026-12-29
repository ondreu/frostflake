import type { Rect } from "./canvas";

// What of a box is not covered by the shapes over it, as one path to clip by.
// The shapes overlap each other as they like, and a path has no rule that cuts
// all of them out together. So the box is cut into bands: within a band every
// side is straight, and what is left of it is a row of pieces side by side.

/** A box with round corners; a circle is one whose corners meet. */
export type Cover = Rect & { radius: number };

/** Where a shape begins and ends at this height. */
function span({ x, width, y, height, radius }: Cover, at: number): [number, number] {
  const r = Math.min(radius, width / 2, height / 2);
  const off = Math.max(0, y + r - at, at - (y + height - r));
  const inset = r - Math.sqrt(Math.max(0, r * r - off * off));
  return [x + inset, x + width - inset];
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The path of a `width` × `height` box at 0, 0 without the covers; null when none of them is on it. */
export function cutout(width: number, height: number, covers: Cover[]): string | null {
  const over = covers.filter((cover) => cover.width > 0 && cover.height > 0
    && cover.x < width && cover.x + cover.width > 0 && cover.y < height && cover.y + cover.height > 0);
  if (!over.length) return null;
  const edges = new Set([0, height]);
  for (const { y, width: wide, height: high, radius } of over) {
    const r = Math.min(radius, wide / 2, high / 2);
    for (const [from, to] of [[y, y + r], [y + high - r, y + high]]) {
      edges.add(from);
      edges.add(to);
      // Round corners in steps of one pixel.
      for (let at = Math.ceil(from); at < to; at += 1) edges.add(at);
    }
  }
  const rows = [...edges].filter((at) => at >= 0 && at <= height).sort((a, b) => a - b);
  const parts: string[] = [];
  const piece = (top: number, bottom: number, left: [number, number], right: [number, number]) => {
    if (right[0] - left[0] < 0.01 && right[1] - left[1] < 0.01) return;
    parts.push(`M${round(left[0])} ${round(top)}L${round(Math.max(left[0], right[0]))} ${round(top)}L${round(Math.max(left[1], right[1]))} ${round(bottom)}L${round(left[1])} ${round(bottom)}Z`);
  };
  const clamp = (value: number) => Math.min(width, Math.max(0, value));
  for (let row = 1; row < rows.length; row += 1) {
    const [top, bottom] = [rows[row - 1], rows[row]];
    if (bottom - top < 0.01) continue;
    const middle = (top + bottom) / 2;
    const taken = over.filter((cover) => cover.y < middle && cover.y + cover.height > middle)
      .map((cover) => ({ top: span(cover, top), bottom: span(cover, bottom) }))
      .sort((a, b) => a.top[0] + a.bottom[0] - b.top[0] - b.bottom[0]);
    let left: [number, number] = [0, 0];
    for (const one of taken) {
      piece(top, bottom, left, [clamp(one.top[0]), clamp(one.bottom[0])]);
      left = [Math.max(left[0], clamp(one.top[1])), Math.max(left[1], clamp(one.bottom[1]))];
    }
    piece(top, bottom, left, [width, width]);
  }
  // Nothing is left: a path without area.
  return parts.join("") || "M0 0Z";
}
