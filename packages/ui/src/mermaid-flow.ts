/**
 * Flowcharts, swimlanes and agent flows: one line can hold many boxes and
 * arrows (`A[Order] --> B{Stock?} & C -->|no| D`), so they have their own
 * reader. Text and shape edits replace only the words in question; an edit
 * that needs an arrow of its own first writes that one line as several.
 */
import {
  freshId, indentOf, makeEdit, parseDiagram, partOf, plain, setField, setFlowReader, text, wordAt,
  type Doc, type Edit, type Part, type Quote, type Values,
} from "./mermaid-parts.ts";

/** Opening and closing marks of each shape, longest first. */
export const SHAPES: readonly (readonly [string, string, string])[] = [
  ["double-circle", "(((", ")))"], ["circle", "((", "))"], ["stadium", "([", "])"], ["cylinder", "[(", ")]"],
  ["subprocess", "[[", "]]"], ["hexagon", "{{", "}}"], ["lean-right", "[/", "/]"], ["trapezoid", "[/", "\\]"],
  ["lean-left", "[\\", "\\]"], ["trapezoid-top", "[\\", "/]"], ["flag", ">", "]"], ["rect", "[", "]"],
  ["round", "(", ")"], ["decision", "{", "}"],
];
/** The same shapes in the `@{ shape: … }` form. */
const LONG: Record<string, string> = { "double-circle": "dbl-circ", circle: "circle", stadium: "stadium", cylinder: "cyl", subprocess: "fr-rect",
  hexagon: "hex", "lean-right": "lean-r", trapezoid: "trap-b", "lean-left": "lean-l", "trapezoid-top": "trap-t", flag: "odd", rect: "rect",
  round: "rounded", decision: "diam" };
const SHORT: Record<string, string> = { ...Object.fromEntries(Object.entries(LONG).map(([a, b]) => [b, a])),
  diamond: "decision", question: "decision", process: "rect", event: "round", terminal: "stadium", database: "cylinder", db: "cylinder",
  subroutine: "subprocess", circ: "circle", hexagon: "hexagon", start: "circle" };

const ID = /^[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/u;
type Box = { id: string; start: number; end: number; shape: string; label?: string; labelSpan?: [number, number]; long?: Record<string, string>; whole: number };
type Arrow = { start: number; end: number; line: string; head: string; both: boolean; label: string; labelSpan?: [number, number]; from: string[]; to: string[] };
type Statement = { boxes: Box[][]; arrows: Arrow[] };

function readBox(line: string, at: number): Box | null {
  const id = ID.exec(line.slice(at))?.[0];
  if (!id) return null;
  let end = at + id.length;
  const box: Box = { id, start: at, end, shape: "rect", whole: end };
  if (line.startsWith("@{", end)) {
    const close = line.indexOf("}", end);
    if (close < 0) return null;
    const inner = line.slice(end + 2, close);
    box.long = {};
    for (const found of inner.matchAll(/([\w-]+)\s*:\s*("[^"]*"|[^,"]+)/g)) {
      const raw = found[2].trim();
      box.long[found[1]] = plain(raw);
      if (found[1] === "label") {
        const from = end + 2 + found.index + found[0].indexOf(raw, found[1].length);
        box.labelSpan = [from, from + raw.length];
        box.label = plain(raw);
      }
    }
    box.shape = SHORT[box.long.shape ?? "rect"] ?? box.long.shape;
    end = close + 1;
  } else {
    for (const [shape, open, close] of SHAPES) {
      if (!line.startsWith(open, end)) continue;
      const from = end + open.length;
      const quoted = /^\s*"/.exec(line.slice(from));
      const until = quoted ? line.indexOf('"', from + quoted[0].length) + 1 : from;
      const to = until || !quoted ? line.indexOf(close, until) : -1;
      if (to < 0 || (quoted && line.slice(until, to).trim())) continue;
      box.shape = shape;
      box.label = plain(line.slice(from, to));
      box.labelSpan = [from, to];
      end = to + close.length;
      break;
    }
  }
  box.end = end;
  box.whole = end + (/^:::[\w-]+/.exec(line.slice(end))?.[0].length ?? 0);
  return box;
}

