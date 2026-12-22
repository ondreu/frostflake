/**
 * The parts of a Mermaid diagram and the edits on them, for every diagram
 * type. A diagram stays text: each part (a box, a message, a slice) knows
 * where it is written, and an edit replaces only that place. A line that no
 * rule reads is kept as it is and listed as text. No React, no host, no I/O.
 *
 * An edit gives a list of texts to try, plainest first: the same words can
 * need quotes or entities in one diagram type and not in another. The editor
 * takes the first one that reads back as meant and still draws.
 */

export type Values = Record<string, string | string[]>;
/** Encodes user text for the source: `quoted` always gets quotes, `raw` never. */
export type Quote = (text: string, mode?: "bare" | "quoted" | "raw") => string;

export type Field = {
  name: string;
  /** What the form calls it, in plain English. */
  label: string;
  type: "text" | "number" | "range" | "choice" | "toggle" | "ref" | "list" | "date";
  options?: readonly (readonly [string, string])[];
  /** The kinds of part a `ref` can point at. */
  refs?: readonly string[];
  /** A `ref` that can be empty; also a text that may be left out. */
  optional?: boolean;
  /** Shown under More. */
  more?: boolean;
  mode?: "bare" | "quoted" | "raw";
  hint?: string;
  /** For `list`: the text of one item, and how a changed item is written. */
  item?: { read: (raw: string) => string; write: (text: string, index: number, old: string | undefined, q: Quote) => string };
  separator?: string;
  numeric?: boolean;
  /** For `list`: a caption for each value, such as the month above a bar. */
  captions?: (doc: Doc) => string[];
  /** For a `list` of names of other parts. */
  max?: number;
};

export type Rule = {
  kind: string;
  /** What one of these is called: "Box", "Message". */
  name: string;
  re: RegExp;
  fields: readonly Field[];
  write: (values: Values, q: Quote) => string;
  /** Values the pattern's groups do not give directly. */
  read?: (groups: Record<string, string | undefined>) => Values;
  /** The field other parts use to point at this one. */
  id?: string;
  /** The line opens a block that the diagram's `close` ends. */
  opens?: (groups: Record<string, string | undefined>) => boolean;
  /** Everything up to the next section belongs to it. */
  section?: boolean;
  /** Several on one line. */
  many?: boolean;
  /** Where it may stand: kinds of parent, "" for the top. Anywhere when left out. */
  inside?: readonly string[];
  /** At most one in a diagram; edited with the whole diagram. */
  single?: boolean;
  /** Values of a new one; no Add button without it. */
  add?: (doc: Doc, parent: Part | null) => Values | null;
  /** Kinds "Add inside" offers. A section that holds only these goes with them. */
  holds?: readonly string[];
  /** Not in the list of parts. */
  hidden?: boolean;
  show?: (values: Values, nameOf: (id: string) => string) => string;
  icon?: string;
  /** Its place in the picture: the picture's `data-id`, or the nth id that matches a pattern. */
  mark?: (values: Values, part: Part, doc: Doc) => string | { stem: RegExp; among: (other: Part) => boolean } | null;
  /** What else changes with a field: a task has a date or follows another, not both. */
  settle?: (values: Values, changed: string) => Values;
  /** Names are looked for after this mark when the pattern does not hold them on their own. */
  namesAfter?: string;
  /** The values that are left when the part an optional reference points at is deleted. */
  orphan?: (values: Values, gone: Values) => Values;
  /** Its order carries no meaning, or moving it is not one line. */
  fixed?: boolean;
};

export type Part = {
  key: string;
  kind: string;
  /** -1 for a part the text only mentions. */
  line: number;
  start: number;
  end: number;
  /** The last line of its block. */
  last: number;
  depth: number;
  parent: string | null;
  values: Values;
  spans: Record<string, [number, number]>;
  id?: string;
};

export type Mention = { id: string; line: number; start: number; end: number };

export type Kind = {
  id: string;
  name: string;
  about: string;
  group: string;
  /** First words of the diagram that mean this type. */
  words: readonly string[];
  /** The text a new diagram starts with. */
  template: string;
  head?: Rule;
  rules: readonly Rule[];
  /** How blocks nest: closed by a line, or by indentation. */
  nesting?: "block" | "indent";
  close?: RegExp;
  closeText?: string;
  /** A connection between two parts: dragging from one to another adds it. */
  link?: { kinds: readonly string[]; make: string; values: (from: string, to: string, doc: Doc) => Values; next?: string };
  /** Parts named in order of appearance; naming one declares the ones before it. */
  ordered?: boolean;
  /** What dragging a part of the picture onto another does; `connect` when it has connections. */
  drag?: "connect" | "move";
  /** Kinds that stand in one row, so one can be dropped among the others. */
  rows?: readonly (readonly string[])[];
  /** Its own reader, when lines hold more than one thing (flowcharts). */
  flow?: boolean;
  indent?: string;
};

