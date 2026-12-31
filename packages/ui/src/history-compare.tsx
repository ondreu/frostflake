import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Drawing } from "./canvas-picture";
import { isCanvas, parseCanvas, type Canvas } from "./canvas";
import { useCellMarkdown, useCellParts, CsvCell } from "./cell-markdown";
import { Picture } from "./drawing-embed";
import { cellParts } from "./display-copy";
import { isDrawingPath, parseScene } from "./drawing-model";
import { isDrawing } from "./excalidraw";
import { isSheet } from "./grid";
import { align, canvasChanges, drawingChanges, gridChanges, notePassages, propertyChanges, readPassages, sayGrid, sayNote,
  type GridChanges, type Paired, type Passage, type PictureChanges, type Property } from "./history-changes.ts";
import { BesideNow } from "./history-view";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { EmbeddedBlocks, InlineView, type PartsContext } from "./preview-parts";
import { fileValues } from "./sheet-book";
import { sliceBytes, visible, type Unit } from "./units";

// Two texts of one file beside each other, drawn as the file itself is drawn.

export type FileKind = "note" | "table" | "canvas" | "drawing" | "text";
export function kindOf(path: string, source: string): FileKind {
  if (isSheet(path)) return "table";
  if (isCanvas(path)) return "canvas";
  if (isDrawingPath(path) || (/\.md$/i.test(path) && isDrawing(source))) return "drawing";
  return /\.(md|markdown)$/i.test(path) ? "note" : "text";
}

/** Longer texts than this are not compared: the version itself still opens. */
const MAX_COMPARED = 1_000_000;
export const tooLong = (...sources: string[]) => sources.some((source) => source.length > MAX_COMPARED);

type Values = (string | null)[][];
type Sheet = { rows: string[][]; values: Values };
export type Compared =
  | { kind: "note"; says: string; steps: Paired<Passage>[]; properties: Property[]; then: string; now: string }
  | { kind: "table"; says: string; changes: GridChanges; then: Sheet; now: Sheet }
  | { kind: "canvas"; says: string; changes: PictureChanges; then: Canvas; now: Canvas }
  | { kind: "drawing"; says: string; then: string; now: string };

function shownValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return t("history.emptyValue", "empty");
  if (value === true || value === false) return value ? t("history.yes", "Yes") : t("history.no", "No");
  if (Array.isArray(value)) return value.length ? value.map(shownValue).join(", ") : t("history.emptyValue", "empty");
  return typeof value === "object" ? Object.entries(value).map(([key, one]) => `${key}: ${shownValue(one)}`).join(", ") : cellParts(String(value)).map(({ text }) => text).join("");
}

async function readNote(host: NoteHost, kind: "note" | "text", source: string) {
  if (kind === "text") {
    // Not Markdown: each line is a passage as it stands.
    const units = visible(source).split("\n").map((text, index): Unit => ({ kind: "paragraph", start: index, end: index, content_start: index, content_end: index, level: 0,
      ordered: false, task: null, hash: "", inline: [{ t: "text", text, start: 0, end: 0 }], cells: [], aligns: [] }));
    return { passages: units.map((unit): Passage => { const { text } = unit.inline[0] as { text: string }; return { unit, key: text, words: text }; }), properties: new Map<string, string>() };
  }
  const [found, { properties }] = await Promise.all([readPassages(host, source), host.properties(source)]);
  return { passages: found, properties: new Map((properties ?? []).map(([name, value]) => [name, shownValue(value)])) };
}

async function readSheet(host: NoteHost, path: string, source: string, values: boolean): Promise<Sheet> {
  const read = await host.sheet(source);
  if ("error" in read) throw new Error(read.error);
  const shown = values && read.rows.some((row) => row.some((cell) => cell.startsWith("="))) ? await fileValues(host, path, source, read.rows).catch(() => null) : null;
  return { rows: read.rows, values: shown && "values" in shown ? shown.values : [] };
}