function readArrow(line: string, at: number): Arrow | null {
  const rest = line.slice(at);
  const name = /^[\w-]+@(?=[<xo=~-])/.exec(rest)?.[0].length ?? 0;
  const from = at + name;
  const arrow = (length: number, body: string, tail: string, head: string): Arrow => ({
    start: at, end: from + length, line: body.startsWith("~") ? "hidden" : body.startsWith("=") ? "thick" : body.includes(".") ? "dotted" : "solid",
    head: head === ">" ? "arrow" : head === "x" ? "cross" : head === "o" ? "dot" : "none", both: tail !== "" && head !== "", label: "", from: [], to: [] });
  const whole = /^([<xo](?=[-=]))?(-{2,}(?=[>xo])|-{3,}|={2,}(?=[>xo])|={3,}|-\.+-|~{3,})([>xo])?/.exec(line.slice(from));
  let found: Arrow;
  if (whole) found = arrow(whole[0].length, whole[2], whole[1] ?? "", whole[3] ?? "");
  else {
    const open = /^([<xo](?=[-=]))?(--|==|-\.)(?![-.=])/.exec(line.slice(from));
    if (!open) return null;
    const body = line.slice(from + open[0].length);
    const quoted = /^\s*"[^"]*"/.exec(body)?.[0].length ?? 0;
    const close = (open[2] === "--" ? /\s*(-{2,}[>xo]|-{3,})/ : open[2] === "==" ? /\s*(={2,}[>xo]|={3,})/ : /\s*(\.+-[>xo]?)/).exec(body.slice(quoted));
    if (!close) return null;
    close.index += quoted;
    found = arrow(open[0].length + close.index + close[0].length, open[2], open[1] ?? "", /[>xo]$/.exec(close[1])?.[0] ?? "");
    const gap = indentOf(body).length;
    found.label = plain(body.slice(gap, close.index));
    found.labelSpan = [from + open[0].length + gap, from + open[0].length + close.index];
  }
  const label = /^\s*\|((?:"[^"]*"|[^|"])*)\|/.exec(line.slice(found.end));
  if (label) {
    const start = found.end + label[0].indexOf("|") + 1;
    found.label = plain(label[1]);
    found.labelSpan = [start, start + label[1].length];
    found.end += label[0].length;
  }
  return found;
}

function readStatement(line: string, at: number): { statement: Statement; end: number } | null {
  const statement: Statement = { boxes: [[]], arrows: [] };
  const space = () => { at += indentOf(line.slice(at)).length; };
  for (;;) {
    space();
    const box = readBox(line, at);
    if (!box) return null;
    statement.boxes.at(-1)!.push(box);
    at = box.whole;
    const end = at;
    space();
    if (line[at] === "&") { at += 1; continue; }
    const arrow = at < line.length && line[at] !== ";" ? readArrow(line, at) : null;
    if (!arrow) {
      if (at < line.length && line[at] !== ";") return null;
      statement.arrows.forEach((item, index) => {
        item.from = statement.boxes[index].map((one) => one.id);
        item.to = statement.boxes[index + 1].map((one) => one.id);
      });
      return { statement, end };
    }
    statement.arrows.push(arrow);
    statement.boxes.push([]);
    at = arrow.end;
  }
}

function readLine(line: string): { statement: Statement; start: number; end: number }[] | null {
  const out: { statement: Statement; start: number; end: number }[] = [];
  let at = indentOf(line).length;
  while (at < line.trimEnd().length) {
    const found = readStatement(line, at);
    if (!found) return null;
    out.push({ statement: found.statement, start: at, end: found.end });
    at = found.end;
    const gap = /^[\s;]*/.exec(line.slice(at))![0].length;
    at += gap;
  }
  return out;
}

const DIRECTIVE = /^(style|classDef|linkStyle|click|class|direction|href|accTitle|accDescr)\b/;
const GROUP = /^subgraph\b\s*(.*?)\s*;?$/s;