export type Doc = {
  text: string;
  /** A text in quotes can hold line breaks; its lines stand together as one here. */
  lines: string[];
  kind: Kind | null;
  /** The first word of the diagram. */
  word: string;
  headLine: number;
  head: Part | null;
  parts: Part[];
  /** Lines no rule reads. */
  opaque: number[];
  mentions: Mention[];
};

export type Edit = { texts: string[]; focus: string | null };

export const text = (value: string | string[] | undefined): string => (Array.isArray(value) ? value.join(", ") : value ?? "");
export const list = (value: string | string[] | undefined): string[] => (Array.isArray(value) ? value : value ? [value] : []);

/** User text back from its written form. */
export function plain(raw: string): string {
  const value = raw.trim();
  const inner = value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  return inner.replace(/^`(.*)`$/s, "$1").replace(/#quot;/g, '"').replace(/#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

const LEVELS = 4;
/** How text is written, from the plainest way to the safest. */
export function quoting(level: number): Quote {
  const entities = (value: string) => value.replace(/["#;|:,[\]{}()<>\\]/g, (mark) => `#${mark.codePointAt(0)};`);
  const quotes = (value: string) => `"${value.replace(/"/g, "#quot;")}"`;
  return (value, mode = "bare") => {
    if (mode === "raw") return value;
    if (mode === "quoted") return level < 2 ? quotes(value) : `"${entities(value)}"`;
    const safe = value !== "" && !/["#;|[\]{}()<>\\@\n]/.test(value);
    return level === 0 ? (safe ? value : quotes(value)) : level === 1 ? quotes(value) : level === 2 ? entities(value) : `"${entities(value)}"`;
  };
}

/** Splits at a separator, not inside quotes or brackets. */
export function splitList(raw: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const mark = raw[i];
    if (mark === '"') quoted = !quoted;
    else if (!quoted && "[({".includes(mark)) depth += 1;
    else if (!quoted && "])}".includes(mark)) depth -= 1;
    else if (!quoted && depth <= 0 && mark === separator) { out.push(raw.slice(start, i)); start = i + 1; }
  }
  out.push(raw.slice(start));
  return out.map((item) => item.trim()).filter((item, index, all) => item !== "" || all.length > 1 && index < all.length - 1);
}

export function ruleOf(doc: Doc, kind: string): Rule | undefined {
  return kind === "head" ? doc.kind?.head : doc.kind?.rules.find((rule) => rule.kind === kind);
}
export const partOf = (doc: Doc, key: string | null): Part | undefined =>
  key === null ? undefined : key === "head" ? doc.head ?? undefined : doc.parts.find((part) => part.key === key);
export const childrenOf = (doc: Doc, key: string | null): Part[] => doc.parts.filter((part) => part.parent === key);
export const indentOf = (line: string): string => /^\s*/.exec(line)![0];
const width = (line: string): number => indentOf(line).replace(/\t/g, "    ").length;

/** The name a person knows a part by. */
export function nameOf(doc: Doc, id: string): string {
  const part = doc.parts.find((item) => item.id === id);
  return text(part?.values.label) || id;
}
export function title(doc: Doc, part: Part): string {
  const rule = ruleOf(doc, part.kind);
  const shown = rule?.show?.(part.values, (id) => nameOf(doc, id))
    ?? text(part.values.label || part.values.text || part.values[rule?.fields[0]?.name ?? ""]);
  return shown || part.id || "";
}

/** The line where the diagram's type is written: after front matter, comments and blank lines. */
export function headerLine(lines: readonly string[]): number {
  let at = 0;
  while (at < lines.length && !lines[at].trim()) at += 1;
  if (lines[at]?.trim() === "---") {
    at += 1;
    while (at < lines.length && lines[at].trim() !== "---") at += 1;
    at += 1;
  }
  while (at < lines.length && (!lines[at].trim() || lines[at].trim().startsWith("%%"))) at += 1;
  return at < lines.length ? at : -1;
}

/** The types, besides flowcharts, where a text in quotes can hold line breaks. In the others a quote is a mark like any other. */
const LONG_TEXTS = new Set(["mindmap", "kanban", "block", "class", "state", "pie", "requirement", "c4", "architecture", "treemap", "venn", "quadrant"]);

/** How many of the lines that follow `row` belong to a text that is still open at its end. */
function textGoesOn(row: string, rest: readonly string[], kind: Kind): number {
  const count = (found: string) => found.split("\n").length;
  const opens = kind.flow || kind.id === "requirement" ? /(?:^|[[({|>/\\,:]|--|==|-\.|\bsubgraph)\s*$/ : /(?:^|[[({|>/\\,]|\bstate)\s*$/;
  let bare = "";
  for (let at = 0; at < row.length; at += 1) {
    if (row[at] !== '"' || !opens.test(bare)) { bare += row[at]; continue; }
    const close = row.indexOf('"', at + 1);
    if (close < 0) {
      const after = rest.join("\n");
      const end = after.indexOf('"');
      return end < 0 ? 0 : count(after.slice(0, end));
    }
    bare += "x".repeat(close + 1 - at);
    at = close;
  }
  // `A[One⏎two]`: a flowchart takes line breaks in a shape without quotes too.
  if (!kind.flow || !/[\p{L}\p{N}_-][[({]+[^[\](){}"|]*$/u.test(bare)) return 0;
  const end = /^[^[\](){}"|]*[\])}]/.exec(rest.join("\n"));
  return end ? count(end[0]) : 0;
}

/** The lines of a diagram, with those that hold one text together. */
function joinTexts(lines: string[], from: number, kind: Kind): string[] {
  if (!kind.flow && !LONG_TEXTS.has(kind.id)) return lines;
  const out = lines.slice(0, from);
  for (let at = from; at < lines.length; at += 1) {
    let row = lines[at];
    if (!row.trim().startsWith("%%")) for (let more; (more = textGoesOn(row, lines.slice(at + 1), kind)); at += more) {
      row = [row, ...lines.slice(at + 1, at + 1 + more)].join("\n");
    }
    out.push(row);
  }
  return out;
}

/** A rule's pattern for this text; a text can hold line breaks. */
const patternOf = (rule: Rule, slice: string, flags = "") => new RegExp(rule.re.source, [...new Set(rule.re.flags + flags + (slice.includes("\n") ? "s" : ""))].join(""));

/** Reads one part out of `slice`, which starts at column `offset`. */
export function match(rule: Rule, slice: string, offset: number): Pick<Part, "values" | "spans" | "id"> | null {
  const found = patternOf(rule, slice, "d").exec(slice) as RegExpExecArray & {
    indices?: { groups?: Record<string, [number, number] | undefined> } } | null;
  if (!found) return null;
  const groups = found.groups ?? {};
  const values: Values = {};
  const spans: Part["spans"] = {};
  for (const [name, raw] of Object.entries(groups)) {
    if (raw === undefined) continue;
    const field = rule.fields.find((item) => item.name === name);
    values[name] = field?.type === "list"
      ? splitList(raw, field.separator ?? ",").map((item) => (field.item ? field.item.read(item) : plain(item)))
      : plain(raw);
    const span = found.indices?.groups?.[name];
    if (span) spans[name] = [span[0] + offset, span[1] + offset];
  }
  if (spans.id2 && !spans.id) spans.id = spans.id2;
  for (const [name, value] of Object.entries(rule.read?.(groups) ?? {})) {
    // A value worked out from the words has no place of its own to write to.
    if (name !== "id" && text(value) !== text(values[name])) delete spans[name];
    values[name] = value;
  }
  return { values, spans, id: rule.id ? text(values[rule.id]) || undefined : undefined };
}

/** Lets a diagram type read its own lines; set by the flowchart reader. */
type FlowReader = (doc: Doc) => void;
let readFlow: FlowReader | null = null;
export const setFlowReader = (reader: FlowReader): void => { readFlow = reader; };

export function parseDiagram(source: string, kinds: readonly Kind[]): Doc {
  const body = source.replace(/\r\n?/g, "\n");
  const written = body.split("\n");
  const headLine = headerLine(written);
  const word = /^[^\s;:{]+/.exec(written[headLine]?.trim() ?? "")?.[0] ?? "";
  const kind = kinds.find((item) => item.words.includes(word)) ?? null;
  const lines = kind ? joinTexts(written, headLine + 1, kind) : written;
  const doc: Doc = { text: body, lines, kind, word, headLine, head: null, parts: [], opaque: [], mentions: [] };
  if (!kind) return doc;
  if (kind.head) {
    const start = indentOf(lines[headLine]).length;
    const found = match(kind.head, lines[headLine].trim(), start);
    if (found) doc.head = { key: "head", kind: "head", line: headLine, start, end: lines[headLine].trimEnd().length, last: headLine, depth: 0, parent: null, ...found };
  }
  if (kind.flow) { readFlow?.(doc); return doc; }
  readLines(doc, kind);
  mention(doc, kind);
  return doc;
}

function readLines(doc: Doc, kind: Kind): void {
  const { lines, parts } = doc;
  /** Open blocks (or, by indentation, the parents of the next line). */
  const open: { part: Part | null; width: number }[] = [];
  let section: Part | null = null;
  let hidden: RegExp | null = null;
  for (let line = doc.headLine + 1; line < lines.length; line += 1) {
    const value = lines[line].trim();
    const start = indentOf(lines[line]).length;
    if (hidden) {
      doc.opaque.push(line);
      if (hidden.test(value)) hidden = null;
      continue;
    }
    if (!value || value.startsWith("%%")) continue;
    if (kind.nesting === "block" && kind.close?.test(value) && open.length) {
      const top = open.pop()!;
      if (top.part) top.part.last = line;
      else doc.opaque.push(line);
      continue;
    }
    if (open.some((item) => !item.part)) {
      // Inside a block no rule reads.
      doc.opaque.push(line);
      if (value.endsWith("{")) open.push({ part: null, width: 0 });
      continue;
    }
    if (kind.nesting === "indent") while (open.length && open.at(-1)!.width >= width(lines[line])) open.pop();
    const parent: Part | null = open.at(-1)?.part ?? section;
    const allowed = (rule: Rule) => !rule.inside || rule.inside.includes(parent && (parent !== section || !rule.section) ? parent.kind : "");
    let known = false;
    let at = start;
    let rest = value;
    while (rest) {
      let next: Part | null = null;
      for (const rule of kind.rules) {
        if (!allowed(rule) || (at > start && !rule.many)) continue;
        const found = match(rule, rest, at);
        if (!found) continue;
        const size = rule.many ? patternOf(rule, rest).exec(rest)![0].trimEnd().length : rest.length;
        const holder: Part | null = rule.section ? open.at(-1)?.part ?? null : parent;
        next = { key: `${line}:${at}`, kind: rule.kind, line, start: at, end: at + size, last: line,
          depth: holder ? holder.depth + 1 : 0, parent: holder?.key ?? null, ...found };
        const groups = patternOf(rule, rest).exec(rest)!.groups ?? {};
        if (rule.section) section = next;
        if (kind.nesting === "indent") open.push({ part: next, width: width(lines[line]) });
        else if (rule.opens?.(groups)) open.push({ part: next, width: 0 });
        break;
      }
      if (!next) break;
      known = true;
      parts.push(next);
      const left = lines[line].slice(next.end);
      at = next.end + indentOf(left).length;
      rest = left.trim();
    }
    if (rest) {
      // A part of the line that no rule reads makes the whole line text.
      while (known && parts.at(-1)?.line === line) parts.pop();
      doc.opaque.push(line);
      if (kind.nesting === "block" && kind.close?.source.includes("}") && value.endsWith("{")) open.push({ part: null, width: 0 });
      else if (/^note\s+(left|right) of [^:]+$/i.test(value)) hidden = /^end note$/i;
      else if (/^accDescr\s*\{/.test(value) && !value.includes("}")) hidden = /\}/;
    }
  }
  for (const part of [...parts].reverse()) {
    const above = partOf(doc, part.parent);
    if (above && kind.nesting !== "block") above.last = Math.max(above.last, part.last);
    else if (above && ruleOf(doc, above.kind)?.section) above.last = Math.max(above.last, part.last);
  }
}

/** Where each name is written, and the parts that are only mentioned. */
function mention(doc: Doc, kind: Kind): void {
  const declared = new Set(doc.parts.map((part) => part.id).filter(Boolean));
  const ghosts = new Map<string, Part>();
  for (const part of doc.parts) {
    const rule = ruleOf(doc, part.kind)!;
    const slice = doc.lines[part.line].slice(part.start, part.end);
    const seek = (id: string): [number, number] | undefined => {
      if (!rule.namesAfter || !id) return undefined;
      const at = wordAt(slice, id, slice.indexOf(rule.namesAfter) + 1);
      return at < 0 ? undefined : [part.start + at, part.start + at + id.length];
    };
    if (rule.id && part.id && !part.spans[rule.id]) {
      const span = seek(part.id);
      if (span) doc.mentions.push({ id: part.id, line: part.line, start: span[0], end: span[1] });
    }
    if (rule.id && part.id && part.spans[rule.id]) {
      doc.mentions.push({ id: part.id, line: part.line, start: part.spans[rule.id][0], end: part.spans[rule.id][1] });
    }
    for (const field of rule.fields) {
      const span = field.refs && (part.spans[field.name] ?? seek(text(part.values[field.name])));
      if (!field.refs || !span) continue;
      const [start, end] = span;
      const raw = doc.lines[part.line].slice(start, end);
      let from = 0;
      for (const id of list(part.values[field.name])) {
        const written = field.type === "list" ? splitList(raw, field.separator ?? ",").find((item) => plain(item) === id) ?? id : raw;
        const at = Math.max(raw.indexOf(written, from), 0);
        from = at + written.length;
        doc.mentions.push({ id, line: part.line, start: start + at, end: start + at + written.length });
        const target = kind.rules.find((item) => field.refs!.includes(item.kind) && item.id);
        if (!id || declared.has(id) || ghosts.has(id) || !target || field.options?.some(([value]) => value === id)) continue;
        ghosts.set(id, { key: `~${id}`, kind: target.kind, line: -1, start: 0, end: 0, last: -1, depth: 0, parent: null,
          values: { [target.id!]: id }, spans: {}, id });
      }
    }
  }
  doc.parts.push(...ghosts.values());
}

/** Where a whole word stands, or -1. */
export function wordAt(line: string, word: string, from = 0): number {
  const found = new RegExp(`(?<![\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").exec(line.slice(from));
  return found ? found.index + from : -1;
}

/** A name nobody uses yet: `n1`, `n2`… */
export function freshId(doc: Doc, prefix: string): string {
  const used = new Set([...doc.parts.map((part) => part.id ?? ""), ...doc.mentions.map((item) => item.id)].map((id) => id.toLowerCase()));
  let number = 1;
  while (used.has(`${prefix}${number}`.toLowerCase())) number += 1;
  return `${prefix}${number}`;
}
/** A text nobody uses yet, for types that know things by their text. */
export function freshText(doc: Doc, base: string): string {
  const used = new Set([...doc.parts.flatMap((part) => Object.values(part.values).flat()), ...doc.mentions.map((item) => item.id)]);
  if (!used.has(base)) return base;
  let number = 2;
  while (used.has(`${base} ${number}`)) number += 1;
  return `${base} ${number}`;
}

const edit = (focus: string | null, make: (q: Quote) => string | null): Edit => {
  const texts: string[] = [];
  for (let level = 0; level < LEVELS; level += 1) {
    const next = make(quoting(level));
    if (next !== null && !texts.includes(next)) texts.push(next);
  }
  return { texts, focus };
};
export { edit as makeEdit };
const splice = (line: string, start: number, end: number, value: string) => line.slice(0, start) + value + line.slice(end);

/** New words in the place of `"`some **bold** words`"` are formatted too. */
const formatted = (old: string, next: string) => (/^\s*"`.*`"\s*$/s.test(old) ? next.replace(/^"(.*)"$/s, '"`$1`"') : next);

/** The part written again from its values; the rest of its line stays. */
function rewrite(doc: Doc, part: Part, values: Values, quote: Quote): string[] {
  const lines = [...doc.lines];
  // The label as it is written: one that stays, with its own lines or bold words, is not written anew.
  const slice = lines[part.line].slice(part.start, part.end);
  const label = part.spans.label ? lines[part.line].slice(...part.spans.label).trim() : /"[^"]*"/.exec(slice)?.[0] ?? "";
  const own = /^"(`|[^"]*\n)/.test(label) && plain(label) === part.values.label;
  const q: Quote = (value, mode) => (!own || value !== values.label ? quote(value, mode)
    : value === part.values.label ? label : formatted(label, quote(value, "quoted")));
  lines[part.line] = splice(lines[part.line], part.start, part.end, ruleOf(doc, part.kind)!.write(values, q));
  return lines;
}

/** The diagram with a mentioned part written out, so it can carry a text or a block. */
export function declare(doc: Doc, part: Part): { doc: Doc; part: Part } {
  if (part.line >= 0) return { doc, part };
  const kind = doc.kind!;
  const first = (id: string) => doc.mentions.find((item) => item.id === id)?.line ?? doc.lines.length;
  const ghosts = doc.parts.filter((item) => item.line < 0);
  const wanted = kind.ordered ? ghosts.slice(0, ghosts.indexOf(part) + 1) : [part];
  const lines = [...doc.lines];
  const places = wanted.map((item) => {
    let line = first(item.id!);
    // Above the whole block it is first mentioned in.
    for (const outer of doc.parts) if (outer.last > outer.line && outer.line < line && line <= outer.last && !ruleOf(doc, outer.kind)?.section) line = outer.line;
    return { item, line };
  }).sort((a, b) => a.line - b.line);
  for (const { item, line } of places.reverse()) {
    lines.splice(line, 0, indentOf(doc.lines[line] ?? "  ") + ruleOf(doc, item.kind)!.write(item.values, quoting(0)));
  }
  const next = parseDiagram(lines.join("\n"), [kind]);
  return { doc: next, part: next.parts.find((item) => item.id === part.id && item.line >= 0) ?? part };
}

/** Changes one field. Null when nothing can be written. */
export function setField(source: Doc, at: Part, name: string, value: string | string[]): Edit {
  const rule = ruleOf(source, at.kind)!;
  if (rule.id === name && at.id) return rename(source, at, text(value));
  const { doc, part } = declare(source, at);
  const field = rule.fields.find((item) => item.name === name);
  const span = part.spans[name];
  return edit(part.key, (q) => {
    if (span && field && field.type !== "toggle" && (field.type === "list" ? list(value).length : text(value) !== "")) {
      const old = doc.lines[part.line].slice(...span);
      const written = field.type === "list"
        ? writeList(field, list(value), old, q)
        : formatted(old, q(text(value), field.type === "text" ? (old.trim().startsWith('"') ? "quoted" : field.mode) : "raw"));
      if (field.type !== "ref" || !/\s/.test(written) || old.trim().startsWith('"')) {
        const lines = [...doc.lines];
        lines[part.line] = splice(lines[part.line], span[0], span[1], written);
        return lines.join("\n");
      }
    }
    const values = { ...part.values, [name]: value };
    return rewrite(doc, part, { ...values, ...rule.settle?.(values, name) }, q).join("\n");
  });
}

export function writeList(field: Field, values: readonly string[], old: string, q: Quote): string {
  const separator = field.separator ?? ",";
  const before = splitList(old, separator);
  const read = (raw: string) => (field.item ? field.item.read(raw) : plain(raw));
  return values.map((value, index) => {
    // An item whose text is the same is written as it was.
    const same = before.length === values.length ? before[index] : before.find((raw) => read(raw) === value);
    if (same !== undefined && read(same) === value) return same;
    return field.item ? field.item.write(value, index, before.length === values.length ? same : undefined, q)
      : field.numeric || field.refs ? value : q(value, same?.startsWith('"') ? "quoted" : field.mode);
  }).join(separator === "," ? ", " : ` ${separator} `);
}

/** A new name everywhere the old one is written. */
export function rename(doc: Doc, part: Part, id: string): Edit {
  const mode = ruleOf(doc, part.kind)?.fields.find((field) => field.name === ruleOf(doc, part.kind)?.id)?.mode;
  const next = edit(null, (q) => {
    const lines = [...doc.lines];
    const places = doc.mentions.filter((item) => item.id === part.id).sort((a, b) => b.line - a.line || b.start - a.start);
    for (const place of places) {
      const old = lines[place.line].slice(place.start, place.end);
      lines[place.line] = splice(lines[place.line], place.start, place.end, q(id, old.startsWith('"') ? "quoted" : mode));
    }
    return lines.join("\n");
  });
  return { texts: next.texts, focus: part.line < 0 ? `~${id}` : part.key };
}

/** The indentation of a new line under `parent`. */
function childIndent(doc: Doc, parent: Part | null): string {
  const sibling = childrenOf(doc, parent?.key ?? null).find((part) => part.line >= 0);
  if (sibling) return indentOf(doc.lines[sibling.line]);
  if (parent) return `${indentOf(doc.lines[parent.line])}  `;
  return doc.kind?.indent ?? "  ";
}

/** After the last line that is written, or after the last line of a section. */
function endOf(lines: readonly string[]): number {
  let at = lines.length;
  while (at > 0 && !lines[at - 1].trim()) at -= 1;
  return at;
}

/** Adds one part: inside `parent`, or after `after`, or at the end. `over` gives values the caller knows. */
export function addPart(source: Doc, kind: string, options: { parent?: Part | null; after?: Part | null; over?: Values } = {}): Edit | null {
  let doc = source;
  const rule = ruleOf(doc, kind)!;
  let parent: Part | null = options.parent ?? null;
  if (parent && parent.line < 0) {
    const written = declare(doc, parent);
    doc = written.doc;
    parent = written.part;
  }
  if (!parent && rule.inside && !rule.inside.includes("")) {
    // It cannot stand alone: the last part that can hold it, or none.
    parent = doc.parts.filter((part) => part.line >= 0 && rule.inside!.includes(part.kind)).at(-1) ?? null;
    if (!parent) return null;
  }
  const values = { ...rule.add?.(doc, parent), ...options.over };
  if (rule.add && rule.add(doc, parent) === null) return null;
  let line: number;
  const holder: Part | null = parent;
  const lines = [...doc.lines];
  if (options.after && options.after.line >= 0) line = options.after.last + 1;
  else if (holder) {
    const block = doc.kind?.nesting === "block" && !ruleOf(doc, holder.kind)?.section;
    if (block && holder.last === holder.line) {
      // `class Dog` becomes `class Dog {` … `}` to hold something.
      const wide = rewrite(doc, holder, { ...holder.values, open: "{" }, quoting(0));
      lines[holder.line] = wide[holder.line];
      lines.splice(holder.line + 1, 0, indentOf(lines[holder.line]) + (doc.kind?.closeText ?? "}"));
      line = holder.line + 1;
    } else line = block ? holder.last : holder.last + 1;
  } else if (rule.single) {
    const singles = doc.parts.filter((part) => ruleOf(doc, part.kind)?.single);
    line = Math.max(doc.headLine, ...singles.map((part) => part.line)) + 1;
  } else line = endOf(lines);
  // The end of a diagram with sections or blocks: inside nothing that is still open.
  const indent = options.after ? indentOf(doc.lines[options.after.line]) : childIndent(doc, holder);
  const next = edit(null, (q) => {
    const out = [...lines];
    out.splice(line, 0, ...(doc.kind?.flow && kind === "arrow" ? `${text(values.from)} ${rule.write(values, q)} ${text(values.to)}` : rule.write(values, q)).split("\n").map((row) => indent + row));
    return out.join("\n");
  });
  return { ...next, focus: `${line}:${indent.length}` };
}

/** Connects two parts of the picture. */
export function linkParts(doc: Doc, from: string, to: string): Edit | null {
  const link = doc.kind?.link;
  if (!link) return null;
  return addPart(doc, link.make, { over: link.values(from, to, doc) });
}

/** Deletes a part, and what points at it. `keep` leaves the contents of its block. */
export function removePart(doc: Doc, part: Part, keep = false): Edit {
  const drop = new Set<number>();
  const cut: Part[] = [];
  const lines = [...doc.lines];
  const take = (item: Part) => {
    const siblings = doc.parts.some((other) => other !== item && other.line === item.line && other.parent === item.parent && !cut.includes(other));
    const whole = (!ruleOf(doc, item.kind)?.section || ruleOf(doc, item.kind)?.holds) && !keep;
    if (whole || item.last === item.line) {
      if (siblings && item.last === item.line) cut.push(item);
      else for (let line = item.line; line <= item.last; line += 1) drop.add(line);
    } else {
      drop.add(item.line);
      if (!ruleOf(doc, item.kind)?.section) drop.add(item.last);
    }
  };
  if (part.line >= 0) take(part);
  if (part.id && !doc.parts.some((other) => other !== part && other.id === part.id && other.line >= 0)) {
    for (const other of doc.parts) {
      const rule = ruleOf(doc, other.kind)!;
      for (const field of rule.fields) {
        if (!field.refs || other === part || other.line < 0 || !list(other.values[field.name]).includes(part.id)) continue;
        const left = list(other.values[field.name]).filter((id) => id !== part.id);
        if (field.type === "list" && left.length > (field.max ?? 0)) {
          const span = other.spans[field.name];
          lines[other.line] = splice(lines[other.line], span[0], span[1], left.join(","));
        } else if (field.optional && other.id) {
          lines[other.line] = splice(lines[other.line], other.start, other.end, rule.write({ ...other.values, [field.name]: "", ...rule.orphan?.(other.values, part.values) }, quoting(0)));
        } else take(other);
      }
    }
  }
  for (const item of cut.sort((a, b) => b.start - a.start)) {
    const row = lines[item.line];
    lines[item.line] = row.slice(0, item.start) + row.slice(item.end).trimStart();
    if (!lines[item.line].trim()) drop.add(item.line);
  }
  return { texts: [lines.filter((_, line) => !drop.has(line)).join("\n")], focus: null };
}

/** Moves a part past its neighbour. Null at the end of the row. */
export function movePart(doc: Doc, part: Part, by: -1 | 1): Edit | null {
  const row = childrenOf(doc, part.parent).filter((item) => item.line >= 0 && !ruleOf(doc, item.kind)?.single);
  const other = row[row.indexOf(part) + by];
  if (part.line < 0 || !other || ruleOf(doc, part.kind)?.section !== ruleOf(doc, other.kind)?.section) return null;
  const [first, second] = by < 0 ? [other, part] : [part, other];
  if (first.line === second.line) {
    const line = doc.lines[first.line];
    const lines = [...doc.lines];
    const a = line.slice(first.start, first.end);
    const b = line.slice(second.start, second.end);
    lines[first.line] = line.slice(0, first.start) + b + line.slice(first.end, second.start) + a + line.slice(second.end);
    return { texts: [lines.join("\n")], focus: by < 0 ? `${first.line}:${first.start}` : `${first.line}:${second.start + b.length - a.length}` };
  }
  if (first.last >= second.line) return null;
  const { lines } = doc;
  const next = [...lines.slice(0, first.line), ...lines.slice(second.line, second.last + 1),
    ...lines.slice(first.last + 1, second.line), ...lines.slice(first.line, first.last + 1), ...lines.slice(second.last + 1)];
  const shift = second.last - second.line - (first.last - first.line);
  return { texts: [next.join("\n")], focus: `${by < 0 ? first.line : second.line + shift}:${part.start}` };
}

/** Moves a part of an outline one level in or out, with everything under it. */
export function nestPart(doc: Doc, part: Part, by: -1 | 1): Edit | null {
  if (doc.kind?.nesting !== "indent" || part.line < 0) return null;
  const parent = partOf(doc, part.parent);
  const row = childrenOf(doc, part.parent);
  const before = row[row.indexOf(part) - 1];
  const target = by > 0 ? before && childIndent(doc, before) : parent && parent.parent !== null && indentOf(doc.lines[parent.line]);
  if (target === undefined || target === null || target === false) return null;
  const old = indentOf(doc.lines[part.line]);
  const block = doc.lines.slice(part.line, part.last + 1).map((line) => (line.startsWith(old) ? target + line.slice(old.length) : line));
  const lines = [...doc.lines.slice(0, part.line), ...doc.lines.slice(part.last + 1)];
  // Out: after the parent's other children, or they would become its own.
  const line = by > 0 || !parent ? part.line : parent.last - (part.last - part.line);
  lines.splice(line, 0, ...block);
  return { texts: [lines.join("\n")], focus: `${line}:${target.length}` };
}

/** Which part each `data-id` of the picture stands for. */
export function pictureMap(doc: Doc, ids: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids)];
  const number = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? 0);
  for (const part of doc.parts) {
    const rule = ruleOf(doc, part.kind);
    const mark = rule?.mark ? rule.mark(part.values, part, doc) : part.id ?? (title(doc, part) || null);
    if (!mark) continue;
    if (typeof mark === "string") {
      const id = unique.includes(mark) ? mark : unique.find((item) => item.replace(/\s+/g, " ") === mark.replace(/\s+/g, " "));
      if (id && !map.has(id)) map.set(id, part.key);
      continue;
    }
    const row = doc.parts.filter((other) => other.line >= 0 && mark.among(other));
    const id = unique.filter((item) => mark.stem.test(item)).sort((a, b) => number(a) - number(b))[row.indexOf(part)];
    if (id && !map.has(id)) map.set(id, part.key);
  }
  return map;
}
