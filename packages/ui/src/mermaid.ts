// Mermaid flowcharts (`graph` and `flowchart`), parsed and laid out here so
// the diagram is plain SVG under a strict content security policy, the same
// on every platform. Other diagram kinds and the parts not drawn are named in
// words. Self-contained so `node --test` runs it.

export type Shape = "rect" | "round" | "stadium" | "subroutine" | "cylinder" | "circle" | "double-circle"
  | "flag" | "diamond" | "hexagon" | "parallelogram" | "parallelogram-alt" | "trapezoid" | "trapezoid-alt";
export type Direction = "TB" | "BT" | "LR" | "RL";
export type End = "none" | "arrow" | "circle" | "cross";
export type FlowNode = { id: string; label: string; shape: Shape };
export type FlowEdge = {
  from: string; to: string; label?: string;
  line: "solid" | "dotted" | "thick" | "invisible";
  start: End; end: End;
  /** The end is a subgraph, not a node. */
  fromGroup?: boolean; toGroup?: boolean;
};
export type FlowGroup = { id: string; label: string; nodes: string[]; parent?: string };
export type Flowchart = {
  direction: Direction;
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Subgraphs: a title, the nodes declared inside, and the enclosing subgraph. */
  groups: FlowGroup[];
  /** The accessible title and description (`accTitle`, `accDescr`). */
  title?: string;
  description?: string;
  /** What was read but not drawn, in words. */
  skipped: string[];
};

/** Above these, a flowchart is shown as text: its layout would be too slow. */
export const LIMITS = { nodes: 400, edges: 1200 };

/** The kind of a Mermaid diagram from its first line, for the message when it is not drawn. */
export function diagramKind(code: string): string {
  const lines = withoutFrontmatter(code.replace(/\r\n?/g, "\n").split("\n")).lines;
  const first = lines.map((line) => line.trim()).find((line) => line && !line.startsWith("%%")) ?? "";
  return /^[A-Za-z-]+/.exec(first)?.[0] ?? "";
}

function withoutFrontmatter(lines: string[]): { lines: string[]; had: boolean } {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || lines[first].trim() !== "---") return { lines, had: false };
  const close = lines.findIndex((line, index) => index > first && line.trim() === "---");
  return close < 0 ? { lines, had: false } : { lines: lines.slice(close + 1), had: true };
}

const SHAPES: [string, string, Shape][] = [
  ["(((", ")))", "double-circle"],
  ["([", "])", "stadium"], ["[[", "]]", "subroutine"], ["[(", ")]", "cylinder"], ["((", "))", "circle"],
  ["{{", "}}", "hexagon"], ["[/", "/]", "parallelogram"], ["[\\", "\\]", "parallelogram-alt"],
  ["[/", "\\]", "trapezoid"], ["[\\", "/]", "trapezoid-alt"],
  ["[", "]", "rect"], ["(", ")", "round"], ["{", "}", "diamond"], [">", "]", "flag"],
];

/** Shape names of the `A@{ shape: … }` form, short and long. */
const SHAPE_NAMES: Record<string, Shape> = {
  rect: "rect", proc: "rect", process: "rect", rectangle: "rect",
  rounded: "round", event: "round",
  stadium: "stadium", pill: "stadium", terminal: "stadium",
  "fr-rect": "subroutine", subprocess: "subroutine", subroutine: "subroutine", "framed-rectangle": "subroutine",
  cyl: "cylinder", cylinder: "cylinder", db: "cylinder", database: "cylinder",
  circle: "circle", circ: "circle",
  "dbl-circ": "double-circle", "double-circle": "double-circle",
  diam: "diamond", diamond: "diamond", decision: "diamond", question: "diamond",
  hex: "hexagon", hexagon: "hexagon", prepare: "hexagon",
  "lean-r": "parallelogram", "lean-right": "parallelogram", "in-out": "parallelogram",
  "lean-l": "parallelogram-alt", "lean-left": "parallelogram-alt", "out-in": "parallelogram-alt",
  "trap-b": "trapezoid", trapezoid: "trapezoid", priority: "trapezoid", "trapezoid-bottom": "trapezoid",
  "trap-t": "trapezoid-alt", manual: "trapezoid-alt", "inv-trapezoid": "trapezoid-alt", "trapezoid-top": "trapezoid-alt",
  flag: "flag", "odd": "flag", "asymmetric": "flag",
};

