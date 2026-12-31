// What two versions of a file differ in, said in a few words and laid out for
// reading: the passages of a note, the cells of a table, the cards of a canvas
// and the shapes of a drawing. Display-only: nothing here is ever written.
// `then` is always the older side. No React, so `node --test` runs it.

import type { Canvas, CanvasNode } from "./canvas";
import { t } from "./i18n.ts";
import { lineWords, previewOf, unitsOf, wordsOf, type Reader } from "./note-parts.ts";
import { sliceBytes, visible, type Unit } from "./units.ts";

export type Step<T> = { then?: T; now?: T };

/** More pairs than this are not weighed one by one: what lies between the same start and end is then all replaced. */
const MAX_PAIRS = 4_000_000;

/** Two lists side by side, in order: a step with both sides has the same key on each. */
export function align<T>(then: readonly T[], now: readonly T[], key: (item: T) => string): Step<T>[] {
  const a = then.map(key), b = now.map(key);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const n = a.length - start - end, m = b.length - start - end;
  const steps: Step<T>[] = [];
  for (let i = 0; i < start; i += 1) steps.push({ then: then[i], now: now[i] });
  let i = 0, j = 0;
  if (n * m <= MAX_PAIRS) {
    const wide = m + 1, common = new Uint32Array((n + 1) * wide);
    for (let x = n - 1; x >= 0; x -= 1) for (let y = m - 1; y >= 0; y -= 1) {
      common[x * wide + y] = a[start + x] === b[start + y] ? common[(x + 1) * wide + y + 1] + 1
        : Math.max(common[(x + 1) * wide + y], common[x * wide + y + 1]);
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) steps.push({ then: then[start + i++], now: now[start + j++] });
      else if (common[(i + 1) * wide + j] >= common[i * wide + j + 1]) steps.push({ then: then[start + i++] });
      else steps.push({ now: now[start + j++] });
    }
  }
  while (i < n) steps.push({ then: then[start + i++] });
  while (j < m) steps.push({ now: now[start + j++] });
  for (let k = end; k > 0; k -= 1) steps.push({ then: then[then.length - k], now: now[now.length - k] });
  return steps;
}

export type Paired<T> = Step<T> & { same: boolean };

/** Puts beside each other what was rewritten: in every gap between equal steps, one removed item and the next alike added one. */
function pairUp<T>(steps: Step<T>[], alike: (then: T, now: T) => boolean): Paired<T>[] {
  const paired: Paired<T>[] = [];
  let gone: T[] = [], come: T[] = [];
  const flush = () => {
    let from = 0;
    for (const then of gone) {
      const at = come.findIndex((now, index) => index >= from && alike(then, now));
      if (at < 0) { paired.push({ then, same: false }); continue; }
      while (from < at) paired.push({ now: come[from++], same: false });
      paired.push({ then, now: come[from++], same: false });
    }
    while (from < come.length) paired.push({ now: come[from++], same: false });
    gone = []; come = [];
  };
  for (const step of steps) {
    if (step.then !== undefined && step.now !== undefined) { flush(); paired.push({ ...step, same: true }); }
    else if (step.then !== undefined) gone.push(step.then);
    else come.push(step.now!);
  }
  flush();
  return paired;
}

const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How much of two texts is the same words, from 0 to 1. */
export function likeness(one: string, other: string): number {
  const a = wordsIn(one), b = wordsIn(other);
  if (!a.length || !b.length) return one.trim() === other.trim() ? 1 : 0;
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) if (left.get(word)) { shared += 1; left.set(word, left.get(word)! - 1); }
  return 2 * shared / (a.length + b.length);
}

// ---------- what is said ----------

const SHORT = 42;
/** A few words of a text, in quotes. */
function quoted(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= SHORT) return `“${line}”`;
  const cut = line.slice(0, SHORT), space = cut.lastIndexOf(" ");
  return `“${(space > SHORT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…”`;
}

