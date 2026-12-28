// JSON Canvas 1.0 (https://jsoncanvas.org): reading a `.canvas` file into
// nodes and edges to draw, the geometry to draw them, and the editor's pure
// model: edge sides, snapping, selection, and resize bounds. Every write is
// a change list for the core planner. Self-contained so `node --test` runs it.

import type { CanvasChange } from "./host";

export type Side = "top" | "right" | "bottom" | "left";

type Box = {
  id: string; x: number; y: number; width: number; height: number; color?: string;
  /** The file holds fields for it that this view does not know. */
  more?: true;
};

/** How large a text card's words are; a card that says nothing has the usual size. */
export type TextSize = "large";

export type CanvasNode =
  | (Box & { type: "text"; text: string; textSize?: TextSize })
  | (Box & { type: "file"; file: string; subpath?: string })
  | (Box & { type: "link"; url: string })
  | (Box & { type: "group"; label?: string; background?: string; backgroundStyle?: BackgroundStyle });

/** How a group's background image fills it (JSON Canvas `backgroundStyle`). */
export type BackgroundStyle = "cover" | "ratio" | "repeat";

export type CanvasEdge = {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  /** Whether each end has an arrow: by default only the end at `toNode`. */
  fromArrow: boolean;
  toArrow: boolean;
  color?: string;
  label?: string;
  /** The file holds fields for it that this view does not know. */
  more?: true;
};

export type Canvas = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** What was skipped, in words; the rest is still drawn. */
  problems: string[];
};

const SIDES: Side[] = ["top", "right", "bottom", "left"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const side = (value: unknown) => (SIDES as unknown[]).includes(value) ? value as Side : undefined;

/** What this view knows of a node of each kind, besides its box. */

/**
 * Reads a canvas file. Throws an Error with a message in words when the
 * file is not JSON or not a canvas at all; skips (and names in `problems`)
 * single nodes and edges it cannot draw.
 */
export function parseCanvas(source: string): Canvas {
  let data: unknown;
  try {
    data = source.trim() === "" ? {} : JSON.parse(source.replace(/^﻿/, ""));
  } catch {
    throw new Error("This canvas file is not valid JSON, so it cannot be drawn. Its text is under Source.");
  }
  if (!isObject(data)) throw new Error("This file is not a canvas: it holds no nodes or edges.");
  const problems: string[] = [];
  const nodes: CanvasNode[] = [];
  const ids = new Set<string>();
  const rawNodes = Array.isArray(data.nodes) ? data.nodes : [];
  const rawEdges = Array.isArray(data.edges) ? data.edges : [];
  if (data.nodes !== undefined && !Array.isArray(data.nodes)) problems.push("The node list is not a list.");
  if (data.edges !== undefined && !Array.isArray(data.edges)) problems.push("The edge list is not a list.");

  for (const raw of rawNodes) {
    if (!isObject(raw)) { problems.push("A node is not an object."); continue; }
    const id = text(raw.id);
    const [x, y, width, height] = [number(raw.x), number(raw.y), number(raw.width), number(raw.height)];
    if (!id || x === undefined || y === undefined || width === undefined || height === undefined
      || width <= 0 || height <= 0) {
      problems.push(`A node${id ? ` (${id})` : ""} has no id, position, or size.`);
      continue;
    }
    if (ids.has(id)) { problems.push(`Two nodes share the id ${id}; the second is skipped.`); continue; }
    const box: Box = { id, x, y, width, height };
    const color = text(raw.color);
    if (color) box.color = color;
    let node: CanvasNode | null = null;
    switch (raw.type) {
      case "text":
        if (text(raw.text) === undefined) problems.push(`The text card ${id} has no text; it is shown empty.`);
        node = { ...box, type: "text", text: text(raw.text) ?? "", ...(raw.textSize === "large" ? { textSize: "large" } : {}) };
        break;
      case "file": {
        const file = text(raw.file);
        if (file) node = { ...box, type: "file", file, ...(text(raw.subpath) ? { subpath: text(raw.subpath) } : {}) };
        break;
      }
      case "link": {
        const url = text(raw.url);
        if (url) node = { ...box, type: "link", url };
        break;
      }
      case "group": {
        const style = raw.backgroundStyle;
        node = {
          ...box, type: "group",
          ...(text(raw.label) ? { label: text(raw.label) } : {}),
          ...(text(raw.background) ? { background: text(raw.background) } : {}),
          ...(style === "cover" || style === "ratio" || style === "repeat" ? { backgroundStyle: style } : {}),
        };
        break;
      }
    }
    if (!node) { problems.push(`The node ${id} is of a kind this view does not draw.`); continue; }
    // A field of another program, or a known one with a value the card does not carry.
    if (Object.entries(raw).some(([field, value]) => (node as Record<string, unknown>)[field] !== value)) node.more = true;
    ids.add(id);
    nodes.push(node);
  }

  const edges: CanvasEdge[] = [];
  const edgeIds = new Set<string>();
  for (const raw of rawEdges) {
    if (!isObject(raw)) { problems.push("An edge is not an object."); continue; }
    const [id, fromNode, toNode] = [text(raw.id), text(raw.fromNode), text(raw.toNode)];
    if (!id || !fromNode || !toNode || !ids.has(fromNode) || !ids.has(toNode)) {
      problems.push(`An edge${id ? ` (${id})` : ""} does not join two nodes of this canvas.`);
      continue;
    }
    if (edgeIds.has(id)) { problems.push(`Two connections share the id ${id}; the second is skipped.`); continue; }
    edgeIds.add(id);
    for (const [field, value] of [["fromEnd", raw.fromEnd], ["toEnd", raw.toEnd]] as const) {
      if (value !== undefined && value !== "none" && value !== "arrow") {
        problems.push(`The connection ${id} has an end “${String(value)}” this view does not know; it is drawn with the default end.`);
      }
    }
    const edge: CanvasEdge = {
      id, fromNode, toNode,
      fromArrow: raw.fromEnd === "arrow",
      toArrow: raw.toEnd !== "none",
    };
    const [fromSide, toSide, color, label] = [side(raw.fromSide), side(raw.toSide), text(raw.color), text(raw.label)];
    if (fromSide) edge.fromSide = fromSide;
    if (toSide) edge.toSide = toSide;
    if (color) edge.color = color;
    if (label) edge.label = label;
    const carried: Record<string, unknown> = { ...edge, fromEnd: edge.fromArrow ? "arrow" : "none", toEnd: edge.toArrow ? "arrow" : "none" };
    if (Object.entries(raw).some(([field, value]) => carried[field] !== value)) edge.more = true;
    edges.push(edge);
  }
  // In the file's order, which is its z-order (the last on top). The view
  // draws groups under cards on purpose, so cards inside a group stay usable.
  return { nodes, edges, problems };
}

/** `now` with every node and edge that is as it was in `before` taken from there, so what did not change is still the same object. */
export function keepSame(before: Canvas | null, now: Canvas): Canvas {
  if (!before) return now;
  const kept = <T extends { id: string }>(old: T[], items: T[]) => {
    const known = new Map(old.map((item) => [item.id, item]));
    return items.map((item) => {
      const was = known.get(item.id) as Record<string, unknown> | undefined;
      const fields = Object.entries(item);
      return was && Object.keys(was).length === fields.length && fields.every(([field, value]) => was[field] === value) ? was as unknown as T : item;
    });
  };
  return { nodes: kept(before.nodes, now.nodes), edges: kept(before.edges, now.edges), problems: now.problems };
}

/** The preset colors "1" to "6", in the theme's own shades where it has them. */
const PRESETS = ["red, #E5484D", "orange, #E8833A", "yellow, #D6A11F", "green, #3E9B4F", "cyan, #2A9DB0", "purple, #8E5BD9"]
  .map((color) => `var(--hue-${color})`);

/** A canvas color as CSS: a preset number or #RGB / #RRGGBB, else none. */
export function canvasColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  if (/^[1-6]$/.test(color)) return PRESETS[Number(color) - 1];
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color;
  return undefined;
}

