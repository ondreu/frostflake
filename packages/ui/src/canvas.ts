// JSON Canvas 1.0 (https://jsoncanvas.org): reading a `.canvas` file into
// nodes and edges to draw, and the geometry to draw them. Read-only for now.
// Self-contained so `node --test` runs it.

export type Side = "top" | "right" | "bottom" | "left";

type Box = { id: string; x: number; y: number; width: number; height: number; color?: string };

export type CanvasNode =
  | (Box & { type: "text"; text: string })
  | (Box & { type: "file"; file: string; subpath?: string })
  | (Box & { type: "link"; url: string })
  | (Box & { type: "group"; label?: string });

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
      case "group":
        if (text(raw.background)) problems.push(`The background image of the group ${text(raw.label) ?? id} is not shown.`);
        node = { ...box, type: "group", ...(text(raw.label) ? { label: text(raw.label) } : {}) };
        break;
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

/** The preset colors "1" to "6" (red, orange, yellow, green, cyan, purple). */
const PRESETS = ["#E5484D", "#E8833A", "#D6A11F", "#3E9B4F", "#2A9DB0", "#8E5BD9"];

/** A canvas color as CSS: a preset number or #RGB / #RRGGBB, else none. */
export function canvasColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  if (/^[1-6]$/.test(color)) return PRESETS[Number(color) - 1];
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color;
  return undefined;
}

/** The box around every node, or null for an empty canvas. */
export function bounds(nodes: CanvasNode[]): { x: number; y: number; width: number; height: number } | null {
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

const center = (node: Box) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });

/** The side of `from` that faces `to`, for edges that name no side. */
export function facing(from: Box, to: Box): Side {
  const [a, b] = [center(from), center(to)];
  const dx = (b.x - a.x) / Math.max(from.width, 1);
  const dy = (b.y - a.y) / Math.max(from.height, 1);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

/** The middle of one side of a node. */
export function anchor(node: Box, at: Side): { x: number; y: number } {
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
 * An edge as an SVG path: a curve leaving each node straight out of its
 * side, and the middle of the curve for the label.
 */
export function edgeGeometry(from: Box, to: Box, fromSide?: Side, toSide?: Side):
  { path: string; middle: { x: number; y: number } } {
  const start = fromSide ?? facing(from, to);
  const end = toSide ?? facing(to, from);
  const a = anchor(from, start);
  const b = anchor(to, end);
  const reach = Math.max(40, Math.min(240, Math.hypot(b.x - a.x, b.y - a.y) / 2));
  const c1 = { x: a.x + OUT[start].x * reach, y: a.y + OUT[start].y * reach };
  const c2 = { x: b.x + OUT[end].x * reach, y: b.y + OUT[end].y * reach };
  const middle = {
    x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x,
    y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y,
  };
  return { path: `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`, middle };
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
