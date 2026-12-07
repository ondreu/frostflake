// Mermaid flowcharts (`graph` and `flowchart`), parsed and laid out here so
// the diagram is plain SVG under a strict content security policy, the same
// on every platform. Other diagram kinds and the parts not drawn are named in
// words. Self-contained so `node --test` runs it.

export type Shape = "rect" | "round" | "stadium" | "subroutine" | "cylinder" | "circle" | "flag"
  | "diamond" | "hexagon" | "parallelogram";
export type Direction = "TB" | "BT" | "LR" | "RL";
export type FlowNode = { id: string; label: string; shape: Shape };
export type FlowEdge = {
  from: string; to: string; label?: string;
  line: "solid" | "dotted" | "thick";
  /** Arrow heads at the start and the end. */
  start: boolean; end: boolean;
};
export type Flowchart = {
  direction: Direction;
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Subgraphs: a title and the nodes declared inside. */
  groups: { id: string; label: string; nodes: string[] }[];
  /** What was read but not drawn, in words. */
  skipped: string[];
};

/** The kind of a Mermaid diagram from its first line, for the message when it is not drawn. */
export function diagramKind(code: string): string {
  const first = code.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("%%")) ?? "";
  return /^[A-Za-z-]+/.exec(first)?.[0] ?? "";
}

const SHAPES: [string, string, Shape][] = [
  ["([", "])", "stadium"], ["[[", "]]", "subroutine"], ["[(", ")]", "cylinder"], ["((", "))", "circle"],
  ["{{", "}}", "hexagon"], ["[/", "/]", "parallelogram"], ["[\\", "\\]", "parallelogram"],
  ["[/", "\\]", "parallelogram"], ["[\\", "/]", "parallelogram"],
  ["[", "]", "rect"], ["(", ")", "round"], ["{", "}", "diamond"], [">", "]", "flag"],
];

