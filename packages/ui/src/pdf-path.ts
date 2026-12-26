// SVG path data as the lines and curves PDF knows, and the arrowheads on them.

export type Segment = ["M" | "L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];
/** a b c d e f, as in SVG and PDF. */
export type Matrix = readonly [number, number, number, number, number, number];

/** `inner` happens first, then `outer`. */
export const times = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1], outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3], outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4], outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

const COUNT: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

export function pathSegments(data: string): Segment[] {
  const out: Segment[] = [];
  const reader = /([MLHVCSQTAZ])|([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/gi;
  let x = 0, y = 0, startX = 0, startY = 0, lastX = 0, lastY = 0, before = "";
  // Arc flags may stand without a space (`a1 1 0 01.5.5`), so each command reads its own numbers.
  const commands = [...data.matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi)];
  for (const [, letter, rest] of commands) {
    let kind = letter.toUpperCase();
    const relative = letter !== kind;
    const values: number[] = [];
    if (kind === "A") {
      const arc = /\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,?\s*([01])\s*,?\s*([01])\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/gi;
      for (const match of rest.matchAll(arc)) values.push(...match.slice(1).map(Number));
    } else for (const match of rest.matchAll(reader)) values.push(Number(match[2]));
    const size = COUNT[kind];
    if (kind === "Z") {
      out.push(["Z"]);
      x = startX; y = startY; before = "Z";
      continue;
    }
    for (let at = 0; at + size <= values.length; at += size) {
      const v = values.slice(at, at + size), dx = relative ? x : 0, dy = relative ? y : 0;
      const curve = (x1: number, y1: number, x2: number, y2: number, toX: number, toY: number) => {
        out.push(["C", x1, y1, x2, y2, toX, toY]);
        x = toX; y = toY;
      };
      const quadratic = (cx: number, cy: number, toX: number, toY: number) => {
        lastX = cx; lastY = cy;
        curve(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3, toX + (cx - toX) * 2 / 3, toY + (cy - toY) * 2 / 3, toX, toY);
      };
      switch (kind) {
        case "M": case "L":
          x = v[0] + dx; y = v[1] + dy;
          out.push([kind, x, y]);
          if (kind === "M") { startX = x; startY = y; }
          break;
        case "H": x = v[0] + dx; out.push(["L", x, y]); break;
        case "V": y = v[0] + dy; out.push(["L", x, y]); break;
        case "C": lastX = v[2] + dx; lastY = v[3] + dy; curve(v[0] + dx, v[1] + dy, lastX, lastY, v[4] + dx, v[5] + dy); break;
        case "S": {
          const [x1, y1] = "CS".includes(before) && before ? [2 * x - lastX, 2 * y - lastY] : [x, y];
          lastX = v[0] + dx; lastY = v[1] + dy;
          curve(x1, y1, lastX, lastY, v[2] + dx, v[3] + dy);
          break;
        }
        case "Q": quadratic(v[0] + dx, v[1] + dy, v[2] + dx, v[3] + dy); break;
        case "T": {
          const [cx, cy] = "QT".includes(before) && before ? [2 * x - lastX, 2 * y - lastY] : [x, y];
          quadratic(cx, cy, v[0] + dx, v[1] + dy);
          break;
        }
        case "A": for (const part of arcCurves(x, y, v[0], v[1], v[2], v[3] === 1, v[4] === 1, v[5] + dx, v[6] + dy)) curve(...part); x = v[5] + dx; y = v[6] + dy; break;
      }
      before = kind;
      // More pairs after a move are lines.
      if (kind === "M") kind = "L";
    }
  }
  return out;
}

type Curve = [number, number, number, number, number, number];

function arcCurves(x1: number, y1: number, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, x2: number, y2: number): Curve[] {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) return [[x1, y1, x2, y2, x2, y2]];
  const phi = turn * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const mx = cos * (x1 - x2) / 2 + sin * (y1 - y2) / 2, my = -sin * (x1 - x2) / 2 + cos * (y1 - y2) / 2;
  const grow = Math.sqrt(Math.max(1, mx * mx / (rx * rx) + my * my / (ry * ry)));
  rx *= grow; ry *= grow;
  const under = rx * rx * my * my + ry * ry * mx * mx;
  const root = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - under) / under));
  const cx = root * rx * my / ry, cy = -root * ry * mx / rx;
  const from = Math.atan2((my - cy) / ry, (mx - cx) / rx);
  let sweepBy = Math.atan2((-my - cy) / ry, (-mx - cx) / rx) - from;
  if (sweep && sweepBy < 0) sweepBy += 2 * Math.PI;
  if (!sweep && sweepBy > 0) sweepBy -= 2 * Math.PI;
  const pieces = Math.max(1, Math.ceil(Math.abs(sweepBy) / (Math.PI / 2) - 1e-9)), step = sweepBy / pieces, reach = 4 / 3 * Math.tan(step / 4);
  const point = (ux: number, uy: number): [number, number] => [
    cos * rx * ux - sin * ry * uy + cos * cx - sin * cy + (x1 + x2) / 2,
    sin * rx * ux + cos * ry * uy + sin * cx + cos * cy + (y1 + y2) / 2];
  return Array.from({ length: pieces }, (_, index): Curve => {
    const a = from + index * step, b = a + step;
    return [...point(Math.cos(a) - reach * Math.sin(a), Math.sin(a) + reach * Math.cos(a)),
      ...point(Math.cos(b) + reach * Math.sin(b), Math.sin(b) - reach * Math.cos(b)), ...point(Math.cos(b), Math.sin(b))];
  });
}