/** What became of `then` until `now`. Throws where one of them cannot be read as what the file is. */
export async function compareVersions(host: NoteHost, path: string, then: string, now: string, look = true): Promise<Compared> {
  const kind = kindOf(path, now || then);
  if (kind === "canvas") {
    const [one, other] = [parseCanvas(then), parseCanvas(now)];
    const changes = await canvasChanges(host, one, other);
    return { kind, says: changes.say, changes, then: one, now: other };
  }
  if (kind === "drawing") {
    const [one, other] = await Promise.all([host.readDrawing(path, then), host.readDrawing(path, now)]);
    return { kind, says: drawingChanges(parseScene(one.scene), parseScene(other.scene)).say, then: one.scene, now: other.scene };
  }
  if (kind === "table") {
    const [one, other] = await Promise.all([readSheet(host, path, then, look), readSheet(host, path, now, look)]);
    const changes = gridChanges(one.rows, other.rows);
    return { kind, says: await sayGrid(host, changes, one.rows, other.rows), changes, then: one, now: other };
  }
  const [one, other] = await Promise.all([readNote(host, kind, then), readNote(host, kind, now)]);
  const steps = notePassages(one.passages, other.passages);
  const properties = propertyChanges(one.properties, other.properties);
  return { kind: "note", says: sayNote(steps, properties), steps, properties, then, now };
}

const side = (which: "then" | "now") => which === "then" ? t("history.selectedShort", "Then") : t("history.currentShort", "Now");

/** More changed things than this are not drawn at once. */
const MOST = 600;
/** Long runs of what stayed, folded: one item stays on each side of a change. */
type Fold<T> = { fold: T[] } | { step: T };
function folded<T extends { same: boolean }>(steps: readonly T[]): Fold<T>[] {
  const out: Fold<T>[] = [];
  for (let from = 0; from < steps.length;) {
    if (!steps[from].same) { out.push({ step: steps[from] }); from += 1; continue; }
    let to = from;
    while (to < steps.length && steps[to].same) to += 1;
    const head = from === 0 ? 0 : 1, tail = to === steps.length ? 0 : 1, run = steps.slice(from, to);
    if (run.length <= head + tail + 1) out.push(...run.map((step) => ({ step })));
    else out.push(...run.slice(0, head).map((step) => ({ step })), { fold: run.slice(head, run.length - tail) }, ...run.slice(run.length - tail).map((step) => ({ step })));
    from = to;
  }
  return out;
}
const foldName = (count: number, rows = false) => rows
  ? count === 1 ? t("history.oneSameRow", "1 row stayed the same") : t("history.sameRows", "{count} rows stayed the same", { count })
  : count === 1 ? t("history.oneSame", "1 passage stayed the same") : t("history.samePassages", "{count} passages stayed the same", { count });

// ---------- a note ----------

function PassageView({ passage, source, ctx }: { passage: Passage; source: string; ctx: PartsContext }) {
  const { unit } = passage;
  if (unit.kind === "list_item" && !unit.task && !unit.listHeading) return <div className="history-item" style={{ paddingInlineStart: `${unit.level * .5}em` }}>
    <span className="u-marker" aria-hidden="true">{unit.ordered ? sliceBytes(source, unit.start, unit.content_start).trim().split(/\s/)[0] : "•"}</span>
    <div><InlineView nodes={unit.inline} ctx={ctx} /></div></div>;
  return <EmbeddedBlocks units={[unit]} source={source} ctx={ctx} />;
}

