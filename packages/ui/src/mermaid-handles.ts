/**
 * The numbers of a chart as things to drag: the top of a bar, a point, the
 * edge of a pie slice, the end of a task. How far the picture moves per unit
 * is read from the picture itself, so nothing here knows the renderer's layout.
 */
import { list, text, type Doc, type Part, type Values } from "./mermaid-parts.ts";
import { dateText, daysOf, later, startOf } from "./mermaid-place.ts";

export type Spot = { x: number; y: number };
export type Handle = {
  id: string;
  key: string;
  at: Spot;
  cursor: string;
  /** The whole element can be held, not only the dot. */
  body?: Element;
  /** What the diagram says when the pointer is at `to`, having started at `from`. */
  change: (from: Spot, to: Spot) => { key: string; values: Values }[];
  say: (changes: { key: string; values: Values }[]) => string;
};

/** A straight line through known values and where they are drawn. */
function scale(pairs: readonly (readonly [number, number])[]): ((place: number) => number) | null {
  const [a] = pairs;
  const b = pairs.reduce((far, pair) => (Math.abs(pair[0] - a[0]) > Math.abs(far[0] - a[0]) ? pair : far), a);
  if (!a || b[0] === a[0] || Math.abs(b[1] - a[1]) < 1) return null;
  return (place) => a[0] + ((place - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
}
const centre = (element: Element): Spot => {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};
/** A number as short as the step calls for. */
const round = (value: number, step: number): string => String(Number((Math.round(value / step) * step).toFixed(6)));
const nice = (span: number): number => 10 ** Math.floor(Math.log10(Math.max(Math.abs(span), 1e-6)) - 1);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const first = (changes: { values: Values }[], name: string) => text(changes[0]?.values[name]);

export function handles(doc: Doc, svg: SVGSVGElement): Handle[] {
  const all = (kind: string) => doc.parts.filter((part) => part.kind === kind && part.line >= 0);
  const drawn = (id: string, extra = "") => Array.from(svg.querySelectorAll(`[data-id]${extra}`)).find((item) => item.getAttribute("data-id") === id);
  switch (doc.kind?.id) {
    case "xychart": return bars(all("bar"), all("line"), svg, text(doc.head?.values.direction) === "horizontal");
    case "quadrant": {
      const squares = [1, 2, 3, 4].map((id) => drawn(String(id))?.querySelector("rect, path") ?? drawn(String(id))).filter((item) => item !== undefined && item !== null).map((item) => item.getBoundingClientRect());
      const [left, right] = [Math.min(...squares.map((box) => box.left)), Math.max(...squares.map((box) => box.right))];
      const [top, bottom] = [Math.min(...squares.map((box) => box.top)), Math.max(...squares.map((box) => box.bottom))];
      return points(all("point"), (part) => drawn(text(part.values.label), ".pele-point"), (place) => (place - left) / (right - left), (place) => (bottom - place) / (bottom - top));
    }
    case "wardley": {
      const parts = all("part");
      const dot = (part: Part) => { const node = drawn(part.id!, ".pele-node"); return node?.querySelector("circle, rect") ?? node; };
      const known = parts.flatMap((part) => { const node = dot(part); return node ? [{ part, at: centre(node) }] : []; });
      const x = scale(known.map(({ part, at }) => [Number(part.values.x), at.x] as const));
      const y = scale(known.map(({ part, at }) => [Number(part.values.y), at.y] as const));
      return x && y ? points(parts, dot, x, y) : [];
    }
    case "pie": return slices(all("slice"), svg);
    case "radar": return curves(doc, all("curve"), svg);
    case "gantt": return tasks(doc, all("task"), (part, index) => drawn(part.id ?? `task${index}`, ".pele-task")?.querySelector("rect, path") ?? undefined);
    case "journey": {
      const drawnFaces = svg.querySelectorAll(".pele-face");
      const faces = all("step").flatMap((part, index) => (drawnFaces[index] ? [{ part, face: drawnFaces[index] }] : []));
      const value = scale(faces.map(({ part, face }) => [Number(part.values.score), centre(face).y] as const));
      return value ? faces.map(({ part, face }) => ({ id: `face:${part.key}`, key: part.key, at: centre(face), cursor: "ns-resize", body: face,
        change: (_: Spot, to: Spot) => [{ key: part.key, values: { score: String(clamp(Math.round(value(to.y)), 1, 5)) } }], say: (changes) => first(changes, "score") })) : [];
    }
    default: return [];
  }
}

function points(parts: Part[], find: (part: Part) => Element | undefined, x: (place: number) => number, y: (place: number) => number): Handle[] {
  return parts.flatMap((part): Handle[] => {
    const node = find(part);
    if (!node) return [];
    return [{ id: `point:${part.key}`, key: part.key, at: centre(node.querySelector("circle") ?? node), cursor: "move", body: node,
      change: (from, to) => [{ key: part.key, values: { x: round(clamp(Number(part.values.x) + x(to.x) - x(from.x), 0, 1), .01), y: round(clamp(Number(part.values.y) + y(to.y) - y(from.y), 0, 1), .01) } }],
      say: (changes) => `${Math.round(Number(first(changes, "x")) * 100)} % · ${Math.round(Number(first(changes, "y")) * 100)} %` }];
  });
}

function bars(barParts: Part[], lineParts: Part[], svg: SVGSVGElement, lying: boolean): Handle[] {
  const place = (at: Spot) => (lying ? at.x : at.y);
  const spots: { part: Part; index: number; node: Element; at: Spot }[] = [];
  const read = (parts: Part[], group: string, tag: string) => parts.forEach((part, order) => {
    Array.from<Element>(svg.querySelectorAll(`.pele-series.${group}`)[order]?.querySelectorAll(tag) ?? []).forEach((node, index) => {
      const box = node.getBoundingClientRect();
      const middle = centre(node);
      spots.push({ part, index, node, at: tag === "circle" ? middle : lying ? { x: box.right, y: middle.y } : { x: middle.x, y: box.top } });
    });
  });
  read(barParts, "pele-bars", "rect");
  read(lineParts, "pele-line", "circle");
  const number = (spot: { part: Part; index: number }) => Number(list(spot.part.values.values)[spot.index]);
  const value = scale(spots.map((spot) => [number(spot), place(spot.at)] as const));
  if (!value) return [];
  const step = nice(Math.max(...spots.map((spot) => Math.abs(number(spot)))));
  return spots.map((spot) => ({ id: `value:${spot.part.key}:${spot.index}`, key: spot.part.key, at: spot.at, cursor: lying ? "ew-resize" : "ns-resize", body: spot.node,
    change: (from, to) => {
      const values = [...list(spot.part.values.values)];
      const next = number(spot) + value(place(to)) - value(place(from));
      values[spot.index] = round(number(spot) >= 0 ? Math.max(next, 0) : next, step);
      return [{ key: spot.part.key, values: { values } }];
    },
    say: (changes) => list(changes[0]?.values.values)[spot.index] ?? "" }));
}

/** Dragging the edge between two slices takes from one and gives to the other. */
function slices(parts: Part[], svg: SVGSVGElement): Handle[] {
  const drawn = parts.map((part) => Array.from(svg.querySelectorAll<SVGPathElement>(".pele-slice")).find((item) => item.getAttribute("data-id") === text(part.values.label)));
  const matrix = drawn[0]?.getScreenCTM();
  const total = parts.reduce((sum, part) => sum + Number(part.values.value), 0);
  if (!matrix || parts.length < 2 || !total) return [];
  const middle = { x: matrix.e, y: matrix.f };
  const ends = drawn.map((path) => /A([\d.]+)[, ][\d.]+ [\d.]+ [01] [01] ([-\d.]+)[, ]([-\d.]+)/.exec(path?.getAttribute("d") ?? ""));
  const angle = (at: Spot) => Math.atan2(at.y - middle.y, at.x - middle.x);
  return parts.slice(0, -1).flatMap((part, index): Handle[] => {
    const end = ends[index];
    const next = parts[index + 1];
    if (!end || !drawn[index + 1]) return [];
    const at = { x: middle.x + Number(end[2]) * matrix.a, y: middle.y + Number(end[3]) * matrix.d };
    const [own, other] = [Number(part.values.value), Number(next.values.value)];
    return [{ id: `slice:${part.key}`, key: part.key, at, cursor: "grab",
      change: (_, to) => {
        let turn = angle(to) - angle(at);
        turn = ((turn + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        const step = nice(total);
        const value = clamp(Number(round(own + (turn / (Math.PI * 2)) * total, step)), step, own + other - step);
        return [{ key: part.key, values: { value: round(value, step / 1000) } }, { key: next.key, values: { value: round(own + other - value, step / 1000) } }];
      },
      say: (changes) => `${first(changes, "value")} · ${text(changes[1]?.values.value)}` }];
  });
}

function curves(doc: Doc, parts: Part[], svg: SVGSVGElement): Handle[] {
  const count = doc.parts.filter((part) => part.kind === "axis").reduce((sum, part) => sum + list(part.values.items).length, 0);
  const spots = parts.flatMap((part) => {
    const path = Array.from(svg.querySelectorAll<SVGPathElement>("path.pele-curve")).find((item) => item.getAttribute("data-id") === part.id);
    const matrix = path?.getScreenCTM();
    const steps = [...(path?.getAttribute("d") ?? "").matchAll(/[MLC]([^MLCZ]+)/g)].map((item) => item[1].trim().split(/[\s,]+/).map(Number).slice(-2)).slice(0, count);
    return matrix && list(part.values.values).length === count ? steps.map(([x, y], index) => ({ part, index, matrix, x, y })) : [];
  });
  const value = scale(spots.map((spot) => [Number(list(spot.part.values.values)[spot.index]), Math.hypot(spot.x, spot.y)] as const));
  if (!value) return [];
  const top = Number(text(doc.parts.find((part) => part.kind === "max")?.values.label)) || Infinity;
  const step = nice(Math.max(...spots.map((spot) => Number(list(spot.part.values.values)[spot.index]))) * 10);
  return spots.map((spot) => {
    const turn = -Math.PI / 2 + (spot.index * Math.PI * 2) / count;
    return { id: `value:${spot.part.key}:${spot.index}`, key: spot.part.key, at: { x: spot.matrix.e + spot.x * spot.matrix.a, y: spot.matrix.f + spot.y * spot.matrix.d }, cursor: "grab",
      change: (_: Spot, to: Spot) => {
        const along = ((to.x - spot.matrix.e) * Math.cos(turn) + (to.y - spot.matrix.f) * Math.sin(turn)) / spot.matrix.a;
        const values = [...list(spot.part.values.values)];
        values[spot.index] = round(clamp(value(Math.max(along, 0)), 0, top), Math.max(step / 10, .1) >= 1 ? 1 : top > 10 ? 1 : .5);
        return [{ key: spot.part.key, values: { values } }];
      },
      say: (changes) => list(changes[0]?.values.values)[spot.index] ?? "" };
  });
}

/** A task moves by its bar and gets longer by its end. */
function tasks(doc: Doc, parts: Part[], find: (part: Part, index: number) => Element | undefined): Handle[] {
  let loose = 0;
  const spots = parts.flatMap((part) => { const node = find(part, part.id ? 0 : (loose += 1)); return node ? [{ part, node, body: node.closest("[data-id]") ?? node, box: node.getBoundingClientRect(), days: daysOf(part) }] : []; });
  const measured = spots.filter((spot) => spot.days && spot.box.width > 4 && spot.node.nodeName === "rect").sort((a, b) => b.box.width - a.box.width)[0];
  if (!measured) return [];
  const day = measured.box.width / measured.days!;
  return spots.flatMap(({ part, node, body, box, days }): Handle[] => {
    const start = startOf(doc, part);
    const at = { x: box.right, y: box.top + box.height / 2 };
    return [
      ...(start === null ? [] : [{ id: `task:${part.key}`, key: part.key, at: { x: box.left, y: at.y }, cursor: "ew-resize", body,
        change: (from: Spot, to: Spot) => { const by = Math.round((to.x - from.x) / day); return by ? [{ key: part.key, values: { start: dateText(later(start, by)) } }] : []; },
        say: (changes: { values: Values }[]) => first(changes, "start") }]),
      ...(days === null || node.nodeName !== "rect" ? [] : [{ id: `length:${part.key}`, key: part.key, at, cursor: "ew-resize",
        change: (from: Spot, to: Spot) => [{ key: part.key, values: { end: `${Math.max(1, Math.round(days + (to.x - from.x) / day))}d` } }],
        say: (changes: { values: Values }[]) => first(changes, "end") }]),
    ];
  });
}