const sentence = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);
type Told = { does: "added" | "removed" | "changed" | "moved" | "ticked" | "unticked"; what: string };
function tell({ does, what }: Told): string {
  switch (does) {
    case "added": return t("history.did.added", "added {what}", { what });
    case "removed": return t("history.did.removed", "removed {what}", { what });
    case "moved": return t("history.did.moved", "moved {what}", { what });
    case "ticked": return t("history.did.ticked", "ticked off {what}", { what });
    case "unticked": return t("history.did.unticked", "opened {what} again", { what });
    default: return t("history.did.changed", "changed {what}", { what });
  }
}
/** The first change in words, and how many there are besides. */
function tellAll(all: Told[]): string {
  if (!all.length) return t("history.did.spacing", "changed only the spacing");
  const first = tell(all[0]), count = all.length - 1;
  return !count ? first : count === 1 ? t("history.did.andOne", "{first} and 1 more change", { first })
    : t("history.did.andMore", "{first} and {count} more changes", { first, count });
}

/** A change as the line of a list: "Added “Milk”". */
export const asSentence = sentence;

// ---------- a note ----------

/** One passage of a note: a paragraph, a list item, a table, … */
export type Passage = { unit: Unit; key: string; words: string };

export function passages(source: string, units: readonly Unit[]): Passage[] {
  return units.filter(({ kind }) => kind !== "bom" && kind !== "frontmatter" && kind !== "blank").map((unit) => {
    const raw = visible(sliceBytes(source, unit.start, unit.end)).trimEnd();
    const words = unit.kind === "table" ? unit.cells.map((row) => row.map((cell) => wordsOf(cell.inline)).join(" ")).join(" ")
      : wordsOf(unit.titleInline ?? unit.inline).replace(/^\s*\[![\w-]+\][+-]?\s*/, "").trim() || visible(sliceBytes(source, unit.content_start, unit.content_end));
    return { unit, key: `${unit.kind} ${unit.level} ${raw}`, words };
  });
}

/** The passages of a note, with the lines of a quote and the title of a callout set apart. */
export async function readPassages(host: Reader, source: string): Promise<Passage[]> {
  return Promise.all(passages(source, await unitsOf(host, source)).map(async (passage) => passage.unit.kind !== "quote" ? passage
    : { ...passage, words: await lineWords(host, sliceBytes(source, passage.unit.start, passage.unit.end)) || passage.words }));
}

/** What a passage is called: its words, or what it is when its text would only be marks. */
function named({ unit, words }: Passage): string {
  switch (unit.kind) {
    case "table": return t("history.what.table", "a table");
    case "fence": case "indented_code": return t("history.what.code", "a block of code");
    case "math_block": return t("history.what.formula", "a formula");
    case "rule": return t("history.what.rule", "a dividing line");
    case "html": return t("history.what.html", "a block of HTML");
    case "reference": case "footnote_definition": return t("history.what.footnote", "a footnote");
    default: return words ? quoted(words) : t("history.what.line", "an empty line");
  }
}

export function notePassages(then: readonly Passage[], now: readonly Passage[]): Paired<Passage>[] {
  return pairUp(align(then, now, ({ key }) => key), (one, other) =>
    (one.unit.kind === "table") === (other.unit.kind === "table") && likeness(one.words, other.words) >= .4);
}

export type Property = { name: string; then?: string; now?: string };
/** The properties that differ; `updated` follows every edit and says nothing. */
export function propertyChanges(then: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): Property[] {
  return [...new Set([...then.keys(), ...now.keys()])].filter((name) => name !== "updated" && then.get(name) !== now.get(name))
    .map((name) => ({ name, then: then.get(name), now: now.get(name) }));
}