function read(doc: Doc): void {
  const open: Part[] = [];
  const boxes = new Map<string, { part: Part; box: Box; written: boolean }>();
  const arrows: Part[] = [];
  const groups = new Set<string>();
  for (let line = doc.headLine + 1; line < doc.lines.length; line += 1) {
    const raw = doc.lines[line];
    const value = raw.trim();
    const start = indentOf(raw).length;
    if (!value || value.startsWith("%%")) continue;
    if (/^end\s*;?$/.test(value)) { const top = open.pop(); if (top) top.last = line; else doc.opaque.push(line); continue; }
    const group = GROUP.exec(value);
    if (group) {
      const body = group[1];
      const from = start + value.indexOf(body, 8);
      const box = /^\S+\s*\[/.test(body) ? readBox(body.replace(/^(\S+?)(\s+)\[/, (_, id: string, gap: string) => `${id}[${" ".repeat(gap.length)}`), 0) : null;
      const id = box?.id ?? plain(body);
      // `subgraph one [Title]`: the title sits where it is written, one space or not.
      const label = box?.labelSpan && body.lastIndexOf("]") > 0 ? [body.indexOf("[") + 1, body.lastIndexOf("]")] : [0, body.length];
      const part: Part = { key: `${line}:${start}`, kind: "group", line, start, end: start + value.replace(/\s*;$/, "").length, last: line, depth: open.length,
        parent: open.at(-1)?.key ?? null, id, values: { id, label: box?.label ?? plain(body) }, spans: { label: [from + label[0], from + label[1]] } };
      doc.parts.push(part);
      groups.add(id);
      if (box) doc.mentions.push({ id, line, start: from, end: from + id.length });
      open.push(part);
      continue;
    }
    const directive = DIRECTIVE.exec(value) ? /^(style|click|class)\s+(\S+)/.exec(value) : null;
    if (DIRECTIVE.test(value)) {
      if (directive) {
        let at = start + value.indexOf(directive[2], directive[1].length);
        for (const id of directive[2].split(",")) { doc.mentions.push({ id, line, start: at, end: at + id.length }); at += id.length + 1; }
      }
      if (!/^(classDef|class|linkStyle|style|direction)\b/.test(value)) doc.opaque.push(line);
      continue;
    }
    const statements = readLine(raw);
    if (!statements) { doc.opaque.push(line); continue; }
    for (const { statement } of statements) {
      statement.boxes.forEach((row, index) => {
        for (const box of row) {
          doc.mentions.push({ id: box.id, line, start: box.start, end: box.start + box.id.length });
          const written = box.end > box.start + box.id.length;
          const known = boxes.get(box.id);
          const make = (): Part => ({ key: `${line}:${box.start}`, kind: "box", line, start: box.start, end: box.end, last: line, depth: open.length,
            parent: known?.part.parent ?? open.at(-1)?.key ?? null, id: box.id,
            values: { id: box.id, label: box.label ?? box.id, shape: box.shape, ...(box.long ? { long: JSON.stringify(box.long) } : {}) },
            spans: box.labelSpan ? { label: box.labelSpan } : {} });
          if (!known) boxes.set(box.id, { part: make(), box, written });
          else {
            const parent = known.part.parent ?? open.at(-1)?.key ?? null;
            if (written && !known.written) boxes.set(box.id, { part: { ...make(), parent }, box, written });
            else known.part.parent = parent;
          }
        }
        const arrow = statement.arrows[index];
        if (arrow) for (const from of arrow.from) for (const to of arrow.to) {
          arrows.push({ key: `${line}:${arrow.start}:${from}:${to}`, kind: "arrow", line, start: arrow.start, end: arrow.end, last: line, depth: 0, parent: null,
            values: { from, to, label: arrow.label, line: arrow.line, head: arrow.both ? `both-${arrow.head}` : arrow.head },
            spans: arrow.labelSpan ? { label: arrow.labelSpan } : {} });
        }
      });
    }
  }
  for (const id of groups) boxes.delete(id);
  doc.parts.push(...[...boxes.values()].map((item) => ({ ...item.part, depth: item.part.parent ? (partOf(doc, item.part.parent)?.depth ?? 0) + 1 : 0 })), ...arrows);
}
setFlowReader(read);

export function writeBox(values: Values, q: Quote): string {
  const id = text(values.id);
  const label = text(values.label);
  const shape = text(values.shape) || "rect";
  const marks = SHAPES.find((item) => item[0] === shape);
  if (values.long || !marks) {
    const more = values.long ? JSON.parse(text(values.long)) as Record<string, string> : {};
    const all = { ...more, shape: LONG[shape] ?? shape, label };
    return `${id}@{ ${Object.entries(all).map(([key, value]) => `${key}: ${key === "shape" ? value : q(value, "quoted")}`).join(", ")} }`;
  }
  return `${id}${marks[1]}${q(label)}${marks[2]}`;
}

export function writeArrow(values: Values, q: Quote): string {
  const head = text(values.head) || "arrow";
  const both = head.startsWith("both-");
  const end = { arrow: ">", cross: "x", dot: "o", none: "" }[head.replace("both-", "")] ?? ">";
  const line = text(values.line);
  const tail = both ? (end === ">" ? "<" : end) : "";
  const body = line === "hidden" ? "~~~" : line === "thick" ? (end ? "==" : "===") : line === "dotted" ? "-.-" : end ? "--" : "---";
  const label = text(values.label);
  return `${tail}${body}${line === "hidden" ? "" : end}${label && line !== "hidden" ? `|${q(label)}|` : ""}`;
}

const INDENT = "  ";
/** A line being edited, with the arrows it holds by their old numbers. */
type Row = { text: string; arrows: number[] };

/** Every line, those that need it written as one arrow each. */
function rows(doc: Doc, split: (line: number) => boolean): Row[] {
  let count = 0;
  const numbers = new Map<number, number[]>();
  for (const part of doc.parts) if (part.kind === "arrow") numbers.set(part.line, [...(numbers.get(part.line) ?? []), count++]);
  return doc.lines.flatMap((line, at): Row[] => {
    const arrows = numbers.get(at) ?? [];
    const statements = arrows.length && split(at) ? readLine(line) : null;
    if (!statements) return [{ text: line, arrows }];
    const indent = indentOf(line);
    const seen = new Set<string>();
    const out: Row[] = [];
    let next = 0;
    for (const { statement } of statements) {
      const word = (box: Box) => {
        // The words that say what a box is go with its first mention.
        const bare = seen.has(box.id) && box.whole === box.start + box.id.length;
        seen.add(box.id);
        return bare ? box.id : line.slice(box.start, box.whole);
      };
      if (!statement.arrows.length) for (const box of statement.boxes[0]) out.push({ text: indent + word(box), arrows: [] });
      statement.arrows.forEach((arrow, index) => {
        for (const from of statement.boxes[index]) for (const to of statement.boxes[index + 1]) {
          const first = !seen.has(from.id) ? word(from) : from.id;
          const last = !seen.has(to.id) ? word(to) : to.id;
          out.push({ text: `${indent}${first} ${line.slice(arrow.start, arrow.end)} ${last}`, arrows: [arrows[next++]] });
        }
      });
    }
    return out;
  });
}

/** The text again, with `linkStyle` numbers following their arrows. */
function join(all: Row[]): string {
  const order = new Map<number, number>();
  let count = 0;
  for (const row of all) for (const arrow of row.arrows) order.set(arrow, count++);
  const changed = [...order].some(([before, after]) => before !== after);
  return all.flatMap((row) => {
    const style = /^(\s*linkStyle\s+)([\d,\s]+?)(\s+\S.*)$/.exec(row.text);
    if (!style) return [row.text];
    const old = style[2].split(",").map((item) => Number(item.trim()));
    if (!changed && old.every((item) => order.has(item))) return [row.text];
    const kept = old.filter((item) => order.has(item)).map((item) => order.get(item));
    return kept.length ? [`${style[1]}${kept.join(",")}${style[3]}`] : [];
  }).join("\n");
}

const boxesOf = (row: string): Box[] => readLine(row)?.flatMap((item) => item.statement.boxes.flat()) ?? [];

/** Text that no rule reads names this box, so its name cannot change there. */
export function namedInText(doc: Doc, id: string): boolean {
  return doc.opaque.some((line) => wordAt(doc.lines[line], id) >= 0 && !doc.mentions.some((item) => item.line === line && item.id === id));
}

/** Takes a box out of a set of rows; what stays keeps every other box it mentions. */
function without(doc: Doc, all: Row[], id: string, moved: Row[] | null): { rows: Row[]; def: string } {
  let def = "";
  const out: Row[] = [];
  const known = new Set(all.flatMap((row) => boxesOf(row.text).filter((box) => box.id !== id && !boxesOf(row.text).some((one) => one.id === id)).map((box) => box.id)));
  // A box can be in its group only because an arrow there mentions it.
  const alone = new Set(all.map((row) => boxesOf(row.text)).filter((boxes) => boxes.length === 1).map((boxes) => boxes[0].id));
  for (const part of doc.parts) if (part.kind === "box" && part.parent && !alone.has(part.id!)) known.delete(part.id!);
  for (const row of all) {
    const boxes = boxesOf(row.text);
    const own = boxes.find((box) => box.id === id);
    if (!own) { out.push(row); continue; }
    const word = row.text.slice(own.start, own.whole);
    if (word.length > def.length) def = word;
    const other = boxes.find((box) => box.id !== id);
    if (other && (other.whole > other.start + other.id.length || !known.has(other.id))) {
      known.add(other.id);
      out.push({ text: indentOf(row.text) + row.text.slice(other.start, other.whole), arrows: [] });
    }
    if (moved && row.arrows.length) {
      const [from, to] = [boxes[0], boxes.at(-1)!];
      moved.push({ text: `${INDENT}${from.id}${row.text.slice(from.whole, to.start)}${to.id}`, arrows: row.arrows });
    }
  }
  return { rows: out, def: def || id };
}


function removeBox(doc: Doc, part: Part): string {
  const id = part.id!;
  const lines = new Set(doc.mentions.filter((item) => item.id === id).map((item) => item.line));
  const all = rows(doc, (line) => lines.has(line)).flatMap((row): Row[] => {
    const directive = /^(\s*(?:style|click|class)\s+)(\S+)(.*)$/.exec(row.text);
    if (!directive || !directive[2].split(",").includes(id)) return [row];
    const left = directive[2].split(",").filter((item) => item !== id);
    return left.length ? [{ ...row, text: directive[1] + left.join(",") + directive[3] }] : [];
  });
  return join(without(doc, all, id, null).rows);
}

/** The arrow alone on its line, and the same diagram around it. */
function alone(doc: Doc, part: Part): { all: Row[]; at: number } {
  const number = doc.parts.filter((item) => item.kind === "arrow").indexOf(part);
  const all = rows(doc, (line) => line === part.line);
  return { all, at: all.findIndex((row) => row.arrows.includes(number)) };
}

function removeArrow(doc: Doc, part: Part): string {
  const { all, at } = alone(doc, part);
  const others = new Set(all.flatMap((row, index) => (index === at ? [] : boxesOf(row.text).map((box) => box.id))));
  // A box is in its group for good once it has a line of its own there.
  const own = new Set(all.filter((_, index) => index !== at).map((row) => boxesOf(row.text)).filter((boxes) => boxes.length === 1).map((boxes) => boxes[0].id));
  const seen = new Set<string>();
  const keep = boxesOf(all[at].text).filter((box) => (box.whole > box.start + box.id.length || !others.has(box.id) || (!own.has(box.id) && doc.parts.find((item) => item.id === box.id)?.parent)) && !seen.has(box.id) && seen.add(box.id));
  const indent = indentOf(all[at].text);
  const next = all[at + 1];
  // `A --> B[Two] --> C`: the words of B move on to the arrow that is left.
  const rest = keep.filter((box) => {
    const bare = next?.arrows.length ? boxesOf(next.text).find((one) => one.id === box.id && one.whole === one.start + one.id.length) : undefined;
    if (!bare) return true;
    next.text = next.text.slice(0, bare.start) + all[at].text.slice(box.start, box.whole) + next.text.slice(bare.whole);
    return false;
  });
  all.splice(at, 1, ...rest.map((box) => ({ text: indent + all[at].text.slice(box.start, box.whole), arrows: [] })));
  return join(all);
}

function moveBox(doc: Doc, part: Part, to: string): string {
  const id = part.id!;
  const target = doc.parts.find((item) => item.kind === "group" && item.id === to);
  // Marks for the ends of the groups, found again after the lines have moved.
  const inside = doc.parts.filter((item) => item.kind === "group" && doc.mentions.some((mention) => mention.id === id && mention.line > item.line && mention.line < item.last));
  const lines = new Set(doc.mentions.filter((item) => item.id === id && inside.some((group) => item.line > group.line && item.line < group.last)).map((item) => item.line));
  const outer = inside.find((group) => group.parent === null);
  const moved: Row[] = [];
  const result: Row[] = [];
  let def = "";
  let ownDef = "";
  const place = () => result.push({ text: `${target ? `${indentOf(doc.lines[target.line])}  ` : "  "}${def || id}`, arrows: [] });
  const all = rows(doc, (line) => lines.has(line));
  // Lines keep their order, so the group's own lines are found by counting.
  const groups = doc.lines.map((_, line) => rows({ ...doc, lines: [doc.lines[line]], parts: doc.parts.filter((item) => item.kind === "arrow" && item.line === line).map((item) => ({ ...item, line: 0 })) }, () => lines.has(line)).length);
  let row = 0;
  const pieces = groups.map((count) => all.slice(row, row += count));
  const touched = [...lines].flatMap((line) => pieces[line]);
  const cut = without(doc, touched, id, moved);
  def = cut.def;
  // Words written outside the group stay there; the group then needs only the name.
  ownDef = doc.mentions.some((item) => item.id === id && !lines.has(item.line) && boxesOf(doc.lines[item.line]).some((box) => box.id === id && box.whole > box.start + id.length)) ? id : def;
  def = ownDef;
  // A line with nothing but this box goes along whole.
  const alone = !target ? undefined : doc.mentions.find((item) => {
    const line = doc.lines[item.line];
    const [box, ...others] = item.id === id && !lines.has(item.line) ? boxesOf(line) : [];
    return box !== undefined && !others.length && line.slice(0, box.start).trim() === "" && /^\s*;?\s*$/.test(line.slice(box.whole));
  })?.line;
  if (alone !== undefined) {
    const [box] = boxesOf(doc.lines[alone]);
    def = doc.lines[alone].slice(box.start, box.whole);
  }
  const stays = new Set(cut.rows);
  const rest = cut.rows.filter((item) => !touched.includes(item));
  doc.lines.forEach((_, line) => {
    if (target && line === target.last) place();
    if (line === alone) return;
    for (const item of pieces[line]) if (!lines.has(line) || stays.has(item)) result.push(item);
    if (lines.has(line)) {
      const own = boxesOf(pieces[line].map((item) => item.text.trim()).join(";")).map((box) => box.id);
      for (const item of rest.splice(0).filter((one) => own.includes(boxesOf(one.text)[0].id) || (rest.push(one), false))) result.push(item);
    }
    if (outer && line === outer.last) {
      if (!target) place();
      result.push(...moved);
    }
  });
  return join(result);
}

const one = (value: string, focus: string | null): Edit => ({ texts: [value], focus });
const again = (doc: Doc, value: string) => parseDiagram(value, [doc.kind!]);

export function setFlowField(doc: Doc, part: Part, name: string, value: string): Edit {
  if (part.kind === "box" && name === "group") {
    const next = moveBox(doc, part, value);
    return one(next, again(doc, next).parts.find((item) => item.kind === "box" && item.id === part.id)?.key ?? null);
  }
  if (part.kind === "arrow" && !(name === "label" && part.spans.label && value)) {
    const many = doc.parts.some((item) => item !== part && item.kind === "arrow" && item.line === part.line);
    const { all, at } = alone(doc, part);
    const row = many || name === "from" || name === "to" ? all : doc.lines.map((line) => ({ text: line, arrows: [] }));
    const index = row === all ? at : part.line;
    const parsed = again(doc, [doc.lines[doc.headLine], row[index].text].join("\n"));
    const own = parsed.parts.find((item) => item.kind === "arrow")!;
    // Written in two steps: the bundler drops a computed key from the one-step form here.
    const values: Values = { ...part.values };
    values[name] = value;
    return makeEdit(`${index}:${own.start}:${values.from}:${values.to}`, (q) => {
      const next = [...row];
      let line = row[index].text;
      if (name === "from" || name === "to") {
        const boxes = boxesOf(line);
        const box = name === "from" ? boxes[0] : boxes.at(-1)!;
        const extra = box.whole > box.start + box.id.length || !row.some((item, other) => other !== index && boxesOf(item.text).some((one) => one.id === box.id))
          ? [{ text: indentOf(line) + line.slice(box.start, box.whole), arrows: [] as number[] }] : [];
        line = line.slice(0, box.start) + value + line.slice(box.whole);
        next.splice(index, 1, { ...row[index], text: line }, ...extra);
      } else next[index] = { ...row[index], text: line.slice(0, own.start) + writeArrow(values, q) + line.slice(own.end) };
      return row === all ? join(next) : next.map((item) => item.text).join("\n");
    });
  }
  if (part.kind === "group" && name === "label") {
    // `subgraph Title` names itself by its title; arrows can point at that name.
    const pointed = doc.mentions.some((item) => item.id === part.id && item.line !== part.line);
    const own = doc.mentions.some((item) => item.id === part.id && item.line === part.line);
    if (!own) return makeEdit(part.key, (q) => {
      const lines = [...doc.lines];
      const id = pointed || !/\s/.test(part.id!) ? (/^[\p{L}\p{N}_-]+$/u.test(part.id!) ? part.id! : null) : freshId(doc, "g");
      if (id === null) return null;
      lines[part.line] = `${lines[part.line].slice(0, part.start)}subgraph ${id}[${q(value)}]`;
      return lines.join("\n");
    });
  }
  return setField(doc, part, name, value);
}

export function removeFlow(doc: Doc, part: Part, keep = false): Edit {
  if (part.kind === "box") return one(removeBox(doc, part), null);
  if (part.kind === "arrow") return one(removeArrow(doc, part), null);
  if (keep || !part.id) {
    // Only the frame goes; arrows to the frame go with it.
    let next = doc;
    for (;;) {
      const arrow = next.parts.find((item) => item.kind === "arrow" && (item.values.from === part.id || item.values.to === part.id));
      if (!arrow) break;
      next = again(doc, removeArrow(next, arrow));
    }
    const group = next.parts.find((item) => item.kind === "group" && item.id === part.id)!;
    // The bare name an arrow leaves behind would be a new box.
    const lines = next.lines.filter((line, at) => at !== group.line && at !== group.last && line.trim() !== part.id
      && !new RegExp(`^\\s*(style|class)\\s+${part.id!.replace(/\W/g, "\\$&")}\\s`).test(line));
    return one(lines.join("\n"), null);
  }
  // With everything in it: each box, then the frame.
  let next = doc;
  for (;;) {
    const group = next.parts.find((item) => item.kind === "group" && item.id === part.id)!;
    const box = next.parts.find((item) => item.kind === "box" && inGroup(next, item, group));
    if (!box) {
      const inner = next.parts.find((item) => item.kind === "group" && item.parent === group.key);
      if (!inner) return removeFlow(next, group, true);
      next = again(doc, removeFlow(next, inner, true).texts[0]);
      continue;
    }
    next = again(doc, removeBox(next, box));
  }
}
function inGroup(doc: Doc, part: Part, group: Part): boolean {
  for (let at = partOf(doc, part.parent); at; at = partOf(doc, at.parent)) if (at === group) return true;
  return false;
}

/** A new box, alone or at the end of an arrow from `from`. */
export function addBox(doc: Doc, options: { from?: Part | null; group?: Part | null; label: string }): Edit {
  const id = freshId(doc, "n");
  return makeEdit(null, (q) => {
    const word = writeBox({ id, label: options.label, shape: "rect" }, q);
    const lines = [...doc.lines];
    let end = lines.length;
    while (end > 0 && !lines[end - 1].trim()) end -= 1;
    const group = options.group ?? partOf(doc, options.from?.parent ?? null);
    const at = group && group.last > group.line ? group.last : end;
    const indent = group ? `${indentOf(lines[group.line])}  ` : "  ";
    if (!options.from) lines.splice(at, 0, indent + word);
    else {
      if (group) { lines.splice(at, 0, indent + word); end += 1; }
      // At the end, so no arrow changes its number.
      lines.splice(end, 0, `  ${options.from.id} --> ${group ? id : word}`);
    }
    return lines.join("\n");
  });
}