/** Label text: quotes removed, `<br>` as line breaks, entities for quotes. */
function labelText(raw: string): string {
  let text = raw.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  return text.replace(/<br\s*\/?>/gi, "\n").replace(/#quot;/g, '"').replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

/** One node reference at the start of `text`: its id, shape and label, and the rest. */
function readNode(text: string): { node: FlowNode; explicit: boolean; rest: string } | null {
  // An id may hold `-` or `.` between letters (`my-node`), never at the
  // start of an edge (`A-->B`, `A-.->B`).
  const id = /^\s*([A-Za-z0-9_]\w*(?:[.-](?![-.>=])\w+)*)/.exec(text);
  if (!id) return null;
  const bare = id[1];
  const rest = text.slice(id[0].length);
  for (const [open, close, shape] of SHAPES) {
    if (!rest.startsWith(open)) continue;
    // Quoted labels may hold the closing characters.
    const body = rest.slice(open.length);
    let end: number;
    if (body.trimStart().startsWith('"')) {
      const quote = body.indexOf('"');
      const closing = body.indexOf('"', quote + 1);
      end = closing < 0 ? -1 : body.indexOf(close, closing + 1);
    } else {
      end = body.indexOf(close);
    }
    if (end < 0) continue;
    return {
      node: { id: bare, label: labelText(body.slice(0, end)), shape },
      explicit: true,
      rest: body.slice(end + close.length),
    };
  }
  return { node: { id: bare, label: bare, shape: "rect" }, explicit: false, rest };
}

/** An edge at the start of `text`: its look, arrow heads, label, and the rest. */
function readEdge(text: string): { edge: Omit<FlowEdge, "from" | "to">; rest: string } | null {
  const trimmed = text.trimStart();
  // Label inside the link: `-- text -->`, `-. text .->`, `== text ==>`.
  const inner = /^(<?)(--|-\.|==)\s+([^-=.>][^>]*?)\s+(-->|---|\.->|\.-|==>|===)/.exec(trimmed);
  const plain = /^(<?)(-{2,}>|-{3,}|-\.+->|-\.+-|={2,}>|={3,}|--[ox]|==[ox])/.exec(trimmed);
  let match: string, start: boolean, body: string, label: string | undefined;
  if (inner) {
    [match, body] = [inner[0], inner[2] + inner[4]];
    start = inner[1] === "<";
    label = inner[3];
  } else if (plain) {
    [match, body] = [plain[0], plain[2]];
    start = plain[1] === "<";
  } else {
    return null;
  }
  let rest = trimmed.slice(match.length);
  const piped = /^\s*\|([^|]*)\|/.exec(rest);
  if (piped) { label = piped[1]; rest = rest.slice(piped[0].length); }
  const line = body.includes(".") ? "dotted" : body.includes("=") ? "thick" : "solid";
  const end = body.endsWith(">") || /[ox]$/.test(body);
  const edge: Omit<FlowEdge, "from" | "to"> = { line, start, end };
  if (label !== undefined && labelText(label)) edge.label = labelText(label);
  return { edge, rest };
}

/** Parses a flowchart, or returns null when the code is another kind of diagram. */
export function parseFlowchart(code: string): Flowchart | null {
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  let index = lines.findIndex((line) => line.trim() && !line.trim().startsWith("%%"));
  const header = /^\s*(graph|flowchart)\b\s*(TB|TD|BT|LR|RL)?\s*;?\s*(.*)$/i.exec(lines[index] ?? "");
  if (!header) return null;
  const direction = ((header[2] ?? "TB").toUpperCase().replace("TD", "TB")) as Direction;
  const chart: Flowchart = { direction, nodes: [], edges: [], groups: [], skipped: [] };
  const byId = new Map<string, FlowNode>();
  const styled = new Set<string>();
  const stack: Flowchart["groups"] = [];
  const declare = (node: FlowNode, explicit: boolean) => {
    const known = byId.get(node.id);
    if (!known) { byId.set(node.id, node); chart.nodes.push(node); }
    else if (explicit) { known.label = node.label; known.shape = node.shape; }
    const group = stack[stack.length - 1];
    if (group && !group.nodes.includes(node.id) && !chart.groups.some((other) => other !== group && other.nodes.includes(node.id))) {
      group.nodes.push(node.id);
    }
  };

  const statements: string[] = [];
  if (header[3]) statements.push(...header[3].split(";"));
  for (const line of lines.slice(index + 1)) statements.push(...line.split(";"));
  for (const raw of statements) {
    const statement = raw.replace(/%%.*$/, "").trim();
    if (!statement) continue;
    const keyword = /^(\w+)\b/.exec(statement)?.[1];
    if (keyword === "subgraph") {
      const title = statement.slice("subgraph".length).trim();
      const named = /^([\w.-]+)\s*\[(.*)\]\s*$/.exec(title);
      const group = named
        ? { id: named[1], label: labelText(named[2]), nodes: [] }
        : { id: title || `group${chart.groups.length + 1}`, label: labelText(title), nodes: [] };
      chart.groups.push(group);
      stack.push(group);
      continue;
    }
    if (keyword === "end") { stack.pop(); continue; }
    if (keyword === "direction") continue;
    if (keyword && ["classDef", "class", "style", "linkStyle", "click"].includes(keyword)) {
      styled.add(keyword === "click" ? "Clicks" : "Styles");
      continue;
    }
    // A chain: nodes (or `A & B` groups) joined by edges.
    let rest = statement;
    let previous: string[] = [];
    let pending: Omit<FlowEdge, "from" | "to"> | null = null;
    let failed = false;
    while (rest.trim()) {
      const current: string[] = [];
      for (;;) {
        const read = readNode(rest);
        if (!read) { failed = true; break; }
        read.rest = read.rest.replace(/^:::[\w-]+/, () => { styled.add("Styles"); return ""; });
        declare(read.node, read.explicit);
        current.push(read.node.id);
        rest = read.rest;
        const and = /^\s*&\s*/.exec(rest);
        if (!and) break;
        rest = rest.slice(and[0].length);
      }
      if (failed) break;
      if (pending) {
        for (const from of previous) for (const to of current) chart.edges.push({ from, to, ...pending });
      }
      previous = current;
      if (!rest.trim()) break;
      const edge = readEdge(rest);
      // An edge must lead to a node.
      if (!edge || !edge.rest.trim()) { failed = true; break; }
      pending = edge.edge;
      rest = edge.rest;
    }
    if (failed) chart.skipped.push(`A line this view does not read: ${statement.length > 60 ? statement.slice(0, 57) + "…" : statement}`);
  }
  for (const what of styled) chart.skipped.push(`${what} are not applied.`);
  return chart;
}

export type Placed = FlowNode & { x: number; y: number; width: number; height: number };
export type Route = FlowEdge & { points: { x: number; y: number }[]; labelAt: { x: number; y: number } };
export type Layout = {
  width: number; height: number; nodes: Placed[]; edges: Route[];
  groups: { label: string; x: number; y: number; width: number; height: number }[];
};

const CHAR = 7.4;
const LINE = 18;

function size(node: FlowNode): { width: number; height: number } {
  const lines = node.label.split("\n");
  const text = Math.max(...lines.map((line) => line.length)) * CHAR;
  let width = Math.max(56, text + 32);
  let height = Math.max(40, lines.length * LINE + 20);
  if (node.shape === "circle") { width = height = Math.max(width, height); }
  if (node.shape === "diamond") { width = text + 56; height = Math.max(56, lines.length * LINE + 40); }
  if (node.shape === "hexagon" || node.shape === "parallelogram") width += 24;
  return { width, height };
}

/**
 * Places a flowchart in layers along its direction: each node one layer
 * after its predecessors (cycles broken by first visit), the order inside
 * layers by the average place of neighbours, and edges as polylines through
 * the layers they cross.
 */
export function layoutFlowchart(chart: Flowchart): Layout {
  const ids = chart.nodes.map((node) => node.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const count = ids.length;
  // Break cycles: drop edges back to a node on the depth-first path.
  const out: number[][] = ids.map(() => []);
  for (const edge of chart.edges) {
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    if (a !== b) out[a].push(b);
  }
  const state = new Array<number>(count).fill(0);
  const forward = new Set<string>();
  const visit = (node: number) => {
    state[node] = 1;
    for (const next of out[node]) {
      if (state[next] === 1) continue;
      forward.add(`${node}>${next}`);
      if (state[next] === 0) visit(next);
    }
    state[node] = 2;
  };
  for (let node = 0; node < count; node += 1) if (state[node] === 0) visit(node);
  const isForward = (a: number, b: number) => forward.has(`${a}>${b}`);

  // Layers: the longest path from a source.
  const layer = new Array<number>(count).fill(0);
  for (let round = 0; round < count; round += 1) {
    let changed = false;
    for (let a = 0; a < count; a += 1) {
      for (const b of out[a]) {
        if (isForward(a, b) && layer[b] < layer[a] + 1) { layer[b] = layer[a] + 1; changed = true; }
      }
    }
    if (!changed) break;
  }
  // Long edges get virtual points in each layer they cross.
  type Item = { node?: number; edge?: number; step?: number };
  const layers: Item[][] = [];
  const put = (at: number, item: Item) => { (layers[at] ??= []).push(item); return item; };
  ids.forEach((_, node) => put(layer[node], { node }));
  const through = chart.edges.map((edge, edgeIndex) => {
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    const [low, high] = [Math.min(layer[a], layer[b]), Math.max(layer[a], layer[b])];
    const items: Item[] = [];
    for (let at = low + 1; at < high; at += 1) items.push(put(at, { edge: edgeIndex, step: at }));
    return items;
  });
  // Order inside layers: a few sweeps by the average position of neighbours.
  const position = new Map<Item, number>();
  const renumber = () => layers.forEach((items) => items.forEach((item, i) => position.set(item, i)));
  renumber();
  const neighbours = new Map<Item, Item[]>();
  const link = (a: Item, b: Item) => {
    (neighbours.get(a) ?? neighbours.set(a, []).get(a)!).push(b);
    (neighbours.get(b) ?? neighbours.set(b, []).get(b)!).push(a);
  };
  const nodeItem = new Map<number, Item>();
  layers.forEach((items) => items.forEach((item) => { if (item.node !== undefined) nodeItem.set(item.node, item); }));
  chart.edges.forEach((edge, edgeIndex) => {
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    const [first, last] = layer[a] <= layer[b] ? [a, b] : [b, a];
    const chain = [nodeItem.get(first)!, ...through[edgeIndex], nodeItem.get(last)!];
    for (let i = 1; i < chain.length; i += 1) if (chain[i - 1] !== chain[i]) link(chain[i - 1], chain[i]);
  });
  for (let sweep = 0; sweep < 8; sweep += 1) {
    const order = sweep % 2 === 0 ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const at of order) {
      const items = layers[at] ?? [];
      const weight = (item: Item) => {
        const near = (neighbours.get(item) ?? []).filter((other) => {
          const otherLayer = other.node !== undefined ? layer[other.node] : other.step!;
          return sweep % 2 === 0 ? otherLayer < at : otherLayer > at;
        });
        return near.length ? near.reduce((sum, other) => sum + position.get(other)!, 0) / near.length : position.get(item)!;
      };
      const weights = new Map(items.map((item) => [item, weight(item)]));
      items.sort((a, b) => weights.get(a)! - weights.get(b)! || position.get(a)! - position.get(b)!);
      items.forEach((item, i) => position.set(item, i));
    }
  }

  // Coordinates: across is the order inside a layer, along is the layer.
  const horizontal = chart.direction === "LR" || chart.direction === "RL";
  const sizes = chart.nodes.map(size);
  const along = (item: Item) => item.node !== undefined ? (horizontal ? sizes[item.node].width : sizes[item.node].height) : 0;
  const across = (item: Item) => item.node !== undefined ? (horizontal ? sizes[item.node].height : sizes[item.node].width) : 16;
  const gapAcross = horizontal ? 28 : 36;
  const gapAlong = 64;
  const layerDepth = layers.map((items) => Math.max(0, ...(items ?? []).map(along)));
  const layerWidth = layers.map((items) => (items ?? []).reduce((sum, item) => sum + across(item), 0) + gapAcross * Math.max(0, (items ?? []).length - 1));
  const widest = Math.max(0, ...layerWidth);
  const center = new Map<Item, { a: number; b: number }>();
  let offset = 0;
  layers.forEach((items, at) => {
    let cursor = (widest - layerWidth[at]) / 2;
    for (const item of items ?? []) {
      center.set(item, { a: cursor + across(item) / 2, b: offset + layerDepth[at] / 2 });
      cursor += across(item) + gapAcross;
    }
    offset += layerDepth[at] + gapAlong;
  });
  const total = Math.max(0, offset - gapAlong);
  const margin = 16;
  const flip = chart.direction === "BT" || chart.direction === "RL";
  const point = ({ a, b }: { a: number; b: number }) => {
    const depth = flip ? total - b : b;
    return horizontal ? { x: depth + margin, y: a + margin } : { x: a + margin, y: depth + margin };
  };

  const nodes: Placed[] = chart.nodes.map((node, i) => {
    const middle = point(center.get(nodeItem.get(i)!)!);
    return { ...node, ...sizes[i], x: middle.x - sizes[i].width / 2, y: middle.y - sizes[i].height / 2 };
  });
  // Where a line toward `toward` leaves a node's box.
  const border = (node: Placed, toward: { x: number; y: number }) => {
    const cx = node.x + node.width / 2, cy = node.y + node.height / 2;
    const dx = toward.x - cx, dy = toward.y - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const [rx, ry] = [node.width / 2, node.height / 2];
    // The outline of the shape: a diamond's edges, a circle, else the box.
    const scale = node.shape === "diamond"
      ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
      : node.shape === "circle"
        ? rx / Math.hypot(dx, dy)
        : Math.min(Math.abs(rx / (dx || 1e-9)), Math.abs(ry / (dy || 1e-9)));
    return { x: cx + dx * Math.min(scale, 1), y: cy + dy * Math.min(scale, 1) };
  };
  const edges: Route[] = chart.edges.map((edge, edgeIndex) => {
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    const forwardDirection = layer[a] <= layer[b];
    const middle = through[edgeIndex].map((item) => point(center.get(item)!));
    if (!forwardDirection) middle.reverse();
    const [from, to] = [nodes[a], nodes[b]];
    const centerOf = (node: Placed) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });
    let points;
    if (a === b) {
      // A loop: out of the right side and back in.
      const c = centerOf(from);
      points = [{ x: from.x + from.width, y: c.y - 8 }, { x: from.x + from.width + 26, y: c.y - 8 },
        { x: from.x + from.width + 26, y: c.y + 8 }, { x: from.x + from.width, y: c.y + 8 }];
    } else {
      const first = middle[0] ?? centerOf(to);
      const last = middle[middle.length - 1] ?? centerOf(from);
      points = [border(from, first), ...middle, border(to, last)];
    }
    const labelAt = points.length % 2 === 1
      ? points[(points.length - 1) / 2]
      : { x: (points[points.length / 2 - 1].x + points[points.length / 2].x) / 2,
          y: (points[points.length / 2 - 1].y + points[points.length / 2].y) / 2 };
    return { ...edge, points, labelAt };
  });
  const groups = chart.groups.filter((group) => group.nodes.length > 0).map((group) => {
    const members = group.nodes.map((id) => nodes[index.get(id)!]);
    const pad = 14;
    const x = Math.min(...members.map((node) => node.x)) - pad;
    const y = Math.min(...members.map((node) => node.y)) - pad - 18;
    const right = Math.max(...members.map((node) => node.x + node.width)) + pad;
    const bottom = Math.max(...members.map((node) => node.y + node.height)) + pad;
    return { label: group.label, x, y, width: right - x, height: bottom - y };
  });
  const right = Math.max(0, ...nodes.map((node) => node.x + node.width + 40), ...groups.map((group) => group.x + group.width));
  const bottom = Math.max(0, ...nodes.map((node) => node.y + node.height), ...groups.map((group) => group.y + group.height));
  const left = Math.min(0, ...groups.map((group) => group.x));
  const top = Math.min(0, ...groups.map((group) => group.y));
  // Shift so nothing is above or left of the origin.
  const shift = (value: { x: number; y: number }) => ({ x: value.x - left + margin, y: value.y - top + margin });
  return {
    width: right - left + 2 * margin,
    height: bottom - top + 2 * margin,
    nodes: nodes.map((node) => ({ ...node, ...shift(node) })),
    edges: edges.map((edge) => ({ ...edge, points: edge.points.map(shift), labelAt: shift(edge.labelAt) })),
    groups: groups.map((group) => ({ ...group, ...shift(group) })),
  };
}