const K = 0.5522847498;
export function ellipseSegments(cx: number, cy: number, rx: number, ry: number): Segment[] {
  return [["M", cx + rx, cy], ["C", cx + rx, cy + ry * K, cx + rx * K, cy + ry, cx, cy + ry], ["C", cx - rx * K, cy + ry, cx - rx, cy + ry * K, cx - rx, cy],
    ["C", cx - rx, cy - ry * K, cx - rx * K, cy - ry, cx, cy - ry], ["C", cx + rx * K, cy - ry, cx + rx, cy - ry * K, cx + rx, cy], ["Z"]];
}

/** A rectangle with its corners rounded: top left, top right, bottom right, bottom left. */
export function boxSegments(x: number, y: number, width: number, height: number, corners: number[] = []): Segment[] {
  const limit = Math.min(width, height) / 2;
  const [tl, tr, br, bl] = [0, 1, 2, 3].map((corner) => Math.max(0, Math.min(corners[corner] ?? 0, limit)));
  if (!tl && !tr && !br && !bl) return [["M", x, y], ["L", x + width, y], ["L", x + width, y + height], ["L", x, y + height], ["Z"]];
  const right = x + width, bottom = y + height, c = 1 - K;
  return [["M", x + tl, y], ["L", right - tr, y], ["C", right - tr * c, y, right, y + tr * c, right, y + tr],
    ["L", right, bottom - br], ["C", right, bottom - br * c, right - br * c, bottom, right - br, bottom],
    ["L", x + bl, bottom], ["C", x + bl * c, bottom, x, bottom - bl * c, x, bottom - bl],
    ["L", x, y + tl], ["C", x, y + tl * c, x + tl * c, y, x + tl, y], ["Z"]];
}

/** Where a viewBox lands in the box of its picture; `align` and `slice` as in `preserveAspectRatio` (1 none, 2 xMinYMin … 10 xMaxYMax). */
export function viewMatrix(view: { x: number; y: number; width: number; height: number }, box: { x: number; y: number; width: number; height: number }, align = 6, slice = false): Matrix {
  let across = box.width / view.width, down = box.height / view.height;
  if (align !== 1) across = down = slice ? Math.max(across, down) : Math.min(across, down);
  const at = align < 2 ? 0 : align - 2, left = align === 1 ? 0 : (at % 3) / 2, up = align === 1 ? 0 : Math.floor(at / 3) / 2;
  return [across, 0, 0, down, box.x + (box.width - view.width * across) * left - view.x * across, box.y + (box.height - view.height * down) * up - view.y * down];
}

export type Corner = { x: number; y: number; /** Radians, along the line. */ angle: number; at: "start" | "mid" | "end" };

/** The points markers stand on, each with the direction of the line there. */
export function corners(segments: Segment[]): Corner[] {
  const points: { x: number; y: number; into: number | null; out: number | null }[] = [];
  let startX = 0, startY = 0;
  for (const segment of segments) {
    const last = points[points.length - 1];
    if (segment[0] === "M") { [, startX, startY] = segment; points.push({ x: startX, y: startY, into: null, out: null }); continue; }
    if (!last) continue;
    const to = segment[0] === "Z" ? [startX, startY] : segment.slice(-2) as number[];
    const direction = (fromX: number, fromY: number, toX: number, toY: number) => Math.hypot(toX - fromX, toY - fromY) > 1e-6 ? Math.atan2(toY - fromY, toX - fromX) : null;
    const straight = direction(last.x, last.y, to[0], to[1]);
    if (segment[0] === "C") {
      const [, x1, y1, x2, y2, x, y] = segment;
      last.out = direction(last.x, last.y, x1, y1) ?? direction(last.x, last.y, x2, y2) ?? straight;
      points.push({ x, y, into: direction(x2, y2, x, y) ?? direction(x1, y1, x, y) ?? straight, out: null });
    } else {
      last.out = straight;
      points.push({ x: to[0], y: to[1], into: straight, out: null });
    }
  }
  return points.map(({ x, y, into, out }, index) => {
    const middle = into !== null && out !== null ? Math.atan2(Math.sin(into) + Math.sin(out), Math.cos(into) + Math.cos(out)) : into ?? out ?? 0;
    return { x, y, angle: middle, at: index === 0 ? "start" : index === points.length - 1 ? "end" : "mid" };
  });
}