const ENTITIES: Record<string, string> = {
  quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: " ", hearts: "♥", copy: "©", reg: "®",
  hellip: "…", ndash: "–", mdash: "—", larr: "←", rarr: "→", uarr: "↑", darr: "↓", deg: "°", middot: "·",
};

function decodeEntities(text: string): string {
  return text.replace(/[#&](#?x[0-9a-f]+|#?\d+|[a-z]+);/gi, (whole, body: string) => {
    const code = body.replace(/^#/, "");
    if (/^x[0-9a-f]+$/i.test(code)) return String.fromCodePoint(Math.min(parseInt(code.slice(1), 16), 0x10FFFF));
    if (/^\d+$/.test(code)) return String.fromCodePoint(Math.min(Number(code), 0x10FFFF));
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/**
 * Splits a line into statements at `;` outside quotes, brackets, and
 * `|labels|`, and keeps entity codes such as `#9829;` whole.
 */
function splitStatements(line: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = false, pipe = false, start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') quote = !quote;
    else if (quote) continue;
    else if ("[({".includes(c)) depth += 1;
    else if ("])}".includes(c)) depth = Math.max(0, depth - 1);
    else if (c === "|" && depth === 0) pipe = !pipe;
    else if (c === ";" && depth === 0 && !pipe && !/[#&](#?x[0-9a-f]+|#?\d+|[a-z]+)$/i.test(line.slice(start, i))) {
      parts.push(line.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(line.slice(start));
  return parts;
}

type Notes = Set<string>;

/** Label text: quotes removed, `<br>` as line breaks, entities decoded; other formatting shown plain. */
function labelText(raw: string, notes?: Notes): string {
  let text = raw.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  if (text.length >= 2 && text.startsWith("`") && text.endsWith("`")) {
    // A Markdown string: shown without its emphasis markers.
    const plain = text.slice(1, -1).replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(\*|_)(.+?)\1/g, "$2");
    if (plain !== text.slice(1, -1)) notes?.add("Bold and italic text in labels is shown plain.");
    text = plain;
  }
  text = text.replace(/<br\s*\/?>/gi, "\n");
  if (/<\/?[a-z][^>]*>/i.test(text)) {
    notes?.add("HTML in labels is shown as plain text.");
    text = text.replace(/<\/?[a-z][^>]*>/gi, "");
  }
  return decodeEntities(text);
}

/** The `{ shape: …, label: … }` body of `A@{ … }`. */
function readShapeBlock(body: string, notes: Notes): { shape: Shape; label?: string } {
  const fields: Record<string, string> = {};
  for (const match of body.matchAll(/(\w+)\s*:\s*("(?:[^"\\]|\\.)*"|[^,}]*)/g)) fields[match[1]] = match[2].trim();
  const name = (fields.shape ?? "rect").replace(/^"|"$/g, "").toLowerCase();
  const shape = SHAPE_NAMES[name];
  if (!shape) notes.add(`The shape “${name}” is drawn as a rectangle.`);
  return { shape: shape ?? "rect", ...(fields.label !== undefined ? { label: labelText(fields.label, notes) } : {}) };
}

/** One node reference at the start of `text`: its id, shape and label, and the rest. */
function readNode(text: string, notes: Notes): { node: FlowNode; explicit: boolean; rest: string } | null {
  // An id may hold `-` or `.` between letters (`my-node`), never at the
  // start of an edge (`A-->B`, `A-.->B`).
  const id = /^\s*([A-Za-z0-9_]\w*(?:[.-](?![-.>=])\w+)*)/.exec(text);
  if (!id) return null;
  const bare = id[1];
  const rest = text.slice(id[0].length);
  if (rest.startsWith("@{")) {
    const close = rest.indexOf("}");
    if (close < 0) return null;
    const { shape, label } = readShapeBlock(rest.slice(2, close), notes);
    return { node: { id: bare, label: label ?? bare, shape }, explicit: true, rest: rest.slice(close + 1) };
  }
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
      node: { id: bare, label: labelText(body.slice(0, end), notes), shape },
      explicit: true,
      rest: body.slice(end + close.length),
    };
  }
  return { node: { id: bare, label: bare, shape: "rect" }, explicit: false, rest };
}

const endOf = (mark: string | undefined): End =>
  mark === ">" || mark === "<" ? "arrow" : mark === "o" ? "circle" : mark === "x" ? "cross" : "none";

/** An edge at the start of `text`: its look, ends, label, and the rest. */
function readEdge(text: string, notes: Notes): { edge: Omit<FlowEdge, "from" | "to">; rest: string } | null {
  const trimmed = text.trimStart();
  // Label inside the link: `-- text -->`, `-. text .->`, `== text ==>`.
  const inner = /^([<ox]?)(--|-\.|==)\s+([^-=.>][^>]*?)\s+(--|\.-|==)([->=]*?)([>ox]?)(?=[\s\w"]|$)/.exec(trimmed);
  const plain = /^([<ox]?)(-{2,}|-\.+-|={2,}|~{3,})([>ox]?)(?=[\s\w"|]|$)/.exec(trimmed);
  let match: string, body: string, startMark: string, endMark: string, label: string | undefined;
  if (inner) {
    [match, startMark, body, label, endMark] = [inner[0], inner[1], inner[2] + inner[4], inner[3], inner[6]];
  } else if (plain) {
    [match, startMark, body, endMark] = [plain[0], plain[1], plain[2], plain[3]];
  } else {
    return null;
  }
  // `o--o` and `x--x` are only ends when the link body follows directly.
  let rest = trimmed.slice(match.length);
  const piped = /^\s*\|([^|]*)\|/.exec(rest);
  if (piped) { label = piped[1]; rest = rest.slice(piped[0].length); }
  const line = body.startsWith("~") ? "invisible" : body.includes(".") ? "dotted" : body.includes("=") ? "thick" : "solid";
  const edge: Omit<FlowEdge, "from" | "to"> = { line, start: endOf(startMark), end: endOf(endMark) };
  if (label !== undefined && labelText(label, notes)) edge.label = labelText(label, notes);
  return { edge, rest };
}

/** Parses a flowchart, or returns null when the code is another kind of diagram. */
export function parseFlowchart(code: string): Flowchart | null {
  const front = withoutFrontmatter(code.replace(/\r\n?/g, "\n").split("\n"));
  const lines = front.lines;
  const notes: Notes = new Set();
  if (front.had) notes.add("Settings at the top of the diagram are not applied.");
  const index = lines.findIndex((line) => line.trim() && !line.trim().startsWith("%%"));
  for (const line of lines.slice(0, Math.max(0, index))) {
    if (/^\s*%%\{/.test(line)) notes.add("Theme settings are not applied.");
  }
  const header = /^\s*(graph|flowchart)\b\s*(TB|TD|BT|LR|RL)?\s*;?\s*(.*)$/i.exec(lines[index] ?? "");
  if (!header) return null;
  const direction = ((header[2] ?? "TB").toUpperCase().replace("TD", "TB")) as Direction;
  const chart: Flowchart = { direction, nodes: [], edges: [], groups: [], skipped: [] };
  const byId = new Map<string, FlowNode>();
  const explicit = new Set<string>();
  const stack: FlowGroup[] = [];
  const declare = (node: FlowNode, isExplicit: boolean) => {
    const known = byId.get(node.id);
    if (!known) { byId.set(node.id, node); chart.nodes.push(node); }
    else if (isExplicit) { known.label = node.label; known.shape = node.shape; }
    if (isExplicit) explicit.add(node.id);
    const group = stack[stack.length - 1];
    if (group && !chart.groups.some((other) => other.nodes.includes(node.id))) group.nodes.push(node.id);
  };

  const statements: string[] = [];
  if (header[3]) statements.push(...splitStatements(header[3]));
  let multiline: string[] | null = null;
  for (const line of lines.slice(index + 1)) {
    // `accDescr { … }` may span lines.
    if (multiline) {
      if (line.includes("}")) { multiline.push(line.slice(0, line.indexOf("}"))); chart.description = multiline.join("\n").trim(); multiline = null; }
      else multiline.push(line);
      continue;
    }
    const open = /^\s*accDescr\s*\{(.*)$/.exec(line);
    if (open) {
      if (open[1].includes("}")) chart.description = open[1].slice(0, open[1].indexOf("}")).trim();
      else multiline = [open[1]];
      continue;
    }
    statements.push(...splitStatements(line));
  }
  for (const raw of statements) {
    const statement = raw.replace(/%%.*$/, "").trim();
    if (!statement) continue;
    const accessible = /^(accTitle|accDescr)\s*:\s*(.*)$/.exec(statement);
    if (accessible) {
      if (accessible[1] === "accTitle") chart.title = accessible[2].trim();
      else chart.description = accessible[2].trim();
      continue;
    }
    const keyword = /^(\w+)\b/.exec(statement)?.[1];
    if (keyword === "subgraph") {
      const title = statement.slice("subgraph".length).trim();
      const named = /^([\w.-]+)\s*\[(.*)\]\s*$/.exec(title);
      const parent = stack[stack.length - 1]?.id;
      const group: FlowGroup = named
        ? { id: named[1], label: labelText(named[2], notes), nodes: [] }
        : { id: title.replace(/^"|"$/g, "") || `group${chart.groups.length + 1}`, label: labelText(title, notes), nodes: [] };
      if (parent) group.parent = parent;
      chart.groups.push(group);
      stack.push(group);
      continue;
    }
    if (keyword === "end" && statement === "end") { stack.pop(); continue; }
    if (keyword === "direction") {
      if (stack.length) notes.add("Directions inside subgraphs are not applied.");
      continue;
    }
    if (keyword && ["classDef", "class", "style", "linkStyle"].includes(keyword)) { notes.add("Styles are not applied."); continue; }
    if (keyword === "click") { notes.add("Clicks are not applied."); continue; }
    // A chain: nodes (or `A & B` groups) joined by edges.
    let rest = statement;
    let previous: string[] = [];
    let pending: Omit<FlowEdge, "from" | "to"> | null = null;
    let failed = false;
    const added: { node: FlowNode; explicit: boolean }[] = [];
    const lineEdges: FlowEdge[] = [];
    while (rest.trim()) {
      const current: string[] = [];
      for (;;) {
        const read = readNode(rest, notes);
        if (!read) { failed = true; break; }
        read.rest = read.rest.replace(/^:::[\w-]+/, () => { notes.add("Styles are not applied."); return ""; });
        added.push({ node: read.node, explicit: read.explicit });
        current.push(read.node.id);
        rest = read.rest;
        const and = /^\s*&\s*/.exec(rest);
        if (!and) break;
        rest = rest.slice(and[0].length);
      }
      if (failed) break;
      if (pending) {
        for (const from of previous) for (const to of current) lineEdges.push({ from, to, ...pending });
      }
      previous = current;
      if (!rest.trim()) break;
      const edge = readEdge(rest, notes);
      // An edge must lead to a node.
      if (!edge || !edge.rest.trim()) { failed = true; break; }
      pending = edge.edge;
      rest = edge.rest;
    }
    if (failed) {
      // Nothing from a line that is not read: no bare nodes, no edges.
      chart.skipped.push(`A line this view does not read: ${statement.length > 60 ? statement.slice(0, 57) + "…" : statement}`);
      continue;
    }
    for (const { node, explicit: isExplicit } of added) declare(node, isExplicit);
    chart.edges.push(...lineEdges);
  }
  // A subgraph id used as a node, never declared as one, is the subgraph:
  // its links go to the subgraph's box.
  const groupIds = new Set(chart.groups.map((group) => group.id));
  const asGroup = new Set(chart.nodes.filter((node) => groupIds.has(node.id) && !explicit.has(node.id)).map((node) => node.id));
  if (asGroup.size) {
    chart.nodes = chart.nodes.filter((node) => !asGroup.has(node.id));
    for (const group of chart.groups) group.nodes = group.nodes.filter((id) => !asGroup.has(id));
    for (const edge of chart.edges) {
      if (asGroup.has(edge.from)) edge.fromGroup = true;
      if (asGroup.has(edge.to)) edge.toGroup = true;
    }
  }
  chart.skipped.push(...notes);
  return chart;
}

/** Why a chart is not laid out, or null when it can be. */
export function tooLarge(chart: Flowchart): string | null {
  if (chart.nodes.length > LIMITS.nodes || chart.edges.length > LIMITS.edges) {
    return `This flowchart has ${chart.nodes.length} steps and ${chart.edges.length} links, more than this view draws (${LIMITS.nodes} steps, ${LIMITS.edges} links), so it is shown as text.`;
  }
  return null;
}

export type Placed = FlowNode & { x: number; y: number; width: number; height: number };
export type Route = FlowEdge & { points: { x: number; y: number }[]; labelAt: { x: number; y: number } };
export type Layout = {
  width: number; height: number; nodes: Placed[]; edges: Route[];
  groups: { id: string; label: string; x: number; y: number; width: number; height: number }[];
};

const CHAR = 7.4;
const LINE = 18;

function size(node: FlowNode): { width: number; height: number } {
  const lines = node.label.split("\n");
  const text = Math.max(...lines.map((line) => line.length)) * CHAR;
  let width = Math.max(56, text + 32);
  let height = Math.max(40, lines.length * LINE + 20);
  if (node.shape === "circle" || node.shape === "double-circle") { width = height = Math.max(width, height) + (node.shape === "double-circle" ? 10 : 0); }
  if (node.shape === "diamond") { width = text + 56; height = Math.max(56, lines.length * LINE + 40); }
  if (["hexagon", "parallelogram", "parallelogram-alt", "trapezoid", "trapezoid-alt"].includes(node.shape)) width += 24;
  return { width, height };
}

/**
 * Places a flowchart in layers along its direction: each node one layer
 * after its predecessors (cycles broken by first visit), the order inside
 * layers by the average place of neighbours, and edges as polylines through
 * the layers they cross. Throws when the chart is over [`LIMITS`].
 */
export function layoutFlowchart(chart: Flowchart): Layout {
  const large = tooLarge(chart);
  if (large) throw new Error(large);
  const ids = chart.nodes.map((node) => node.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const count = ids.length;
  // Members of each subgraph, nested ones included, for links to a subgraph.
  const members = new Map<string, number[]>();
  const collect = (id: string, seen = new Set<string>()): number[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const group = chart.groups.find((candidate) => candidate.id === id);
    if (!group) return [];
    return [
      ...group.nodes.map((node) => index.get(node)).filter((node): node is number => node !== undefined),
      ...chart.groups.filter((child) => child.parent === id).flatMap((child) => collect(child.id, seen)),
    ];
  };
  for (const group of chart.groups) members.set(group.id, collect(group.id));
  const endsOf = (id: string, isGroup?: boolean) => isGroup ? members.get(id) ?? [] : [index.get(id)!];

  // Break cycles without recursion: drop edges back to a node on the
  // depth-first path.
  const out: number[][] = ids.map(() => []);
  for (const edge of chart.edges) {
    for (const a of endsOf(edge.from, edge.fromGroup)) for (const b of endsOf(edge.to, edge.toGroup)) if (a !== b) out[a].push(b);
  }
  const state = new Array<number>(count).fill(0);
  const forward = new Set<number>();
  const key = (a: number, b: number) => a * count + b;
  for (let root = 0; root < count; root += 1) {
    if (state[root] !== 0) continue;
    const stack: [number, number][] = [[root, 0]];
    state[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [node, next] = top;
      if (next >= out[node].length) { state[node] = 2; stack.pop(); continue; }
      top[1] += 1;
      const target = out[node][next];
      if (state[target] === 1) continue;
      forward.add(key(node, target));
      if (state[target] === 0) { state[target] = 1; stack.push([target, 0]); }
    }
  }

  // Layers: the longest path from a source, in topological order.
  const layer = new Array<number>(count).fill(0);
  const incoming = new Array<number>(count).fill(0);
  for (let a = 0; a < count; a += 1) for (const b of out[a]) if (forward.has(key(a, b))) incoming[b] += 1;
  const ready = ids.map((_, i) => i).filter((i) => incoming[i] === 0);
  while (ready.length) {
    const a = ready.pop()!;
    for (const b of out[a]) {
      if (!forward.has(key(a, b))) continue;
      layer[b] = Math.max(layer[b], layer[a] + 1);
      incoming[b] -= 1;
      if (incoming[b] === 0) ready.push(b);
    }
  }
  // Long edges between nodes get virtual points in each layer they cross.
  type Item = { node?: number; edge?: number; step?: number };
  const layers: Item[][] = [];
  const put = (at: number, item: Item) => { (layers[at] ??= []).push(item); return item; };
  ids.forEach((_, node) => put(layer[node], { node }));
  const nodeEdge = (edge: FlowEdge) => !edge.fromGroup && !edge.toGroup;
  // A budget of routing points: past it, the longest links are drawn
  // straight, so a large chart still lays out quickly.
  const span = (edge: FlowEdge) => nodeEdge(edge)
    ? Math.max(0, Math.abs(layer[index.get(edge.from)!] - layer[index.get(edge.to)!]) - 1) : 0;
  const routed = new Set(chart.edges.map((_, i) => i));
  let points = chart.edges.reduce((sum, edge) => sum + span(edge), 0);
  for (const i of chart.edges.map((_, i) => i).sort((a, b) => span(chart.edges[b]) - span(chart.edges[a]))) {
    if (points <= 4000) break;
    points -= span(chart.edges[i]);
    routed.delete(i);
  }
  const through = chart.edges.map((edge, edgeIndex) => {
    if (!nodeEdge(edge) || !routed.has(edgeIndex)) return [];
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    const [low, high] = [Math.min(layer[a], layer[b]), Math.max(layer[a], layer[b])];
    const items: Item[] = [];
    for (let at = low + 1; at < high; at += 1) items.push(put(at, { edge: edgeIndex, step: at }));
    return items;
  });
  for (let at = 0; at < layers.length; at += 1) layers[at] ??= [];
  // Order inside layers: a few sweeps by the average position of neighbours.
  const position = new Map<Item, number>();
  layers.forEach((items) => items.forEach((item, i) => position.set(item, i)));
  const neighbours = new Map<Item, Item[]>();
  const link = (a: Item, b: Item) => {
    (neighbours.get(a) ?? neighbours.set(a, []).get(a)!).push(b);
    (neighbours.get(b) ?? neighbours.set(b, []).get(b)!).push(a);
  };
  const nodeItem = new Map<number, Item>();
  layers.forEach((items) => items.forEach((item) => { if (item.node !== undefined) nodeItem.set(item.node, item); }));
  chart.edges.forEach((edge, edgeIndex) => {
    if (!nodeEdge(edge) || !routed.has(edgeIndex)) return;
    const [a, b] = [index.get(edge.from)!, index.get(edge.to)!];
    const [first, last] = layer[a] <= layer[b] ? [a, b] : [b, a];
    const chain = [nodeItem.get(first)!, ...through[edgeIndex], nodeItem.get(last)!];
    for (let i = 1; i < chain.length; i += 1) if (chain[i - 1] !== chain[i]) link(chain[i - 1], chain[i]);
  });
  const layerOf = (item: Item) => item.node !== undefined ? layer[item.node] : item.step!;
  for (let sweep = 0; sweep < 8; sweep += 1) {
    const down = sweep % 2 === 0;
    const order = down ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const at of order) {
      const items = layers[at];
      const weight = (item: Item) => {
        const near = (neighbours.get(item) ?? []).filter((other) => down ? layerOf(other) < at : layerOf(other) > at);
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
  const layerDepth = layers.map((items) => Math.max(0, ...items.map(along)));
  const layerWidth = layers.map((items) => items.reduce((sum, item) => sum + across(item), 0) + gapAcross * Math.max(0, items.length - 1));
  const widest = Math.max(0, ...layerWidth);
  const center = new Map<Item, { a: number; b: number }>();
  let offset = 0;
  layers.forEach((items, at) => {
    let cursor = (widest - layerWidth[at]) / 2;
    for (const item of items) {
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
  // Subgraph boxes around their members, nested boxes inside their parents.
  const depthOf = (group: FlowGroup): number => {
    let depth = 0;
    for (let parent = group.parent; parent; parent = chart.groups.find((g) => g.id === parent)?.parent) depth += 1;
    return depth;
  };
  const deepest = Math.max(0, ...chart.groups.map(depthOf));
  const groups = chart.groups.filter((group) => (members.get(group.id) ?? []).length > 0).map((group) => {
    const inside = members.get(group.id)!.map((i) => nodes[i]);
    const pad = 14 + (deepest - depthOf(group)) * 12;
    const x = Math.min(...inside.map((node) => node.x)) - pad;
    const y = Math.min(...inside.map((node) => node.y)) - pad - 18;
    const right = Math.max(...inside.map((node) => node.x + node.width)) + pad;
    const bottom = Math.max(...inside.map((node) => node.y + node.height)) + pad;
    return { id: group.id, label: group.label, x, y, width: right - x, height: bottom - y };
  });
  type Box = { x: number; y: number; width: number; height: number; shape?: Shape };
  const boxOf = (id: string, isGroup?: boolean): Box | undefined =>
    isGroup ? groups.find((group) => group.id === id) : nodes[index.get(id)!];
  // Where a line toward `toward` leaves a box: its outline for diamonds and circles.
  const border = (node: Box, toward: { x: number; y: number }) => {
    const cx = node.x + node.width / 2, cy = node.y + node.height / 2;
    const dx = toward.x - cx, dy = toward.y - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const [rx, ry] = [node.width / 2, node.height / 2];
    const scale = node.shape === "diamond"
      ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
      : node.shape === "circle" || node.shape === "double-circle"
        ? rx / Math.hypot(dx, dy)
        : Math.min(Math.abs(rx / (dx || 1e-9)), Math.abs(ry / (dy || 1e-9)));
    return { x: cx + dx * Math.min(scale, 1), y: cy + dy * Math.min(scale, 1) };
  };
  const centerOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const edges: Route[] = [];
  chart.edges.forEach((edge, edgeIndex) => {
    const from = boxOf(edge.from, edge.fromGroup);
    const to = boxOf(edge.to, edge.toGroup);
    if (!from || !to) return;
    let points;
    if (from === to) {
      // A loop: out of the right side and back in.
      const c = centerOf(from);
      points = [{ x: from.x + from.width, y: c.y - 8 }, { x: from.x + from.width + 26, y: c.y - 8 },
        { x: from.x + from.width + 26, y: c.y + 8 }, { x: from.x + from.width, y: c.y + 8 }];
    } else {
      const middle = through[edgeIndex].map((item) => point(center.get(item)!));
      if (nodeEdge(edge) && layer[index.get(edge.from)!] > layer[index.get(edge.to)!]) middle.reverse();
      const first = middle[0] ?? centerOf(to);
      const last = middle[middle.length - 1] ?? centerOf(from);
      points = [border(from, first), ...middle, border(to, last)];
    }
    const labelAt = points.length % 2 === 1
      ? points[(points.length - 1) / 2]
      : { x: (points[points.length / 2 - 1].x + points[points.length / 2].x) / 2,
          y: (points[points.length / 2 - 1].y + points[points.length / 2].y) / 2 };
    edges.push({ ...edge, points, labelAt });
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
