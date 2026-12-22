// JSON Canvas 1.0 (https://jsoncanvas.org): reading a `.canvas` file into
// nodes and edges to draw, the geometry to draw them, and the editor's pure
// model: edge sides, snapping, selection, and resize bounds. Every write is
// a change list for the core planner. Self-contained so `node --test` runs it.

import type { CanvasChange } from "./host";

export type Side = "top" | "right" | "bottom" | "left";

type Box = { id: string; x: number; y: number; width: number; height: number; color?: string };

export type CanvasNode =
  | (Box & { type: "text"; text: string })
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
        node = { ...box, type: "text", text: text(raw.text) ?? "" };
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
    edges.push(edge);
  }
  // In the file's order, which is its z-order (the last on top). The view
  // draws groups under cards on purpose, so cards inside a group stay usable.
  return { nodes, edges, problems };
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

/** A curve: its start, its two handles and its end, as x and y in turn. */
export type Curve = [number, number, number, number, number, number, number, number];

/** The curve of an edge, leaving each node straight out of its side. */
export function edgeCurve(from: Rect, to: Rect, fromSide?: Side, toSide?: Side): Curve {
  const start = fromSide ?? facing(from, to);
  const end = toSide ?? facing(to, from);
  const a = anchor(from, start);
  const b = anchor(to, end);
  const reach = Math.max(40, Math.min(240, Math.hypot(b.x - a.x, b.y - a.y) / 2));
  return [a.x, a.y, a.x + OUT[start].x * reach, a.y + OUT[start].y * reach,
    b.x + OUT[end].x * reach, b.y + OUT[end].y * reach, b.x, b.y];
}

/** A curve as an SVG path, and its middle for the label. */
export function drawCurve([ax, ay, bx, by, cx, cy, dx, dy]: Curve): { path: string; middle: { x: number; y: number } } {
  return {
    path: `M ${ax} ${ay} C ${bx} ${by}, ${cx} ${cy}, ${dx} ${dy}`,
    middle: { x: 0.125 * ax + 0.375 * bx + 0.375 * cx + 0.125 * dx, y: 0.125 * ay + 0.375 * by + 0.375 * cy + 0.125 * dy },
  };
}

/** An edge as an SVG path, and the middle of the curve for the label. */
export function edgeGeometry(from: Rect, to: Rect, fromSide?: Side, toSide?: Side) {
  return drawCurve(edgeCurve(from, to, fromSide, toSide));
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

/** The curve from one side of a card to a free point, for an edge being drawn. */
export function pendingEdgeCurve(from: Rect, fromSide: Side, to: Point, toSide?: Side): Curve {
  const a = anchor(from, fromSide);
  const reach = Math.max(30, Math.min(200, Math.hypot(to.x - a.x, to.y - a.y) / 2));
  const end = toSide ? { x: to.x + OUT[toSide].x * reach, y: to.y + OUT[toSide].y * reach } : to;
  return [a.x, a.y, a.x + OUT[fromSide].x * reach, a.y + OUT[fromSide].y * reach, end.x, end.y, to.x, to.y];
}

/** A path from one side of a card to a free point, for an edge being drawn. */
export function pendingEdgePath(from: Rect, fromSide: Side, to: Point, toSide?: Side): string {
  return drawCurve(pendingEdgeCurve(from, fromSide, to, toSide)).path;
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
  const [ax, ay, bx, by, cx, cy, dx, dy] = curve;
  return [dx, dy, cx, cy, bx, by, ax, ay];
}

/** A point on a curve, `out` canvas units along it from one end (never past its middle). */
export function curvePoint(curve: Curve, end: EdgeEnd, out: number): Point {
  const at = (part: number): Point => {
    const t = end === "from" ? part : 1 - part;
    const s = 1 - t;
    const mix = (a: number, b: number, c: number, d: number) => s ** 3 * a + 3 * s * s * t * b + 3 * s * t * t * c + t ** 3 * d;
    return { x: mix(curve[0], curve[2], curve[4], curve[6]), y: mix(curve[1], curve[3], curve[5], curve[7]) };
  };
  let [last, gone] = [at(0), 0];
  for (let step = 1; step <= 32; step += 1) {
    const next = at(step / 64);
    const length = Math.hypot(next.x - last.x, next.y - last.y);
    if (gone + length >= out) {
      const part = length ? (out - gone) / length : 0;
      return { x: last.x + (next.x - last.x) * part, y: last.y + (next.y - last.y) * part };
    }
    gone += length;
    last = next;
  }
  return last;
}

/** An alignment line shown while dragging: vertical (`x`) or horizontal (`y`) at `at`, from `from` to `to`. */
export type Guide = { axis: "x" | "y"; at: number; from: number; to: number };

export type SnapOptions = {
  /** Off while Alt is held. */
  enabled: boolean;
  /** How close an edge or centre must be to snap, in canvas units. */
  threshold: number;
  /** The grid to fall back to when nothing aligns; 0 for none. */
  grid?: number;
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

/**
 * Where a box being moved lands: its edges or centre snap to another box's
 * edges or centre within the threshold (with guides to show it), else its
 * top-left corner snaps to the grid. With snapping off, it stays where the
 * pointer put it.
 */
export function snapMove(box: Rect, others: Rect[], options: SnapOptions): { box: Rect; guides: Guide[] } {
  if (!options.enabled) return { box, guides: [] };
  const own = (axis: "x" | "y", at: Rect) => linesOf([at], axis)[0].values;
  const dx = bestOffset(own("x", box), linesOf(others, "x"), options.threshold);
  const dy = bestOffset(own("y", box), linesOf(others, "y"), options.threshold);
  const grid = options.grid ?? 0;
  const x = dx !== null ? box.x + dx : grid ? toGrid(box.x, grid) : box.x;
  const y = dy !== null ? box.y + dy : grid ? toGrid(box.y, grid) : box.y;
  const placed = { ...box, x, y };
  return {
    box: placed,
    guides: [
      ...(dx !== null ? guidesFor(placed, others, "x", own("x", placed)) : []),
      ...(dy !== null ? guidesFor(placed, others, "y", own("y", placed)) : []),
    ],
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

/** The top-most card at a point: a card over a group, later in the file over earlier. */
export function nodeAt(nodes: CanvasNode[], point: Point, except?: string): CanvasNode | undefined {
  const inside = (node: CanvasNode) => node.id !== except && point.x >= node.x && point.x <= node.x + node.width &&
    point.y >= node.y && point.y <= node.y + node.height;
  const cards = nodes.filter((node) => node.type !== "group" && inside(node));
  if (cards.length) return cards[cards.length - 1];
  const groups = nodes.filter((node) => node.type === "group" && inside(node));
  return groups[groups.length - 1];
}

/** The grid's on-screen spacing at `scale`: doubled until dots are at least 12 px apart. */
export function gridSpacing(scale: number, grid = GRID): number {
  let spacing = grid * scale;
  while (spacing > 0 && spacing < 12) spacing *= 2;
  return spacing;
}