const TOKEN = /[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
/** The words of an element that the other does not have, as ranges to paint. */
function ownWords(one: Element, other: Element): [Range[], Range[]] {
  const read = (root: Element) => {
    const words: { text: string; node: Text; from: number; to: number }[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
      if (node.parentElement?.closest(".history-side, svg, button")) continue;
      for (const match of node.data.matchAll(TOKEN)) words.push({ text: match[0], node, from: match.index, to: match.index + match[0].length });
    }
    return words;
  };
  const [then, now]: [Range[], Range[]] = [[], []];
  const last: ({ node: Text; range: Range } | null)[] = [null, null];
  for (const step of align(read(one), read(other), ({ text }) => text)) {
    const at = step.then && step.now ? -1 : step.then ? 0 : 1;
    if (at < 0) { last[0] = last[1] = null; continue; }
    const word = (step.then ?? step.now)!, before = last[at];
    // Words next to each other are one stroke.
    if (before?.node === word.node) { before.range.setEnd(word.node, word.to); continue; }
    const range = document.createRange();
    range.setStart(word.node, word.from);
    range.setEnd(word.node, word.to);
    (at ? now : then).push(range);
    last[at] = { node: word.node, range };
  }
  return [then, now];
}

function paint(name: string, ranges: Range[]) {
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  const painted = CSS.highlights as unknown as Map<string, Highlight>;
  if (ranges.length) painted.set(name, new Highlight(...ranges)); else painted.delete(name);
}

function NoteChanges({ compared, ctx }: { compared: Extract<Compared, { kind: "note" }>; ctx: PartsContext }) {
  const { steps, properties, then, now } = compared;
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const list = useRef<HTMLOListElement>(null);
  const rows = useMemo(() => folded(steps), [steps]);
  useLayoutEffect(() => {
    const ranges: [Range[], Range[]] = [[], []];
    list.current?.querySelectorAll("[data-pair=then]").forEach((one) => {
      const [gone, come] = ownWords(one, one.nextElementSibling!);
      ranges[0].push(...gone);
      ranges[1].push(...come);
    });
    paint("frostflake-then", ranges[0]);
    paint("frostflake-now", ranges[1]);
    return () => { paint("frostflake-then", []); paint("frostflake-now", []); };
  }, [rows]);
  const one = (key: string, which: "then" | "now" | "same", passage: Passage, pair = false) => <li key={key} data-side={which} data-pair={pair ? which : undefined}>
    {which !== "same" && <span className="history-side">{side(which)}</span>}
    <div><PassageView passage={passage} source={which === "then" ? then : now} ctx={ctx} /></div></li>;
  return <>
    {!!properties.length && <dl className="history-properties" aria-label={t("history.properties", "Changed properties")}>
      {properties.map(({ name, then: was, now: is }) => <div key={name}><dt>{name}</dt>
        <dd data-side="then"><span className="history-side">{side("then")}</span>{was ?? t("history.notThere", "not there")}</dd>
        <dd data-side="now"><span className="history-side">{side("now")}</span>{is ?? t("history.notThere", "not there")}</dd></div>)}
    </dl>}
    <ol className="history-passages preview" ref={list} aria-label={t("history.differences", "Differences")}>
      {rows.slice(0, MOST).flatMap((row, index): ReactNode[] => {
        if ("fold" in row) return open.has(index) ? row.fold.map((step, at) => one(`${index}.${at}`, "same", step.now!))
          : [<li key={index} className="history-fold"><button type="button" className="ghost" onClick={() => setOpen((all) => new Set(all).add(index))}>{foldName(row.fold.length)}</button></li>];
        const { step } = row;
        if (step.same) return [one(`${index}`, "same", step.now!)];
        const both = !!step.then && !!step.now;
        return [step.then && one(`${index}.then`, "then", step.then, both), step.now && one(`${index}.now`, "now", step.now, both)];
      })}
    </ol>
    {rows.length > MOST && <p className="instruction">{t("history.more", "There are more changes. Whole version shows the rest.")}</p>}
  </>;
}

// ---------- a table ----------

function TableChanges({ compared, host, ctx }: { compared: Extract<Compared, { kind: "table" }>; host: NoteHost; ctx: PartsContext }) {
  const { changes, then, now } = compared;
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const inline = useCellMarkdown(host, useMemo(() => [...then.rows, ...now.rows], [then, now]));
  const cell = (from: Sheet, row: number | undefined, column: number | undefined) => row === undefined || column === undefined ? null
    : <CsvCell raw={from.rows[row]?.[column] ?? ""} value={from.values[row]?.[column]} inline={inline} ctx={ctx} />;
  const raw = (from: Sheet, row: number | undefined, column: number | undefined) => row === undefined || column === undefined ? "" : from.rows[row]?.[column] ?? "";
  const line = (key: string, row: { then?: number; now?: number; same: boolean }, Tag: "th" | "td") => {
    const which = row.then === undefined ? "now" : row.now === undefined ? "then" : row.same ? "same" : "both";
    return <tr key={key} data-side={which}>
      <th className="history-side" scope="row">{which === "then" || which === "now" ? side(which) : which === "both" && Tag === "td" ? t("history.changedShort", "Changed") : ""}</th>
      {changes.columns.map((column, index) => {
        const alone = column.then === undefined ? "now" : column.now === undefined ? "then" : undefined;
        const differs = which === "both" && !alone && raw(then, row.then, column.then) !== raw(now, row.now, column.now);
        return <Tag key={index} data-side={alone} data-cell={differs ? "changed" : undefined}>
          {differs ? <><del>{cell(then, row.then, column.then)}</del> <ins>{cell(now, row.now, column.now)}</ins></>
            : (row.now !== undefined && column.now !== undefined ? cell(now, row.now, column.now) : cell(then, row.then, column.then))}
        </Tag>;
      })}
    </tr>;
  };
  const rows = folded(changes.rows);
  return <>
    <div className="history-table" tabIndex={0} role="region" aria-label={t("history.differences", "Differences")}><table>
      <thead>{line("head", { then: 0, now: 0, same: false }, "th")}</thead>
      <tbody>{rows.slice(0, MOST).flatMap((row, index) => "step" in row ? [line(`${index}`, row.step, "td")]
        : open.has(index) ? row.fold.map((step, at) => line(`${index}.${at}`, step, "td"))
          : [<tr key={index} className="history-fold"><td colSpan={changes.columns.length + 1}><button type="button" className="ghost"
            onClick={() => setOpen((all) => new Set(all).add(index))}>{foldName(row.fold.length, true)}</button></td></tr>])}</tbody>
    </table></div>
    {rows.length > MOST && <p className="instruction">{t("history.more", "There are more changes. Whole version shows the rest.")}</p>}
  </>;
}

// ---------- pictures ----------

const CanvasView = ({ host, canvas, changes }: { host: NoteHost; canvas: Canvas; changes?: PictureChanges }) =>
  canvas.nodes.length ? <Drawing host={host} canvas={canvas} own marks={changes?.marks} /> : <p className="instruction">{t("canvas.empty", "Empty canvas")}</p>;
const isEmpty = (scene: string) => !(parseScene(scene).elements as { isDeleted?: boolean }[]).some((element) => !element.isDeleted);
const DrawingView = ({ scene }: { scene: string }) =>
  isEmpty(scene) ? <p className="instruction">{t("history.emptyDrawing", "Empty drawing")}</p> : <Picture scene={scene} />;

/** Links in a version lead nowhere: following one would leave the history behind an open page. */
const nowhere = () => {};
function useParts(host: NoteHost, path: string): PartsContext {
  const parts = useCellParts(host, path, nowhere);
  return useMemo(() => ({ ...parts, canWrite: false }), [parts]);
}

/** What is different, drawn as the file is. */
export function Comparison({ host, path, compared }: { host: NoteHost; path: string; compared: Compared }) {
  const ctx = useParts(host, path);
  if (compared.kind === "note") return <NoteChanges compared={compared} ctx={ctx} />;
  if (compared.kind === "table") return <TableChanges compared={compared} host={host} ctx={ctx} />;
  if (compared.kind === "canvas") return <BesideNow then={<CanvasView host={host} canvas={compared.then} changes={compared.changes} />} now={<CanvasView host={host} canvas={compared.now} changes={compared.changes} />} />;
  return <BesideNow then={<DrawingView scene={compared.then} />} now={<DrawingView scene={compared.now} />} />;
}

/** A whole version of a table, canvas, drawing or plain text; a note is drawn by its own page. */
export function WholeVersion({ host, path, source }: { host: NoteHost; path: string; source: string }) {
  const ctx = useParts(host, path);
  const kind = kindOf(path, source);
  const [read, setRead] = useState<{ sheet: Sheet } | { canvas: Canvas } | { scene: string } | "unreadable" | null>(null);
  useEffect(() => {
    let live = true;
    const reading = kind === "table" ? readSheet(host, path, source, true).then((sheet) => ({ sheet }))
      : kind === "drawing" ? host.readDrawing(path, source).then(({ scene }) => ({ scene }))
        : Promise.resolve().then(() => ({ canvas: parseCanvas(source) }));
    if (kind !== "text") reading.then((next) => { if (live) setRead(next); }, () => { if (live) setRead("unreadable"); });
    return () => { live = false; };
  }, [host, path, source, kind]);
  const inline = useCellMarkdown(host, read && read !== "unreadable" && "sheet" in read ? read.sheet.rows : null);
  if (kind === "text") return <pre className="history-text">{source}</pre>;
  if (!read) return <p role="status">{t("history.loadingVersion", "Loading version…")}</p>;
  if (read === "unreadable") return <p className="instruction">{t("history.unreadable", "This version cannot be shown here. It can still be restored.")}</p>;
  if ("canvas" in read) return <CanvasView host={host} canvas={read.canvas} />;
  if ("scene" in read) return <DrawingView scene={read.scene} />;
  const { rows, values } = read.sheet;
  const wide = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const cells = (row: number, Tag: "th" | "td") => Array.from({ length: wide }, (_, column) => <Tag key={column}>
    <CsvCell raw={rows[row][column] ?? ""} value={values[row]?.[column]} inline={inline} ctx={ctx} /></Tag>);
  return <>
    <div className="history-table" tabIndex={0} role="region" aria-label={t("history.whole", "Whole version")}><table>
      {rows.length > 0 && <thead><tr>{cells(0, "th")}</tr></thead>}
      <tbody>{rows.slice(1, 1 + MOST).map((_, index) => <tr key={index}>{cells(index + 1, "td")}</tr>)}</tbody>
    </table></div>
    {rows.length > MOST + 1 && <p className="instruction">{t("history.firstRows", "The first {shown} of {count} rows are shown. Restoring brings back all of them.", { shown: MOST, count: rows.length - 1 })}</p>}
  </>;
}