export function sayNote(steps: readonly Paired<Passage>[], properties: readonly Property[]): string {
  const count = (side: "then" | "now") => {
    const keys = new Map<string, number>();
    for (const step of steps) if (!step.same && !(step.then && step.now)) {
      const key = step[side]?.key;
      if (key) keys.set(key, (keys.get(key) ?? 0) + 1);
    }
    return keys;
  };
  const gone = count("then"), come = count("now");
  const told: Told[] = [];
  for (const { then, now, same } of steps) {
    if (same) continue;
    if (then && now) {
      const [was, is] = [then.unit.task, now.unit.task];
      told.push(was && is && was.checked !== is.checked && then.words === now.words
        ? { does: is.checked ? "ticked" : "unticked", what: named(now) } : { does: "changed", what: named(now) });
    } else if (now) told.push({ does: gone.has(now.key) ? "moved" : "added", what: named(now) });
    // What moved is told once, where it stands now.
    else if (then && !come.has(then.key)) told.push({ does: "removed", what: named(then) });
  }
  for (const { name, then, now } of properties) told.push({ does: then === undefined ? "added" : now === undefined ? "removed" : "changed", what: name });
  return tellAll(told);
}

// ---------- a table ----------

export type GridColumn = { then?: number; now?: number };
export type GridRow = { then?: number; now?: number; same: boolean };
export type GridChanges = { columns: GridColumn[]; rows: GridRow[]; cells: number };

/** The columns by their names and the rows by what they hold; the first row is the names. */
export function gridChanges(then: readonly string[][], now: readonly string[][]): GridChanges {
  const wide = (rows: readonly string[][]) => rows.reduce((most, row) => Math.max(most, row.length), 0);
  const places = (count: number) => Array.from({ length: count }, (_, index) => index);
  const names = (rows: readonly string[][], at: number) => rows[0]?.[at] ?? "";
  const tagged = [...places(wide(then)).map((at) => ({ at, name: names(then, at) }))];
  // A column with a new name stands where the old one stood.
  const columns = pairUp(align(tagged, places(wide(now)).map((at) => ({ at, name: names(now, at) })), ({ name }) => name), () => true)
    .map((step): GridColumn => ({ then: step.then?.at, now: step.now?.at }));
  const both = columns.filter((column) => column.then !== undefined && column.now !== undefined);
  const row = (rows: readonly string[][], side: "then" | "now") => rows.slice(1).map((cells, index) =>
    ({ at: index + 1, values: both.map((column) => cells[column[side]!] ?? "") }));
  const alike = (one: { values: string[] }, other: { values: string[] }) => {
    const same = one.values.filter((value, index) => value === other.values[index] && value !== "").length;
    return (one.values[0] !== "" && one.values[0] === other.values[0]) || same * 2 >= one.values.length;
  };
  const rows = pairUp(align(row(then, "then"), row(now, "now"), ({ values }) => values.join("\u0001")), alike);
  let cells = 0;
  for (const step of rows) if (!step.same && step.then && step.now) cells += step.then.values.filter((value, index) => value !== step.now!.values[index]).length;
  for (const column of both) if (names(then, column.then!) !== names(now, column.now!)) cells += 1;
  return { columns, rows: rows.map((step) => ({ then: step.then?.at, now: step.now?.at, same: step.same })), cells };
}