/** The box around every node, or null for an empty canvas. */
export function bounds(nodes: Rect[]): { x: number; y: number; width: number; height: number } | null {
  if (nodes.length === 0) return null;
  const left = Math.min(...nodes.map((node) => node.x));
  const top = Math.min(...nodes.map((node) => node.y));
  const right = Math.max(...nodes.map((node) => node.x + node.width));
  const bottom = Math.max(...nodes.map((node) => node.y + node.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The scale and offset that fit `box` into a view of `width` by `height`. */
export function fit(box: { x: number; y: number; width: number; height: number } | null,
  width: number, height: number, padding = 40): { scale: number; x: number; y: number } {
  if (!box || width <= 0 || height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(1, Math.max(0.05,
    Math.min((width - 2 * padding) / box.width, (height - 2 * padding) / box.height)));
  return {
    scale,
    x: (width - box.width * scale) / 2 - box.x * scale,
    y: (height - box.height * scale) / 2 - box.y * scale,
  };
}

const center = (node: Rect) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });

/** The side of `from` that faces `to`, for edges that name no side. */
export function facing(from: Rect, to: Rect): Side {
  const [a, b] = [center(from), center(to)];
  const dx = (b.x - a.x) / Math.max(from.width, 1);
  const dy = (b.y - a.y) / Math.max(from.height, 1);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

/** The middle of one side of a node. */
export function anchor(node: Rect, at: Side): { x: number; y: number } {
  switch (at) {
    case "top": return { x: node.x + node.width / 2, y: node.y };
    case "bottom": return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left": return { x: node.x, y: node.y + node.height / 2 };
    case "right": return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

const OUT: Record<Side, { x: number; y: number }> = {
  top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
};

/**
 * The way of an edge, all in right angles: its two ends, a short way straight
 * out of each card, and the two bends between, as x and y in turn. Always as
 * many points, so one way can glide into another.
 */
export type Curve = [number, number, number, number, number, number, number, number, number, number, number, number];

/** How far an edge goes straight out of a card before it may turn, in canvas units. */
const STUB = 28;
/** How round the corner of an edge is, in canvas units. */
const ROUND = 8;

type End = Point & { side?: Side; box?: Rect };

/**
 * The way between two ends. Of the few ways with two bends it takes the one
 * that turns back on neither end, crosses neither card, and is then the
 * plainest and shortest.
 */
function route(from: End, to: End): Curve {
  const [out, into] = [from.side ? OUT[from.side] : undefined, to.side ? OUT[to.side] : undefined];
  // Cards that face each other closely share the room between them.
  const ahead = out && into && out.x === -into.x && out.y === -into.y ? (to.x - from.x) * out.x + (to.y - from.y) * out.y : 0;
  const stub = ahead > 0 ? Math.min(STUB, ahead / 2) : STUB;
  const p = out ? { x: from.x + out.x * stub, y: from.y + out.y * stub } : { x: from.x, y: from.y };
  const q = into ? { x: to.x + into.x * stub, y: to.y + into.y * stub } : { x: to.x, y: to.y };
  const boxes = [from.box, to.box].filter((box): box is Rect => !!box);
  /** Where a line across may stand: midway, in the gap between the cards, at either end, or around both. */
  const places = (axis: "x" | "y", size: "width" | "height") => {
    const found = [(p[axis] + q[axis]) / 2, p[axis], q[axis]];
    if (boxes.length) {
      found.push(Math.min(...boxes.map((box) => box[axis])) - STUB, Math.max(...boxes.map((box) => box[axis] + box[size])) + STUB);
    }
    if (boxes.length === 2) {
      const [first, second] = boxes[0][axis] <= boxes[1][axis] ? boxes : [boxes[1], boxes[0]];
      const end = first[axis] + first[size];
      if (second[axis] > end) found.push((end + second[axis]) / 2);
    }
    return found;
  };
  const ways: [Point, Point][] = [
    ...places("x", "width").map((x): [Point, Point] => [{ x, y: p.y }, { x, y: q.y }]),
    ...places("y", "height").map((y): [Point, Point] => [{ x: p.x, y }, { x: q.x, y }]),
  ];
  let best = ways[0], least = Infinity;
  for (const way of ways) {
    const points = [from, p, ...way, q, to];
    let cost = 0, before: Point | undefined;
    for (let at = 1; at < points.length; at += 1) {
      const [a, b] = [points[at - 1], points[at]];
      const step = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
      if (!step.x && !step.y) continue;
      cost += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (before) {
        if (step.x === -before.x && step.y === -before.y) cost += 1e6;
        else if (step.x !== before.x || step.y !== before.y) cost += 20;
      }
      before = step;
      for (const box of boxes) {
        if (Math.max(a.x, b.x) > box.x + 1 && Math.min(a.x, b.x) < box.x + box.width - 1
          && Math.max(a.y, b.y) > box.y + 1 && Math.min(a.y, b.y) < box.y + box.height - 1) cost += 1e4;
      }
    }
    if (cost < least - 0.5) [best, least] = [way, cost];
  }
  return [from.x, from.y, p.x, p.y, best[0].x, best[0].y, best[1].x, best[1].y, q.x, q.y, to.x, to.y];
}

/** The way of an edge, leaving each node straight out of its side. */
export function edgeCurve(from: Rect, to: Rect, fromSide?: Side, toSide?: Side): Curve {
  const start = fromSide ?? facing(from, to);
  const end = toSide ?? facing(to, from);
  return route({ ...anchor(from, start), side: start, box: from }, { ...anchor(to, end), side: end, box: to });
}

/** The corners of a way: its points without those that stand on a straight line or on one another. */
function corners(curve: Curve): Point[] {
  const found: Point[] = [];
  for (let at = 0; at < curve.length; at += 2) {
    const next = { x: curve[at], y: curve[at + 1] };
    const last = found[found.length - 1];
    if (last && Math.hypot(next.x - last.x, next.y - last.y) < 0.01) continue;
    const before = found[found.length - 2];
    if (before && Math.abs((last.x - before.x) * (next.y - last.y) - (last.y - before.y) * (next.x - last.x)) < 0.01) found.pop();
    found.push(next);
  }
  return found;
}

/** A point `out` along a line of corners. */
function pointAlong(points: Point[], out: number): Point {
  let left = out;
  for (let at = 1; at < points.length; at += 1) {
    const [a, b] = [points[at - 1], points[at]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length >= left && length) return { x: a.x + (b.x - a.x) * left / length, y: a.y + (b.y - a.y) * left / length };
    left -= length;
  }
  return points[points.length - 1];
}
const lengthOf = (points: Point[]) =>
  points.reduce((sum, point, at) => (at ? sum + Math.hypot(point.x - points[at - 1].x, point.y - points[at - 1].y) : 0), 0);

/** A way as an SVG path with slightly rounded corners, and its middle for the label. */
export function drawCurve(curve: Curve): { path: string; middle: Point } {
  const points = corners(curve);
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let at = 1; at < points.length; at += 1) {
    const [a, corner, b] = [points[at - 1], points[at], points[at + 1]];
    if (!b) { path += ` L ${corner.x} ${corner.y}`; break; }
    const [before, after] = [Math.hypot(corner.x - a.x, corner.y - a.y), Math.hypot(b.x - corner.x, b.y - corner.y)];
    const round = Math.min(ROUND, before / 2, after / 2);
    path += ` L ${corner.x + (a.x - corner.x) * round / before} ${corner.y + (a.y - corner.y) * round / before}`
      + ` Q ${corner.x} ${corner.y} ${corner.x + (b.x - corner.x) * round / after} ${corner.y + (b.y - corner.y) * round / after}`;
  }
  return { path, middle: pointAlong(points, lengthOf(points) / 2) };
}

/** An arrowhead: how far its tip reaches past the end of its line, how far back it goes, and half its width. */
const ARROW = { tip: 1.75, back: 15.75, half: 8.75 };

/**
 * The arrowheads at the ends of a way, as one SVG path, or "" for none. They
 * are drawn as shapes and not as SVG markers, which WebKit draws so slowly
 * that a board of a few hundred connections stood still.
 */
export function arrowPath(curve: Curve, ends: { from: boolean; to: boolean }): string {
  const points = corners(curve);
  if (points.length < 2) return "";
  const head = (tip: Point, before: Point) => {
    const length = Math.hypot(tip.x - before.x, tip.y - before.y);
    const [x, y] = [(tip.x - before.x) / length, (tip.y - before.y) / length];
    const [bx, by] = [tip.x - x * ARROW.back, tip.y - y * ARROW.back];
    return `M ${tip.x + x * ARROW.tip} ${tip.y + y * ARROW.tip} L ${bx - y * ARROW.half} ${by + x * ARROW.half} L ${bx + y * ARROW.half} ${by - x * ARROW.half} Z`;
  };
  return [ends.from ? head(points[0], points[1]) : "", ends.to ? head(points[points.length - 1], points[points.length - 2]) : ""].filter(Boolean).join(" ");
}

/** An edge as an SVG path, and the middle of its way for the label. */
export function edgeGeometry(from: Rect, to: Rect, fromSide?: Side, toSide?: Side) {
  return drawCurve(edgeCurve(from, to, fromSide, toSide));
}

/** Half the width of an arrowhead and its line, and about how much room a letter of a label takes. */
const HEAD = 12;
const LETTER = { group: 12, edge: 8 };

/** The box around all that a picture of a canvas shows: its cards, the whole way of its connections, and its labels. */
export function pictureBounds({ nodes, edges }: Pick<Canvas, "nodes" | "edges">): Rect | null {
  const parts: Rect[] = [...nodes];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    // A group's name stands above it.
    if (node.type === "group" && node.label) parts.push({ x: node.x, y: node.y - 32, width: node.label.length * LETTER.group, height: 32 });
  }
  for (const edge of edges) {
    const [from, to] = [byId.get(edge.fromNode), byId.get(edge.toNode)];
    if (!from || !to) continue;
    const curve = edgeCurve(from, to, edge.fromSide, edge.toSide);
    for (let at = 0; at < curve.length; at += 2) parts.push({ x: curve[at] - HEAD, y: curve[at + 1] - HEAD, width: 2 * HEAD, height: 2 * HEAD });
    if (!edge.label) continue;
    const [{ middle }, width] = [drawCurve(curve), edge.label.length * LETTER.edge];
    parts.push({ x: middle.x - width / 2, y: middle.y - HEAD, width, height: 2 * HEAD });
  }
  return bounds(parts);
}

/** Whether a path names a canvas. */
export function isCanvas(path: string): boolean {
  return /\.canvas$/i.test(path);
}

/**
 * The ids a move of `ids` takes along, as the core moves them: each listed
 * node, and for each group every node entirely inside it (edges included),
 * through nested groups in turn.
 */
export function movedWith(nodes: CanvasNode[], ids: string[]): Set<string> {
  const moved = new Set<string>();
  const groups: CanvasNode[] = [];
  for (const id of ids) {
    const node = nodes.find((item) => item.id === id);
    if (node && !moved.has(id)) {
      moved.add(id);
      if (node.type === "group") groups.push(node);
    }
  }
  for (let group = groups.pop(); group; group = groups.pop()) {
    for (const node of nodes) {
      if (!moved.has(node.id) && node.x >= group.x && node.y >= group.y &&
        node.x + node.width <= group.x + group.width && node.y + node.height <= group.y + group.height) {
        moved.add(node.id);
        if (node.type === "group") groups.push(node);
      }
    }
  }
  return moved;
}

/** A new node or edge id: 16 random hex digits, as Obsidian writes them. */
export function newCanvasId(taken: Set<string>, random: () => number = Math.random): string {
  for (;;) {
    let id = "";
    for (let digit = 0; digit < 16; digit += 1) id += Math.floor(random() * 16).toString(16);
    if (!taken.has(id)) return id;
  }
}

// ---------------------------------------------------------------------------
// The editor's model. Pure: the view turns its results into change lists.

export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };

/** The grid cards snap to, in canvas units (Obsidian's grid). */
export const GRID = 20;
/** The smallest card a resize leaves, in canvas units. */
export const MIN_CARD = { width: 60, height: 40 } as const;

/**
 * The sides an edge is drawn with. A side the file stores is used as it is;
 * a missing side is the one facing the other node, for drawing only: the
 * view never writes a side the user did not choose.
 */
export function edgeSides(edge: { fromSide?: Side; toSide?: Side }, from: Rect, to: Rect): { fromSide: Side; toSide: Side } {
  return { fromSide: edge.fromSide ?? facing(from, to), toSide: edge.toSide ?? facing(to, from) };
}

/** The side of `box` nearest to `point` (where an edge dropped on a card attaches). */
export function nearestSide(box: Rect, point: Point): Side {
  const distances: [Side, number][] = [
    ["top", Math.abs(point.y - box.y)],
    ["bottom", Math.abs(point.y - (box.y + box.height))],
    ["left", Math.abs(point.x - box.x)],
    ["right", Math.abs(point.x - (box.x + box.width))],
  ];
  return distances.reduce((best, item) => (item[1] < best[1] ? item : best))[0];
}

/**
 * The change that adds an edge drawn from one side of a card to a side of
 * another: both sides are stored, so the edge keeps them when cards move.
 * Null for an edge from a card to itself.
 */
export function connectChange(id: string, fromNode: string, fromSide: Side, toNode: string, toSide: Side): CanvasChange | null {
  if (fromNode === toNode) return null;
  return { op: "connect", edge: { id, fromNode, fromSide, toNode, toSide } };
}

/** The way from one side of a card to a free point, for an edge being drawn. */
export function pendingEdgeCurve(from: Rect, fromSide: Side, to: Point, toSide?: Side, toBox?: Rect): Curve {
  return route({ ...anchor(from, fromSide), side: fromSide, box: from }, { x: to.x, y: to.y, side: toSide, box: toBox });
}

export type EdgeEnd = "from" | "to";
/** An edge as far as its ends go. */
export type EdgeEnds = { id: string; fromNode: string; toNode: string; fromSide?: Side; toSide?: Side };

/**
 * The change that moves one end of an edge to a side of a card. Null when
 * nothing would change, and for an edge from a card to itself.
 */
export function reconnectChange(edge: EdgeEnds, end: EdgeEnd, node: string, side: Side): CanvasChange | null {
  const [held, heldSide, other] = end === "from" ? [edge.fromNode, edge.fromSide, edge.toNode] : [edge.toNode, edge.toSide, edge.fromNode];
  if (node === other || (node === held && side === heldSide)) return null;
  return { op: "reconnect", id: edge.id, end, node, side };
}

/** The edge as it is drawn once `end` is on another card's side. */
export function reconnected<E extends EdgeEnds>(edge: E, end: EdgeEnd, node: string, side: Side): E {
  return end === "from" ? { ...edge, fromNode: node, fromSide: side } : { ...edge, toNode: node, toSide: side };
}

/** The curve of an edge whose `end` is held at a free point; the other end stays on its card. */
export function looseEdgeCurve(kept: Rect, keptSide: Side, end: EdgeEnd, point: Point): Curve {
  const curve = pendingEdgeCurve(kept, keptSide, point);
  if (end === "to") return curve;
  const [ax, ay, bx, by, cx, cy, dx, dy, ex, ey, fx, fy] = curve;
  return [fx, fy, ex, ey, dx, dy, cx, cy, bx, by, ax, ay];
}

/** A point on an edge, `out` canvas units along it from one end (never past its middle). */
export function curvePoint(curve: Curve, end: EdgeEnd, out: number): Point {
  const points = corners(curve);
  if (end === "to") points.reverse();
  return pointAlong(points, Math.min(out, lengthOf(points) / 2));
}

/** An alignment line shown while dragging: vertical (`x`) or horizontal (`y`) at `at`, from `from` to `to`. */
export type Guide = { axis: "x" | "y"; at: number; from: number; to: number };

/** One of the equal gaps shown while dragging: along `axis` from `from` to `to`, drawn at `at` across it. */
export type Gap = { axis: "x" | "y"; at: number; from: number; to: number };

export type SnapOptions = {
  /** Off while Alt is held. */
  enabled: boolean;
  /** How close an edge or centre must be to snap, in canvas units. */
  threshold: number;
  /** The grid to fall back to when nothing aligns; 0 for none. */
  grid?: number;
  /** The cards a moved box may stand at an equal distance from. */
  spaced?: Rect[];
};

type Lines = { values: number[]; box: Rect }[];

/** The left, centre and right (or top, middle, bottom) lines of each box. */
const linesOf = (boxes: Rect[], axis: "x" | "y"): Lines => boxes.map((box) => ({
  box,
  values: axis === "x"
    ? [box.x, box.x + box.width / 2, box.x + box.width]
    : [box.y, box.y + box.height / 2, box.y + box.height],
}));

/**
 * The best offset that brings one of `mine` onto a line of another box,
 * within the threshold, or null.
 */
function bestOffset(mine: number[], lines: Lines, threshold: number): number | null {
  let best: number | null = null;
  for (const { values } of lines) {
    for (const value of values) {
      for (const own of mine) {
        const offset = value - own;
        if (Math.abs(offset) <= threshold && (best === null || Math.abs(offset) < Math.abs(best))) best = offset;
      }
    }
  }
  return best;
}

/** The guides that `box` lines up with after snapping, merged per line. */
function guidesFor(box: Rect, others: Rect[], axis: "x" | "y", mine: number[]): Guide[] {
  const guides: Guide[] = [];
  for (const own of mine) {
    const matched = others.filter((other) => linesOf([other], axis)[0].values.some((value) => Math.abs(value - own) < 0.5));
    if (!matched.length) continue;
    const span = [box, ...matched].flatMap((item) => axis === "x"
      ? [item.y, item.y + item.height] : [item.x, item.x + item.width]);
    guides.push({ axis, at: own, from: Math.min(...span), to: Math.max(...span) });
  }
  return guides;
}

const toGrid = (value: number, grid: number) => Math.round(value / grid) * grid;

/** A box along one axis (`from` to `to`), and across it (`low` to `high`). */
type Span = { from: number; to: number; low: number; high: number };
const spanOf = (box: Rect, axis: "x" | "y"): Span => (axis === "x"
  ? { from: box.x, to: box.x + box.width, low: box.y, high: box.y + box.height }
  : { from: box.y, to: box.y + box.height, low: box.x, high: box.x + box.width });

/** The nearest of `spans` before and after `own` that stand beside it, each with the next one beyond. */
function neighbours(own: Span, spans: Span[], reach: number) {
  const beside = (one: Span) => spans.filter((item) => item !== one && item.low < one.high && item.high > one.low);
  const before = (one: Span, by = 0) => beside(one).filter((item) => item.to <= one.from + by)
    .reduce<Span | undefined>((best, item) => (!best || item.to > best.to ? item : best), undefined);
  const after = (one: Span, by = 0) => beside(one).filter((item) => item.from >= one.to - by)
    .reduce<Span | undefined>((best, item) => (!best || item.from < best.from ? item : best), undefined);
  const [left, right] = [before(own, reach), after(own, reach)];
  return { left, right, beyondLeft: left && before(left), beyondRight: right && after(right) };
}

/**
 * The smallest offset within the threshold that gives a box the same gap on
 * both sides, or to one neighbour the gap that neighbour has to the next.
 */
function gapOffset(box: Rect, others: Rect[], axis: "x" | "y", threshold: number): number | null {
  const own = spanOf(box, axis);
  const { left, right, beyondLeft, beyondRight } = neighbours(own, others.map((other) => spanOf(other, axis)), threshold);
  const size = own.to - own.from;
  const starts: number[] = [];
  if (left && right && right.from - left.to > size) starts.push((left.to + right.from - size) / 2);
  if (left && beyondLeft && left.from > beyondLeft.to) starts.push(left.to + left.from - beyondLeft.to);
  if (right && beyondRight && beyondRight.from > right.to) starts.push(right.from - (beyondRight.from - right.to) - size);
  return starts.map((start) => start - own.from).filter((offset) => Math.abs(offset) <= threshold)
    .reduce<number | null>((best, offset) => (best === null || Math.abs(offset) < Math.abs(best) ? offset : best), null);
}

/** The equal gaps around a box where it now stands. */
function gapsAround(box: Rect, others: Rect[], axis: "x" | "y"): Gap[] {
  const own = spanOf(box, axis);
  const { left, right, beyondLeft, beyondRight } = neighbours(own, others.map((other) => spanOf(other, axis)), 0);
  const gap = (one: Span | undefined, next: Span | undefined): (Gap & { size: number }) | null => (one && next && next.from > one.to
    ? { axis, from: one.to, to: next.from, at: (Math.max(one.low, next.low) + Math.min(one.high, next.high)) / 2, size: next.from - one.to } : null);
  const row = [gap(beyondLeft, left), gap(left, own), gap(own, right), gap(right, beyondRight)];
  const shown = new Set<Gap & { size: number }>();
  for (let index = 1; index < row.length; index += 1) {
    const [one, next] = [row[index - 1], row[index]];
    // Half a unit each way is what rounding to whole units leaves.
    if (one && next && Math.abs(one.size - next.size) <= 1) { shown.add(one); shown.add(next); }
  }
  return [...shown].map(({ size: _, ...rest }) => rest);
}

/** The nearer of two offsets, the first when they are alike. */
const nearer = (one: number | null, other: number | null) =>
  one === null || (other !== null && Math.abs(other) < Math.abs(one) - 0.01) ? other : one;

/**
 * Where a box being moved lands: its edges or centre snap to another box's
 * edges or centre within the threshold (with guides to show it), or it takes
 * the same gap to the cards beside it as they have (`gaps`), whichever is
 * nearer; else its top-left corner snaps to the grid. With snapping off, it
 * stays where the pointer put it.
 */
export function snapMove(box: Rect, others: Rect[], options: SnapOptions): { box: Rect; guides: Guide[]; gaps: Gap[] } {
  if (!options.enabled) return { box, guides: [], gaps: [] };
  const own = (axis: "x" | "y", at: Rect) => linesOf([at], axis)[0].values;
  const spaced = options.spaced ?? [];
  const grid = options.grid ?? 0;
  let placed = box;
  const lined = { x: false, y: false };
  for (const axis of ["x", "y"] as const) {
    const line = bestOffset(own(axis, box), linesOf(others, axis), options.threshold);
    // Beside which cards it stands is known once it has its place across.
    const offset = nearer(line, gapOffset(placed, spaced, axis, options.threshold));
    lined[axis] = line !== null && offset === line;
    placed = { ...placed, [axis]: offset !== null ? box[axis] + offset : grid ? toGrid(box[axis], grid) : box[axis] };
  }
  return {
    box: placed,
    guides: (["x", "y"] as const).flatMap((axis) => (lined[axis] ? guidesFor(placed, others, axis, own(axis, placed)) : [])),
    gaps: (["x", "y"] as const).flatMap((axis) => gapsAround(placed, spaced, axis)),
  };
}

/** A corner a card is resized from. */
export type Corner = "nw" | "ne" | "sw" | "se";

/**
 * A box resized from `corner` by (`dx`, `dy`): the opposite corner stays,
 * and the box never gets smaller than `min`.
 */
export function resizeBox(start: Rect, corner: Corner, dx: number, dy: number, min: { width: number; height: number } = MIN_CARD): Rect {
  let [left, top, right, bottom] = [start.x, start.y, start.x + start.width, start.y + start.height];
  if (corner === "nw" || corner === "sw") left = Math.min(left + dx, right - min.width);
  else right = Math.max(right + dx, left + min.width);
  if (corner === "nw" || corner === "ne") top = Math.min(top + dy, bottom - min.height);
  else bottom = Math.max(bottom + dy, top + min.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * A resize with snapping: the moving edges snap to other boxes' edges and
 * centres within the threshold (with guides), else to the grid; the
 * minimum size still holds.
 */
export function snapResize(start: Rect, corner: Corner, dx: number, dy: number, others: Rect[], options: SnapOptions,
  min: { width: number; height: number } = MIN_CARD): { box: Rect; guides: Guide[] } {
  const raw = resizeBox(start, corner, dx, dy, min);
  if (!options.enabled) return { box: raw, guides: [] };
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  const edgeX = west ? raw.x : raw.x + raw.width;
  const edgeY = north ? raw.y : raw.y + raw.height;
  const grid = options.grid ?? 0;
  const ox = bestOffset([edgeX], linesOf(others, "x"), options.threshold);
  const oy = bestOffset([edgeY], linesOf(others, "y"), options.threshold);
  const shiftX = ox !== null ? ox : grid ? toGrid(edgeX, grid) - edgeX : 0;
  const shiftY = oy !== null ? oy : grid ? toGrid(edgeY, grid) - edgeY : 0;
  const box = resizeBox(start, corner, dx + shiftX, dy + shiftY, min);
  const finalX = west ? box.x : box.x + box.width;
  const finalY = north ? box.y : box.y + box.height;
  return {
    box,
    guides: [
      ...(ox !== null ? guidesFor(box, others, "x", [finalX]) : []),
      ...(oy !== null ? guidesFor(box, others, "y", [finalY]) : []),
    ],
  };
}

/** What is selected: node ids and edge ids, in the order they were picked. */
export type Selection = { nodes: string[]; edges: string[] };
export const NOTHING: Selection = { nodes: [], edges: [] };

/** Whether `item` is in the selection. */
export function isSelected(selection: Selection, item: { kind: "node" | "edge"; id: string }): boolean {
  return (item.kind === "node" ? selection.nodes : selection.edges).includes(item.id);
}

/**
 * A click on a card or edge: alone, it becomes the selection (a click on
 * something already selected keeps a multi-selection, so it can be dragged);
 * with Shift (or Ctrl/Cmd), it is added or taken out.
 */
export function clickSelect(selection: Selection, item: { kind: "node" | "edge"; id: string }, additive: boolean): Selection {
  const key = item.kind === "node" ? "nodes" : "edges";
  if (additive) {
    const list = selection[key];
    return { ...selection, [key]: list.includes(item.id) ? list.filter((id) => id !== item.id) : [...list, item.id] };
  }
  if (isSelected(selection, item)) return selection;
  return { nodes: [], edges: [], [key]: [item.id] };
}

/** The rectangle between two points. */
export function rectBetween(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/**
 * The cards a selection rectangle picks: every card it touches, and a group
 * only when the rectangle holds the whole group (so a drag inside a group
 * picks its cards, not the group). Added to `base` when given (Shift).
 */
export function rectSelect(nodes: CanvasNode[], rect: Rect, base: Selection = NOTHING): Selection {
  const picked = nodes
    .filter((node) => (node.type === "group" ? contains(rect, node) : overlaps(rect, node)))
    .map((node) => node.id);
  return { nodes: [...new Set([...base.nodes, ...picked])], edges: base.edges };
}

/**
 * The change list that deletes a selection: each node (the core removes its
 * edges with it), then each selected edge that is not already gone with one
 * of those nodes.
 */
export function deleteChanges(selection: Selection, edges: CanvasEdge[]): CanvasChange[] {
  const nodes = new Set(selection.nodes);
  const changes: CanvasChange[] = selection.nodes.map((id) => ({ op: "remove", id }));
  for (const id of selection.edges) {
    const edge = edges.find((item) => item.id === id);
    if (edge && !nodes.has(edge.fromNode) && !nodes.has(edge.toNode)) changes.push({ op: "disconnect", id });
  }
  return changes;
}

/**
 * The groups as they are drawn: a larger one under a smaller, whatever their
 * order in the file, so a group never hides one that stands in it.
 */
export function groupsInOrder<N extends CanvasNode>(nodes: N[]): N[] {
  return nodes.filter((node) => node.type === "group").sort((a, b) => b.width * b.height - a.width * a.height);
}

/**
 * The top-most card at a point: a card over a group, later in the file over
 * earlier, and the smallest group. A card within `reach` of the point comes
 * before the group around it: its connection dots stand half outside it.
 */
export function nodeAt(nodes: CanvasNode[], point: Point, except?: string, reach = 0): CanvasNode | undefined {
  const inside = (node: CanvasNode, by = 0) => node.id !== except && point.x >= node.x - by && point.x <= node.x + node.width + by &&
    point.y >= node.y - by && point.y <= node.y + node.height + by;
  const cards = nodes.filter((node) => node.type !== "group");
  return cards.filter((node) => inside(node)).pop() ?? (reach ? cards.filter((node) => inside(node, reach)).pop() : undefined)
    ?? groupsInOrder(nodes).filter((node) => inside(node)).pop();
}

/** One step of the zoom buttons and keys. */
export const ZOOM_STEP = 1.1;

/**
 * How much one wheel event zooms. A notch of a mouse wheel (about 100 px, or
 * 3 lines) is one step; a trackpad pinch (`pinch`) sends many small events
 * that follow the fingers.
 */
export function wheelZoom(event: { deltaY: number; deltaMode: number }, pinch: boolean): number {
  const pixels = event.deltaY * (event.deltaMode === 1 ? 100 / 3 : event.deltaMode === 2 ? 300 : 1);
  if (pinch && event.deltaMode === 0 && Math.abs(pixels) < 50) return Math.exp(-Math.max(-20, Math.min(20, pixels)) * 0.01);
  return ZOOM_STEP ** (-Math.max(-300, Math.min(300, pixels)) / 100);
}

/** The grid's on-screen spacing at `scale`: doubled until dots are at least 12 px apart. */
export function gridSpacing(scale: number, grid = GRID): number {
  let spacing = grid * scale;
  while (spacing > 0 && spacing < 12) spacing *= 2;
  return spacing;
}

/** The words on an arrow in lines of about `room` letters, so that a long label stays by its arrow and off the cards. A longer word is a line. */
export function labelLines(label: string, room = 26): string[] {
  const lines: string[] = [];
  for (const part of label.split("\n")) {
    let line = "";
    for (const word of part.split(/\s+/).filter(Boolean)) {
      if (line && [...line].length + 1 + [...word].length > room) { lines.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
  }
  return lines;
}
/** How far apart the lines of a label are, in the size of its text. */
export const LABEL_LINE = 1.3;

/** The size of one tile of the board's texture, in whole pixels; canvas.css draws it. */
export const TEXTURE_TILE = 40;

/**
 * Where the layer with the dots stands. Browsers round the tiles of a
 * background to whole pixels, so dots sized by the zoom drift away from the
 * cards; the layer keeps its tiles and is itself scaled and moved, as the
 * cards are. A dot stands on every line of the grid that is shown, counted from
 * the board's zero, so when every other dot goes the rest stay where they are.
 */
export function texturePlace(view: { x: number; y: number; scale: number }): { x: number; y: number; scale: number; room: number } {
  const spacing = gridSpacing(view.scale);
  // The first dot at or before the edge, and the half tile before it.
  const along = (from: number) => ((from % spacing) + spacing) % spacing - 1.5 * spacing;
  const scale = spacing / TEXTURE_TILE;
  // How many boards wide the layer is to cover the board once scaled: in doublings, so it seldom changes while the view zooms.
  return { x: along(view.x), y: along(view.y), scale, room: 2 ** Math.ceil(Math.log2(1.5 / scale)) };
}