export async function sayGrid(host: Reader, changes: GridChanges, then: readonly string[][], now: readonly string[][]): Promise<string> {
  const one = (side: "then" | "now", items: readonly { then?: number; now?: number }[]) => items.filter((item) => item[side] !== undefined && item[side === "then" ? "now" : "then"] === undefined);
  const [newRows, oldRows, newColumns, oldColumns] = [one("now", changes.rows), one("then", changes.rows), one("now", changes.columns), one("then", changes.columns)];
  const rowName = async (rows: readonly string[][], at: number) => {
    const name = rows[at]?.find((value) => value.trim() !== "");
    return name ? t("history.what.rowNamed", "row {name}", { name: quoted(await lineWords(host, name) || name) }) : t("history.what.rowEmpty", "an empty row");
  };
  const told: string[] = [];
  if (newRows.length) told.push(tell({ does: "added", what: newRows.length === 1 ? await rowName(now, newRows[0].now!) : t("history.what.rows", "{count} rows", { count: newRows.length }) }));
  if (oldRows.length) told.push(tell({ does: "removed", what: oldRows.length === 1 ? await rowName(then, oldRows[0].then!) : t("history.what.rows", "{count} rows", { count: oldRows.length }) }));
  if (newColumns.length) told.push(tell({ does: "added", what: newColumns.length === 1 ? t("history.what.columnNamed", "column {name}", { name: quoted(now[0]?.[newColumns[0].now!] ?? "") }) : t("history.what.columns", "{count} columns", { count: newColumns.length }) }));
  if (oldColumns.length) told.push(tell({ does: "removed", what: oldColumns.length === 1 ? t("history.what.columnNamed", "column {name}", { name: quoted(then[0]?.[oldColumns[0].then!] ?? "") }) : t("history.what.columns", "{count} columns", { count: oldColumns.length }) }));
  if (changes.cells) told.push(tell({ does: "changed", what: changes.cells === 1 ? t("history.what.cell", "1 cell") : t("history.what.cells", "{count} cells", { count: changes.cells }) }));
  return told.length ? told.join(", ") : t("history.did.spacing", "changed only the spacing");
}

// ---------- a canvas and a drawing ----------

export type Mark = "added" | "removed" | "changed" | "moved";
/** What became of the things in a picture, by their id; `lines` counts the connections that differ. */
export type PictureChanges = { marks: Map<string, Mark>; lines: number; say: string };

function sayMarks(marks: ReadonlyMap<string, Mark>, name: (id: string, mark: Mark) => string | null, many: (count: number) => string, more: string[]): string {
  const told: string[] = [];
  for (const does of ["added", "removed", "changed", "moved"] as const) {
    const ids = [...marks].filter(([, mark]) => mark === does).map(([id]) => id);
    if (ids.length) told.push(tell({ does, what: (ids.length === 1 && name(ids[0], does)) || many(ids.length) }));
  }
  return [...told, ...more].join(", ");
}

/** What a card is called: the first line of its words, or the name of what it shows. */
const cardWords = async (host: Reader, node: CanvasNode) => node.type === "text" ? (await previewOf(host, node.text, "", 160, 1)).replace(/^[•☑☐] /u, "")
  : node.type === "file" ? (node.file.split("/").pop() ?? "").replace(/\.(excalidraw\.md|md|canvas)$/i, "") : node.type === "link" ? node.url.replace(/^https?:\/\//, "") : node.label ?? "";

export async function canvasChanges(host: Reader, then: Canvas, now: Canvas): Promise<PictureChanges> {
  const before = new Map(then.nodes.map((node) => [node.id, node])), after = new Map(now.nodes.map((node) => [node.id, node]));
  const marks = new Map<string, Mark>();
  const place = ({ x, y, width, height }: CanvasNode) => [x, y, width, height].join();
  const rest = (node: CanvasNode) => JSON.stringify({ ...node, x: 0, y: 0, width: 0, height: 0 });
  for (const node of now.nodes) {
    const was = before.get(node.id);
    if (!was) marks.set(node.id, "added");
    else if (rest(was) !== rest(node)) marks.set(node.id, "changed");
    else if (place(was) !== place(node)) marks.set(node.id, "moved");
  }
  for (const node of then.nodes) if (!after.has(node.id)) marks.set(node.id, "removed");
  const lines = new Map(then.edges.map((edge) => [edge.id, JSON.stringify(edge)]));
  let changed = now.edges.filter((edge) => { const was = lines.get(edge.id); lines.delete(edge.id); return was !== JSON.stringify(edge); }).length;
  changed += lines.size;
  // Only a card that is alone in what became of it is named.
  const kinds = [...marks.values()], names = new Map<string, string>();
  for (const [id, mark] of marks) if (kinds.indexOf(mark) === kinds.lastIndexOf(mark)) names.set(id, await cardWords(host, (after.get(id) ?? before.get(id))!));
  const say = sayMarks(marks, (id) => {
    const words = names.get(id);
    return words ? t("history.what.cardNamed", "card {name}", { name: quoted(words) }) : null;
  }, (count) => count === 1 ? t("history.what.card", "1 card") : t("history.what.cards", "{count} cards", { count }),
  changed ? [tell({ does: "changed", what: changed === 1 ? t("history.what.line1", "1 connection") : t("history.what.lines", "{count} connections", { count: changed }) })] : []);
  return { marks, lines: changed, say: say || t("history.did.spacing", "changed only the spacing") };
}

type Shape = Record<string, unknown> & { id?: unknown; isDeleted?: unknown; text?: unknown };
/** Fields Excalidraw rewrites without anything looking different. */
const NOISE = new Set(["version", "versionNonce", "updated", "seed", "index", "boundElements"]);
const PLACE = new Set(["x", "y"]);

export function drawingChanges(then: { elements: unknown[]; appState?: Record<string, unknown> }, now: { elements: unknown[]; appState?: Record<string, unknown> }): PictureChanges {
  const shapes = (elements: unknown[]) => new Map((elements as Shape[]).filter((shape) => shape && !shape.isDeleted).map((shape) => [String(shape.id), shape]));
  const before = shapes(then.elements), after = shapes(now.elements);
  const look = (shape: Shape, without: ReadonlySet<string>[]) => JSON.stringify(Object.entries(shape).filter(([key]) => !without.some((set) => set.has(key))).sort(([a], [b]) => a < b ? -1 : 1));
  const marks = new Map<string, Mark>();
  for (const [id, shape] of after) {
    const was = before.get(id);
    if (!was) marks.set(id, "added");
    else if (look(was, [NOISE, PLACE]) !== look(shape, [NOISE, PLACE])) marks.set(id, "changed");
    else if (look(was, [NOISE]) !== look(shape, [NOISE])) marks.set(id, "moved");
  }
  for (const id of before.keys()) if (!after.has(id)) marks.set(id, "removed");
  const background = then.appState?.viewBackgroundColor !== now.appState?.viewBackgroundColor;
  const say = sayMarks(marks, (id) => {
    const { text } = (after.get(id) ?? before.get(id))!;
    return typeof text === "string" && text.trim() ? quoted(text) : null;
  }, (count) => count === 1 ? t("history.what.shape", "1 shape") : t("history.what.shapes", "{count} shapes", { count }),
  background ? [tell({ does: "changed", what: t("history.what.background", "the background") })] : []);
  return { marks, lines: 0, say: say || t("history.did.nothingSeen", "changed nothing you can see") };
}

// ---------- a list by days ----------

/** Rows under the day they belong to, in their order. `day` gives the heading. */
export function byDay<T>(rows: readonly T[], day: (row: T) => string): { day: string; rows: T[] }[] {
  const groups: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const name = day(row), last = groups.at(-1);
    if (last?.day === name) last.rows.push(row);
    else groups.push({ day: name, rows: [row] });
  }
  return groups;
}

/** The heading of a day: Today, Yesterday, or the date. Empty for a time that is not known. */
export function dayName(at: number, now: number, date: (day: string, year: boolean) => string, zone?: string): string {
  if (!Number.isFinite(at)) return "";
  const local = (time: number) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(zone ? { timeZone: zone } : {}) }).format(time);
  const day = local(at), today = local(now);
  if (day === today) return t("history.today", "Today");
  if (day === new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)) return t("date.yesterday", "Yesterday");
  return date(day, day.slice(0, 4) !== today.slice(0, 4));
}
