import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnnotationMode, getDocument, GlobalWorkerOptions, PermissionFlag, TextLayer, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PageViewport } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { canRedo, canUndo, lastIndex, quoteMarkdown, redo, shown, stepTo, undo, type Steps } from "./annotate-model";
import { fileChanged, fileVersion, useFileVersion } from "./attachment-changes";
import { annotationsOf, findAnnotation, placeText, type PdfAnnotation } from "./pdf-annotations";
import { copyAnnotationLink, kindName } from "./pdf-annotation-list";
import { canAnnotate, type FileTools } from "./file-opening";
import { Colours, FileFrame, useAnchor, useFileMenu, useStrokes, useZoom, Widths, type Colour, type FilePageProps, type Notice, type Tool } from "./file-page";
import { Held, useHeld } from "./held";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { isNotKept } from "./kept-versions";
import type { PopItem } from "./pop-menu";
import { placeBeside, type OpenFile, type Work } from "./open-files";
import { bubble, countOf, curves, HIGHLIGHT_OPACITY, isSigned, linesOf, NO_MARKS, notesFromShapes, onlyAdded, storageOf, textOf, type Box, type PdfMark, type PdfMarks, type Piece, type Quad } from "./pdf-marks";

// The page of a PDF: read as one long roll, and with Annotate the same with
// tools. Highlights, notes and strokes are written into the file as its own
// standard annotations. The file's text and pages are never changed; what
// is new is added after its last byte. Only pages near the window are drawn.

GlobalWorkerOptions.workerSrc = workerUrl;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";
const GAP = 12;
/** The most pixels one page is drawn with; a phone's memory holds a few of these. */
const MOST_PIXELS = 12_000_000;

type Sheet = { viewport: PageViewport };
/** A mark that is in the file already. */
type Saved = PdfAnnotation & { boxes: Box[] };
const savedOf = (viewport: PageViewport, one: PdfAnnotation): Saved => ({ ...one, boxes: one.places.map((place) => boxOf(viewport, place)) });
/** The kinds that can be picked on the page and taken out; a shape around a whole paragraph would catch every tap in it. */
const PICKED = /^(Highlight|Underline|StrikeOut|Squiggly|Text|Ink|FreeText)$/;
type Opened = { task: PDFDocumentLoadingTask; document: PDFDocumentProxy; bytes: Uint8Array<ArrayBuffer>; revision: string | null; sheets: Sheet[]; signed: boolean; /** Its author allows no notes in it. */ forbidden: boolean };

async function openBytes(bytes: Uint8Array<ArrayBuffer>, revision: string | null): Promise<Opened> {
  // The library's worker takes the bytes it is given; these stay to compare the saved file with.
  const task = getDocument({ data: bytes.slice(), useWasm: false, enableXfa: false });
  try {
    const document = await task.promise;
    const sheets = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => ({ viewport: (await document.getPage(index + 1)).getViewport({ scale: 1 }) })));
    return { task, document, bytes, revision, sheets, signed: isSigned(bytes), forbidden: false };
  } catch (error) {
    void task.destroy();
    throw error;
  }
}

async function load(host: NoteHost, path: string): Promise<Opened> {
  const { bytes, revision } = await host.readAttachment!(path).catch(async (error) => {
    // Too large to be written again; it can still be read.
    if ((error as { code?: string } | null)?.code !== "too_large") throw error;
    const url = await host.attachmentUrl(path, "application/pdf");
    try { return { bytes: new Uint8Array(await (await fetch(url.url)).arrayBuffer()), revision: null }; } finally { url.release(); }
  });
  let opened: Opened;
  try { opened = await openBytes(bytes, revision); } catch {
    throw new Error(t("annotate.pdfUnreadable", "This PDF could not be opened. It may be damaged or need a password."));
  }
  const allowed = await opened.document.getPermissions() as Iterable<number> | null;
  opened.forbidden = allowed !== null && !Array.from(allowed).includes(PermissionFlag.MODIFY_ANNOTATIONS);
  return opened;
}

type ToolName = "select" | "highlight" | "note" | "draw";
const TOOLS = (): Tool<ToolName>[] => [
  { id: "select", label: t("annotate.select", "Select"), icon: "pointer" },
  { id: "highlight", label: t("annotate.highlighter", "Highlight"), icon: "highlighter" },
  { id: "note", label: t("annotate.note", "Note"), icon: "comment" },
  { id: "draw", label: t("annotate.draw", "Draw"), icon: "drawing" },
];
const MARKERS = (): Colour[] => [
  { name: t("annotate.yellow", "Yellow"), value: "#FFD60A" }, { name: t("annotate.green", "Green"), value: "#5FD068" },
  { name: t("annotate.blue", "Blue"), value: "#5BB8FF" }, { name: t("annotate.pink", "Pink"), value: "#FF8FB1" },
];
const INKS = (): Colour[] => [
  { name: t("annotate.red", "Red"), value: "#E5342B" }, { name: t("annotate.blue", "Blue"), value: "#1F6FEB" },
  { name: t("annotate.green", "Green"), value: "#1FA34A" }, { name: t("annotate.black", "Black"), value: "#111111" },
];
const POINTS = [1, 2, 4];
/** Strokes begun this soon after the last one belong to the same drawing: a word is one mark, not ten. */
const TOGETHER_MS = 1200;

const point = (viewport: PageViewport, x: number, y: number) => viewport.convertToPdfPoint(x, y) as [number, number];
const quadOf = (viewport: PageViewport, { left, top, right, bottom }: Box): Quad =>
  [...point(viewport, left, top), ...point(viewport, right, top), ...point(viewport, left, bottom), ...point(viewport, right, bottom)] as Quad;
function boxOf(viewport: PageViewport, places: ArrayLike<number>): Box {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let at = 0; at + 1 < places.length; at += 2) {
    const [x, y] = viewport.convertToViewportPoint(places[at], places[at + 1]);
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
  }
  return box;
}
const holds = (box: Box, x: number, y: number, room = 0) => x >= box.left - room && x <= box.right + room && y >= box.top - room && y <= box.bottom + room;

/** A start and curves in PDF space as an SVG path. */
function pathOf(viewport: PageViewport, line: number[]): string {
  const at = (index: number) => viewport.convertToViewportPoint(line[index], line[index + 1]).map((value: number) => value.toFixed(2)).join(" ");
  let path = `M${at(4)}`;
  for (let index = 6; index + 5 < line.length; index += 6) path += `C${at(index)} ${at(index + 2)} ${at(index + 4)}`;
  return path;
}

function boxesOfMark(viewport: PageViewport, mark: PdfMark): Box[] {
  if (mark.kind === "highlight") return mark.quads.map((quad) => boxOf(viewport, quad));
  return [boxOf(viewport, mark.kind === "note" ? bubble(mark).slice(4) : mark.points)];
}

const MarkShapes = memo(function MarkShapes({ marks, viewport }: { marks: PdfMark[]; viewport: PageViewport }) {
  return <>{marks.map((mark, index) => mark.kind === "highlight"
    ? <g key={index} data-pdf-mark="highlight" fill={mark.color} fillOpacity={HIGHLIGHT_OPACITY}>{mark.quads.map((quad, part) => {
      const box = boxOf(viewport, quad);
      return <rect key={part} x={box.left} y={box.top} width={box.right - box.left} height={box.bottom - box.top} />;
    })}</g>
    : mark.kind === "note" ? <path key={index} data-pdf-mark="note" className="annotate-bubble" d={pathOf(viewport, bubble(mark))} fill={mark.color} />
      : <path key={index} data-pdf-mark="ink" d={pathOf(viewport, curves(mark.points))} fill="none" stroke={mark.color} strokeWidth={mark.width} strokeLinecap="round" strokeLinejoin="round" />)}</>;
});

type PageProps = {
  document: PDFDocumentProxy; number: number; viewport: PageViewport; fit: number;
  /** Zoom once it rests; the page is drawn anew at it. */
  zoom: number;
  scroller: HTMLElement;
  marks: PdfMark[];
  /** Changes when a saved mark of this page is taken out or put back. */
  removed: string;
  onSaved: (page: number, saved: Saved[]) => void;
};

/** One page: a sized sheet always, its picture and words only near the window. */
const Page = memo(function Page({ document, number, viewport, fit, zoom, scroller, marks, removed, onSaved }: PageProps) {
  const box = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  const [bare, setBare] = useState<Saved[]>([]);
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { root: scroller, rootMargin: "80% 0px" });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, [scroller]);
  useEffect(() => {
    if (!near) return;
    let live = true;
    let stop: (() => void) | undefined;
    // A page only passed by on the way is not drawn.
    const timer = window.setTimeout(async () => {
      try {
        const page = await document.getPage(number);
        const wanted = fit * zoom * Math.min(3, window.devicePixelRatio || 1);
        const scale = Math.min(wanted, Math.sqrt(MOST_PIXELS / (viewport.width * viewport.height)));
        const sized = page.getViewport({ scale });
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.ceil(sized.width);
        canvas.height = Math.ceil(sized.height);
        const render = page.render({ canvas, viewport: sized, annotationMode: AnnotationMode.ENABLE_STORAGE });
        stop = () => render.cancel();
        await render.promise;
        // The old picture stays until the new one is whole.
        if (live) { free(picture.current); picture.current?.replaceChildren(canvas); setFailed(false); }
        else canvas.width = canvas.height = 0;
      } catch { if (live) setFailed(true); }
    }, 60);
    return () => { live = false; window.clearTimeout(timer); stop?.(); };
  }, [near, document, number, viewport, fit, zoom, removed]);
  useEffect(() => {
    if (near) return;
    const held = picture.current;
    free(held);
    held?.replaceChildren();
  }, [near]);
  useEffect(() => {
    if (!near) return;
    let live = true;
    const container = words.current!;
    let layer: TextLayer | undefined;
    void document.getPage(number).then(async (page) => {
      if (!live) return;
      // Made beside the page and put in whole: each word is measured, and in the page every one of them would lay the whole app out again.
      const made = window.document.createElement("div");
      layer = new TextLayer({ textContentSource: page.streamTextContent(), container: made, viewport });
      const [found] = await Promise.all([page.getAnnotations(), layer.render()]);
      if (!live) return;
      container.replaceChildren(...Array.from(made.childNodes));
      container.dataset.ready = "";
      const saved = annotationsOf(found, number).filter(({ kind }) => PICKED.test(kind)).map((one) => savedOf(viewport, one));
      onSaved(number, saved);
      setBare(saved.filter((one) => one.bare));
    }).catch(() => undefined);
    return () => { live = false; layer?.cancel(); container.replaceChildren(); delete container.dataset.ready; };
  }, [near, document, number, viewport, onSaved]);
  const { width, height } = viewport;
  const [highlights, rest] = useMemo(() => [marks.filter(({ kind }) => kind === "highlight"), marks.filter(({ kind }) => kind !== "highlight")], [marks]);
  return <div ref={box} className="annotate-page" data-page={number} data-near={near ? "" : undefined} role="group" aria-label={t("annotate.pageNumber", "Page {page}", { page: number })}
    style={{ width: `calc(${width * fit}px * var(--zoom, 1))`, height: `calc(${height * fit}px * var(--zoom, 1))` }}>
    <div ref={picture} className="annotate-page-picture" />
    <div ref={words} className="textLayer" style={{ "--total-scale-factor": `calc(${fit} * var(--zoom, 1))` } as React.CSSProperties} />
    {/* A highlight mixes with the words under it; a note and a drawing cover them. */}
    <svg className="annotate-mixed" viewBox={`0 0 ${width} ${height}`} aria-hidden="true"><MarkShapes marks={highlights} viewport={viewport} /></svg>
    <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {/* A note another program saved without a picture of its own. */}
      {bare.filter(({ id }) => !removed.includes(`${id} `)).map(({ id, boxes: [at] }) => <path key={id} className="annotate-bubble" fill="#FFD60A" transform={`translate(${at.left} ${at.top})`} d="M4 0h14a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4h-7l-6 5v-5h-1a4 4 0 0 1-4-4v-7a4 4 0 0 1 4-4z" />)}
      {rest.length > 0 && <MarkShapes marks={rest} viewport={viewport} />}
    </svg>
    {failed && <p role="alert">{t("annotate.pageFailed", "This page could not be drawn.")}</p>}
  </div>;
});

/** Gives a canvas's memory back at once. */
function free(holder: HTMLElement | null) {
  holder?.querySelectorAll("canvas").forEach((canvas) => { canvas.width = canvas.height = 0; });
}

// ---- The words under a pointer ----

type Word = { node: Text; page: number; box: DOMRect; upright: boolean };
type Caret = { word: number; offset: number };

/** The drawn words of the page `sheet` with where they are now. */
function wordsOf(sheet: HTMLElement): Word[] {
  const page = Number(sheet.dataset.page);
  const words: Word[] = [];
  const walk = document.createTreeWalker(sheet.querySelector(".textLayer")!, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const box = node.parentElement!.getBoundingClientRect();
    if (node.data && box.width > 0 && box.height > 0) words.push({ node, page, box, upright: box.width >= box.height || node.data.length < 3 });
  }
  return words;
}

/** The place between two letters nearest to a point. */
function caretAt(words: Word[], x: number, y: number): Caret | null {
  let best = -1;
  let least = Infinity;
  words.forEach(({ box, node }, index) => {
    if (!node.data.trim()) return;
    const across = Math.max(box.left - x, 0, x - box.right);
    const down = Math.max(box.top - y, 0, y - box.bottom);
    // Along the line counts little: past its end still means that line.
    const distance = down * 4 + across;
    if (distance < least) { least = distance; best = index; }
  });
  if (best < 0) return null;
  const { node, box, upright } = words[best];
  const length = node.data.length;
  if (!upright) return { word: best, offset: Math.round(Math.max(0, Math.min(1, (y - box.top) / box.height)) * length) };
  const range = document.createRange();
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    range.setStart(node, middle);
    range.setEnd(node, middle + 1);
    const letter = range.getBoundingClientRect();
    if (x > letter.left + letter.width / 2) low = middle + 1; else high = middle;
  }
  return { word: best, offset: low };
}

/** The words between two places, each with its box on its own page (in points, down is down). */
function piecesBetween(words: Word[], a: Caret, b: Caret, scale: number): Piece[] {
  const [from, to] = a.word < b.word || (a.word === b.word && a.offset <= b.offset) ? [a, b] : [b, a];
  const range = document.createRange();
  const pieces: Piece[] = [];
  const sheets = new Map<number, DOMRect>();
  for (let index = from.word; index <= to.word; index += 1) {
    const { node, page } = words[index];
    const start = index === from.word ? from.offset : 0;
    const end = index === to.word ? to.offset : node.data.length;
    if (start >= end) continue;
    range.setStart(node, start);
    range.setEnd(node, end);
    const box = range.getBoundingClientRect();
    if (!sheets.has(page)) sheets.set(page, node.parentElement!.closest(".annotate-page")!.getBoundingClientRect());
    const sheet = sheets.get(page)!;
    pieces.push({ page, text: node.data.slice(start, end), left: (box.left - sheet.left) / scale, right: (box.right - sheet.left) / scale, top: (box.top - sheet.top) / scale, bottom: (box.bottom - sheet.top) / scale });
  }
  return pieces;
}

/** The words the browser's own selection covers. */
function selectedPieces(root: HTMLElement, scale: number): Piece[] {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return [];
  const words = Array.from(root.querySelectorAll<HTMLElement>(".annotate-page[data-near]")).flatMap(wordsOf).filter(({ node }) => range.intersectsNode(node));
  if (!words.length) return [];
  const last = words[words.length - 1].node;
  return piecesBetween(words, { word: 0, offset: range.startContainer === words[0].node ? range.startOffset : 0 },
    { word: words.length - 1, offset: range.endContainer === last ? range.endOffset : last.data.length }, scale);
}

/** The words whose middle lies in one of `boxes` of a page. */
function piecesIn(sheet: HTMLElement, boxes: Box[], scale: number): Piece[] {
  const words = wordsOf(sheet);
  const pieces: Piece[] = [];
  words.forEach((word, index) => {
    let start = -1;
    for (let offset = 0; offset <= word.node.data.length; offset += 1) {
      const [letter] = offset < word.node.data.length ? piecesBetween(words, { word: index, offset }, { word: index, offset: offset + 1 }, scale) : [];
      const inside = letter && boxes.some((box) => holds(box, (letter.left + letter.right) / 2, (letter.top + letter.bottom) / 2));
      if (inside && start < 0) start = offset;
      if (!inside && start >= 0) { pieces.push(...piecesBetween(words, { word: index, offset: start }, { word: index, offset }, scale)); start = -1; }
    }
  });
  return pieces;
}

// ---- The editor ----

/** What the card above the page is about. */
type Card =
  | { kind: "new"; page: number; at: [number, number]; right: [number, number]; up: [number, number]; text: string }
  | { kind: "mark"; index: number; text: string }
  | { kind: "saved"; saved: Saved; text: string }
  | { kind: "words"; pieces: Piece[] };

type PdfState = {
  opened: Opened;
  steps: Steps<PdfMarks>;
  tool: ToolName;
  marker: string;
  ink: string;
  size: number;
  card: Card | null;
  notice: Notice | null;
};

const copySaved = (name: string) => t("annotate.copiedHistory", "Saved as a copy, {name}. The original could not be stored in the version history here, so it was not written over.", { name });

/** The open document and the marks on it, which go on when the page is not shown. */
let works = 0;
class PdfWork implements Work {
  readonly id = works += 1;
  readonly held: Held<PdfState>;
  /** The marks in the file, by page, as far as pages were drawn. */
  readonly saved = new Map<number, Saved[]>();
  constructor(readonly file: OpenFile, readonly tools: FileTools, opened: Opened, /** Of the bytes read. */ public version: number) {
    this.held = new Held<PdfState>({ opened, steps: { states: [NO_MARKS], at: 0 }, tool: "select", marker: "#FFD60A", ink: "#E5342B", size: 1, card: null, notice: null },
      ({ steps, card }) => {
        const { marks, removed } = shown(steps);
        file.set({ unsaved: marks.length + removed.length > 0 || (card?.kind === "new" && Boolean(card.text.trim())) });
      });
  }

  change(next: PdfMarks): void { this.held.set({ notice: null, steps: stepTo(this.held.now.steps, next) }); }

  /** Takes in the note being written. */
  finishCard(): void {
    const { card, steps, marker } = this.held.now;
    const now = shown(steps);
    if (card?.kind === "new" && card.text.trim()) {
      const { page, at, right, up, text } = card;
      this.change({ ...now, marks: [...now.marks, { kind: "note", page, color: marker, at, right, up, text: text.trim() }] });
    } else if (card?.kind === "mark") {
      const mark = now.marks[card.index];
      const text = card.text.trim();
      if (mark?.kind === "note" && text && text !== mark.text) this.change({ ...now, marks: now.marks.map((one, index) => index === card.index ? { ...mark, text } : one) });
    }
    this.held.set({ card: null });
  }

  /** Another card, or none. What was typed into the one before is taken in first. */
  show(next: (() => Card | null) | null): void {
    this.finishCard();
    if (next) this.held.set({ card: next() });
  }

  async save(follow: boolean, asNew = false): Promise<boolean> {
    const { file, tools: { host } } = this;
    if (file.state.busy) return false;
    this.finishCard();
    const { opened, steps } = this.held.now;
    const { path } = file.state;
    const marks = shown(steps);
    const storage = opened.document.annotationStorage;
    // A file that is gone is not written again under its name: that may be somebody's wish.
    let copy = asNew || file.state.gone;
    let notKept = false;
    file.set({ busy: true });
    this.held.set({ notice: null });
    const keys: string[] = [];
    try {
      storageOf({ marks: marks.marks, removed: [] }).forEach((entry, index) => {
        const key = `pdfjs_internal_editor_new_${index}`;
        storage.setValue(key, entry);
        keys.push(key);
      });
      const bytes = new Uint8Array(await opened.document.saveDocument()) as Uint8Array<ArrayBuffer>;
      const notes = notesFromShapes(bytes, opened.bytes.length);
      const wrong = () => new Error(t("annotate.pdfRefused", "The marked PDF did not pass its check, so nothing was saved."));
      if (!onlyAdded(opened.bytes, bytes) || notes !== marks.marks.filter(({ kind }) => kind === "note").length) throw wrong();
      // Read back as any reader would before it takes the file's place.
      const next = await openBytes(bytes, "").catch(() => { throw wrong(); });
      let target = path;
      try {
        if (next.sheets.length !== opened.sheets.length || await marksIn(next, marks) !== await marksIn(opened, marks) + countOf(marks) - marks.removed.length) throw wrong();
        if (!copy) {
          try { next.revision = await this.writeOver(path, bytes); } catch (error) {
            if (!isNotKept(error)) throw error;
            copy = notKept = true;
          }
        }
        if (copy) {
          const name = nameOf(path).replace(/(\.pdf)?$/i, " (marked).pdf");
          target = (await host.importAttachment!({ bytes, ...await placeBeside(host, path, name) })).path;
          next.revision = (await host.readAttachment!(target)).revision;
        }
      } catch (error) { void next.task.destroy(); throw error; }
      fileChanged(target);
      file.stamp = null;
      this.version = fileVersion(target);
      this.saved.clear();
      const text = notKept ? copySaved(nameOf(target)) : copy ? t("annotate.savedAs", "Saved as {name}.", { name: nameOf(target) }) : t("annotate.savedPdf", "Saved in {name}. Other programs show these marks too.", { name: nameOf(target) });
      this.held.set({ opened: next, steps: { states: [NO_MARKS], at: 0 }, notice: { text } });
      this.file.set({ pdf: next.document });
      if (notKept && !follow) this.tools.say(text);
      // The document before is let go once its pages are off the screen.
      window.setTimeout(() => void opened.task.destroy(), 1000);
      if (target !== path) { file.set({ gone: false }); if (follow) this.tools.goOn(file, target); }
      this.tools.filesChanged();
      return true;
    } catch (error) {
      this.held.set({ notice: isConflict(error) ? {
        alert: true, text: t("annotate.changedElsewhere", "{name} was changed elsewhere meanwhile, so it was not written over.", { name: nameOf(path) }),
        actions: [{ label: t("annotate.saveAsNew", "Save as another file"), run: () => void this.save(true, true) }],
      } : { alert: true, text: errorMessage(error) } });
      return false;
    } finally {
      for (const key of keys) storage.remove(key);
      file.set({ busy: false });
    }
  }

  /** Writes the marked PDF into the file itself. Refused with `original_not_kept` where what it replaces cannot be stored first. */
  private async writeOver(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const { host } = this.tools;
    const { opened } = this.held.now;
    const request = { path, bytes, expectedRevision: opened.revision! };
    try { return await host.replaceAttachment!(request); } catch (error) {
      // A copy made earlier for that reason goes on being written: its original lies beside it, whole.
      const stem = isNotKept(error) && /^(.*) \(marked\)(?: \d+)?\.pdf$/i.exec(path);
      const original = stem && await host.readAttachment!(`${stem[1]}.pdf`).catch(() => null);
      if (!original || !onlyAdded(original.bytes, opened.bytes)) throw error;
      return host.replaceAttachment!({ ...request, ownCopy: true });
    }
  }

  moved(from: string, to: string): void { if (this.file.state.path === from) this.version = fileVersion(to); }
  release(): void { void this.held.now.opened.task.destroy(); }
}

/** Keyed by the file, not by its name: a new name changes nothing here. */
export default function PdfPage({ file, canWrite, tools }: FilePageProps) {
  const { path, unsaved, busy } = file.state;
  const version = useFileVersion(path);
  const [work, setWork] = useState(() => file.work as PdfWork | null);
  const [unread, setUnread] = useState<string | null>(null);
  useEffect(() => file.attach(), [file]);
  const stale = !work || (work.version !== version && !unsaved && !busy);
  useEffect(() => {
    // Given up: the file is read as it is.
    if (work && file.work !== work) { setWork(null); return; }
    if (!stale) return;
    let wanted = true;
    setUnread(null);
    load(tools.host, path).then((opened) => {
      // Marks were begun on the pages shown before: those stay, and saving will say what happened.
      if (!wanted || file.state.unsaved || file.state.busy) { void opened.task.destroy(); return; }
      const next = new PdfWork(file, tools, opened, version);
      file.work?.release();
      file.work = next;
      file.set({ pdf: opened.document });
      setWork(next);
    }, (error) => { if (wanted) setUnread(errorMessage(error)); });
    return () => { wanted = false; };
  }, [file, file.work, tools, work, stale, path, version]);
  const { items, notice } = useFileMenu(file, tools);
  if (work) return <PdfRoll key={work.id} file={file} work={work} tools={tools} canWrite={canWrite} items={items} said={notice} />;
  return <FileFrame file={file} tools={tools} canWrite={canWrite} title={nameOf(path)} annotating={false} onAnnotate={null} savable={false} busy={false} history={{ undo: null, redo: null }} zoom={null}
    onSave={() => {}} toolList={[]} tool="" onTool={() => {}} choices={null} notices={[...(unread ? [{ alert: true, text: unread }] : []), ...(notice ? [notice] : [])]} menu={items}>
    {!unread && <p className="file-loading" role="status">{t("attachments.pdfLoading", "Loading PDF…")}</p>}
  </FileFrame>;
}

function PdfRoll({ file, work, tools, canWrite, items, said }: { file: OpenFile; work: PdfWork; tools: FileTools; canWrite: boolean; items: PopItem[]; said: Notice | null }) {
  const { held } = work;
  const { path, annotating, unsaved, busy, gone, go } = file.state;
  const { opened, steps, tool: chosen, marker, ink, size, card, notice } = useHeld(held);
  const { document: pdf, sheets } = opened;
  const now = shown(steps);
  const markable = canWrite && canAnnotate(tools.host) && opened.revision !== null;
  /** Without the tools it is read: words can be selected, and marks looked at. */
  const tool: ToolName = annotating ? chosen : "select";
  /** The marks at this moment: closing a card may just have changed them. */
  const latest = () => shown(held.now.steps);
  const setNotice = (next: Notice | null) => held.set({ notice: next });
  const change = (next: PdfMarks) => work.change(next);
  const finishCard = () => work.finishCard();
  const [page, setPage] = useState(Math.min(go?.page ?? file.anchor?.shown ?? (file.anchor?.page ?? 0) + 1, sheets.length));
  const [room, setRoom] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const liveShape = useRef<SVGPathElement | null>(null);
  const cancelStroke = useRef(() => {});
  const zoom = useZoom({ scroller, content, ready: room > 0, first: file.zoom, onPinch: () => cancelStroke.current(), settled: (value) => { file.zoom = value; } });
  const widest = useMemo(() => sheets.reduce((most, { viewport }) => Math.max(most, viewport.width), 1), [sheets]);
  const fit = room ? Math.min((room - 2 * GAP) / widest, 1.5) : 1;
  const scale = () => fit * zoom.now.current;
  const remember = useAnchor(file, scroller, () => content.current?.children ?? [], room ? fit : null);

  useEffect(() => {
    const surface = scroller.current!;
    setBox(surface);
    const measure = () => { if (surface.clientWidth) setRoom(surface.clientWidth); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(surface);
    return () => watch.disconnect();
  }, []);
  const sheetAt = useCallback((number: number) => content.current?.querySelector<HTMLElement>(`[data-page="${number}"]`) ?? null, []);
  const goTo = useCallback((number: number) => {
    const sheet = sheetAt(number);
    if (sheet) scroller.current!.scrollTop += sheet.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top - GAP;
  }, [sheetAt]);
  const ready = room > 0;
  useEffect(() => {
    if (!ready || !box || !go) return;
    goTo(Math.min(go.page, sheets.length));
    const { annotation } = go;
    if (!annotation) { file.set({ go: null }); return; }
    let live = true;
    void findAnnotation(pdf, { page: go.page, annotation }).then((one) => {
      if (!live) return;
      file.set({ go: null });
      if (!one || latest().removed.some(({ id }) => id === one.id)) {
        held.set({ card: null, notice: { alert: true, text: t("annotate.linkGone", "This annotation is no longer in {name}. Page {page} is shown instead.", { name: nameOf(file.state.path), page: Math.min(go.page, sheets.length) }) } });
        return;
      }
      const saved = savedOf(sheets[one.page - 1].viewport, one);
      const surface = scroller.current;
      const sheet = sheetAt(one.page)?.getBoundingClientRect();
      if (surface && sheet) {
        const room = surface.getBoundingClientRect();
        // Below the card, which covers the top of the page.
        surface.scrollTop += sheet.top + saved.boxes[0].top * scale() - room.top - room.height * .45;
        surface.scrollLeft += sheet.left + (saved.boxes[0].left + saved.boxes[0].right) / 2 * scale() - room.left - room.width / 2;
      }
      held.set({ notice: null });
      work.show(() => ({ kind: "saved", saved, text: saved.comment }));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, box, goTo, go, file, sheets.length, pdf]);
  const seen = useRef(0);
  const onScroll = () => {
    remember();
    if (seen.current) return;
    seen.current = requestAnimationFrame(() => {
      seen.current = 0;
      const pages = content.current?.children;
      if (!pages || !scroller.current) return;
      // The page a third of the way down the window.
      const line = scroller.current.getBoundingClientRect().top + scroller.current.clientHeight / 3;
      let low = 0;
      let high = pages.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (pages[middle].getBoundingClientRect().bottom < line) low = middle + 1; else high = middle;
      }
      setPage(low + 1);
      if (file.anchor) file.anchor.shown = low + 1;
    });
  };
  useEffect(() => () => cancelAnimationFrame(seen.current), []);

  const byPage = useRef(new Map<number, PdfMark[]>());
  const marksOf = useMemo(() => {
    const next = new Map<number, PdfMark[]>();
    for (const mark of now.marks) next.set(mark.page, [...(next.get(mark.page) ?? []), mark]);
    // A page whose marks did not change keeps its list, and is not drawn again.
    for (const [number, list] of next) {
      const old = byPage.current.get(number);
      if (old?.length === list.length && old.every((mark, index) => mark === list[index])) next.set(number, old);
    }
    byPage.current = next;
    return next;
  }, [now.marks]);
  const none = useMemo<PdfMark[]>(() => [], []);
  // What was taken out is not drawn: the library leaves out what its storage names as deleted.
  const storage = pdf.annotationStorage;
  const applied = useRef<{ pdf: PDFDocumentProxy; keys: string[] }>({ pdf, keys: [] });
  if (applied.current.pdf !== pdf || applied.current.keys.join() !== now.removed.map(({ id }) => id).join()) {
    if (applied.current.pdf === pdf) for (const id of applied.current.keys) storage.remove(`pdfjs_internal_editor_gone_${id}`);
    for (const one of storageOf({ marks: [], removed: now.removed })) storage.setValue(`pdfjs_internal_editor_gone_${one.id}`, one);
    applied.current = { pdf, keys: now.removed.map(({ id }) => id) };
  }

  const add = (...marks: PdfMark[]) => change({ ...latest(), marks: [...latest().marks, ...marks] });
  const onSaved = useCallback((number: number, list: Saved[]) => { work.saved.set(number, list); }, [work]);

  const highlight = (pieces: Piece[]) => {
    const marks: PdfMark[] = [];
    for (const number of new Set(pieces.map((piece) => piece.page))) {
      const own = pieces.filter((piece) => piece.page === number);
      const { viewport } = sheets[number - 1];
      const quads = linesOf(own.filter(({ text }) => text.trim())).map((line) => quadOf(viewport, line));
      if (quads.length) marks.push({ kind: "highlight", page: number, color: marker, quads, text: textOf(own) });
    }
    finishCard();
    if (marks.length) add(...marks);
    document.getSelection()?.removeAllRanges();
  };
  async function copyQuote(text: string, number: number, saved?: Saved) {
    finishCard();
    try {
      if (!text) throw new Error(t("annotate.noWords", "No words were found there to quote."));
      await navigator.clipboard.writeText(quoteMarkdown(text, path, number, saved && placeText(saved)));
      document.getSelection()?.removeAllRanges();
      setNotice({ text: t("annotate.quoteCopied", "Copied as a quote with a link to page {page}. Paste it into a note.", { page: number }) });
    } catch (error) { setNotice({ alert: true, text: errorMessage(error) }); }
  }
  async function copyLink(saved: Saved) {
    try {
      await copyAnnotationLink(path, saved);
      setNotice({ text: t("annotate.linkCopied", "Link copied. Paste it into any note.") });
    } catch { setNotice({ alert: true, text: t("annotate.linkFailed", "The link could not be copied.") }); }
  }

  /** The mark at a place: one just made first, then one in the file. */
  function markAt(sheet: HTMLElement, x: number, y: number, touch: boolean): Card | null {
    const number = Number(sheet.dataset.page);
    const { viewport } = sheets[number - 1];
    // Less around a highlight: the line above and the one below may have their own.
    const reach = (touch ? 12 : 4) / scale();
    const { marks, removed } = latest();
    const index = lastIndex(marks, (mark) => mark.page === number && boxesOfMark(viewport, mark).some((part) => holds(part, x, y, mark.kind === "highlight" ? reach / 4 : reach)));
    if (index >= 0) return { kind: "mark", index, text: marks[index].kind === "note" ? (marks[index] as { text: string }).text : "" };
    const list = work.saved.get(number) ?? [];
    const old = list[lastIndex(list, (one) => !removed.some(({ id }) => id === one.id) && one.boxes.some((part) => holds(part, x, y, one.kind === "Highlight" ? reach / 4 : reach)))];
    return old ? { kind: "saved", saved: old, text: old.comment } : null;
  }
  const inSheet = (sheet: HTMLElement, event: { clientX: number; clientY: number }): [number, number] => {
    const rect = sheet.getBoundingClientRect();
    return [Math.max(0, Math.min(rect.width, event.clientX - rect.left)) / scale(), Math.max(0, Math.min(rect.height, event.clientY - rect.top)) / scale()];
  };

  const [liveOn, setLiveOn] = useState<{ page: number; color: string; width: number; fill: boolean } | null>(null);
  const group = useRef({ number: 0, ended: 0 });
  const showLive = (d: string) => liveShape.current?.setAttribute("d", d);

  cancelStroke.current = useStrokes(content, scroller, ready && !busy, (event) => {
    const sheet = (event.target as Element).closest<HTMLElement>(".annotate-page");
    if (tool === "select" || !sheet) return null;
    const number = Number(sheet.dataset.page);
    const { viewport } = sheets[number - 1];
    const start = inSheet(sheet, event);
    if (tool === "note") {
      return { move() {}, cancel() {}, end() {
        const at = point(viewport, ...start);
        const away = (x: number, y: number): [number, number] => { const [a, b] = point(viewport, start[0] + x, start[1] + y); return [a - at[0], b - at[1]]; };
        work.show(() => {
          const hit = markAt(sheet, start[0], start[1], event.pointerType === "touch");
          return hit?.kind === "mark" && latest().marks[hit.index].kind === "note" || hit?.kind === "saved" && hit.saved.kind === "Text" ? hit
            : { kind: "new", page: number, at, right: away(1, 0), up: away(0, -1), text: "" };
        });
      } };
    }
    finishCard();
    if (tool === "draw") {
      const points = start.map((value) => Math.round(value * 100) / 100);
      const width = POINTS[size];
      setLiveOn({ page: number, color: ink, width, fill: false });
      let d = `M${points[0]} ${points[1]}l.01 0`;
      let frame = requestAnimationFrame(() => { frame = 0; showLive(d); });
      if (performance.now() - group.current.ended > TOGETHER_MS) group.current.number += 1;
      const own = group.current.number;
      const least = 1 / scale();
      return {
        move(events) {
          for (const one of events) {
            const [x, y] = inSheet(sheet, one).map((value) => Math.round(value * 100) / 100);
            const [lastX, lastY] = points.slice(-2);
            if (Math.hypot(x - lastX, y - lastY) < least) continue;
            d += points.length === 2 ? `L${(lastX + x) / 2} ${(lastY + y) / 2}` : `Q${lastX} ${lastY} ${(lastX + x) / 2} ${(lastY + y) / 2}`;
            points.push(x, y);
          }
          if (!frame) frame = requestAnimationFrame(() => { frame = 0; showLive(d); });
        },
        end() {
          cancelAnimationFrame(frame);
          group.current.ended = performance.now();
          const places: number[] = [];
          for (let at = 0; at < points.length; at += 2) places.push(...point(viewport, points[at], points[at + 1]).map((value) => Math.round(value * 100) / 100));
          add({ kind: "ink", page: number, color: ink, width, points: places, group: own });
          setLiveOn(null);
        },
        cancel() { cancelAnimationFrame(frame); setLiveOn(null); },
      };
    }
    // Highlight: the words between where the pointer went down and where it is.
    const words = wordsOf(sheet);
    const from = caretAt(words, event.clientX, event.clientY);
    if (!from) { setNotice({ text: t("annotate.noText", "No text was found on this page to highlight. Use Draw to mark it by hand.") }); return null; }
    let to = from;
    let frame = 0;
    setLiveOn({ page: number, color: marker, width: 0, fill: true });
    const pieces = () => piecesBetween(words, from, to, scale());
    const show = () => { frame = 0; showLive(linesOf(pieces().filter(({ text }) => text.trim())).map(({ left, top, right, bottom }) => `M${left} ${top}H${right}V${bottom}H${left}z`).join("")); };
    return {
      move(events) {
        const { clientX, clientY } = events[events.length - 1];
        to = caretAt(words, clientX, clientY) ?? to;
        if (!frame) frame = requestAnimationFrame(show);
      },
      end() {
        cancelAnimationFrame(frame);
        setLiveOn(null);
        const found = pieces();
        if (found.length) highlight(found);
        else work.show(() => markAt(sheet, start[0], start[1], event.pointerType === "touch"));
      },
      cancel() { cancelAnimationFrame(frame); setLiveOn(null); },
    };
  });

  // Words the reader selected themselves, with the browser's own handles on a phone.
  useEffect(() => {
    if (tool !== "select") return;
    let timer = 0;
    const look = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const pieces = content.current ? selectedPieces(content.current, scale()) : [];
        if (pieces.some(({ text }) => text.trim())) work.show(() => ({ kind: "words", pieces }));
        else if (held.now.card?.kind === "words") held.set({ card: null });
      }, 150);
    };
    document.addEventListener("selectionchange", look);
    return () => { window.clearTimeout(timer); document.removeEventListener("selectionchange", look); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, fit, work]);

  function onClick(event: React.MouseEvent) {
    if (tool !== "select" || !document.getSelection()?.isCollapsed) return;
    const sheet = (event.target as Element).closest<HTMLElement>(".annotate-page");
    if (sheet) work.show(() => markAt(sheet, ...inSheet(sheet, event), (event.nativeEvent as PointerEvent).pointerType === "touch"));
  }

  function remove() {
    if (card?.kind === "mark") {
      const mark = now.marks[card.index];
      // A drawing goes as one, as it will once it is in the file.
      change({ ...now, marks: now.marks.filter((one, index) => index !== card.index && !(mark.kind === "ink" && one.kind === "ink" && one.group === mark.group)) });
    } else if (card?.kind === "saved") {
      const { id, popup, page: number } = card.saved;
      change({ ...now, removed: [...now.removed, { id, popup, page: number }] });
    }
    held.set({ card: null });
  }

  const notices: Notice[] = [];
  if (notice) notices.push(notice);
  if (said) notices.push(said);
  if (gone) notices.push({ alert: true, text: unsaved ? t("annotate.gone", "{name} was deleted or moved elsewhere. Its marks are still here: Save puts them in another file.", { name: nameOf(path) })
    : t("annotate.goneRead", "{name} is not in the vault any more.", { name: nameOf(path) }) });
  if (opened.signed && unsaved) notices.push({ text: t("annotate.signed", "This PDF is signed. The marks come after the signature, so some programs will say the file was changed since.") });
  // These do not come or go with a stroke: that would move the page under the finger.
  if (tool === "note" && !now.marks.some(({ kind }) => kind === "note") && !card && !notice) notices.push({ text: t("annotate.noteHint", "Tap the place the note is about.") });
  if (tool === "highlight" && !unsaved && !notice) notices.push({ text: t("annotate.highlightHint", "Drag over the words to highlight.") });

  const history = {
    undo: canUndo(steps) ? () => { finishCard(); held.set({ steps: undo(held.now.steps) }); } : null,
    redo: canRedo(steps) ? () => { finishCard(); held.set({ steps: redo(held.now.steps) }); } : null,
  };
  const choices = tool === "draw" ? <><Colours colours={INKS()} value={ink} onChange={(next) => held.set({ ink: next })} /><Widths value={size} onChange={(next) => held.set({ size: next })} /></>
    : <Colours colours={MARKERS()} value={marker} onChange={(next) => held.set({ marker: next })} />;
  const annotate = (on: boolean) => {
    finishCard();
    if (on && opened.forbidden) { setNotice({ alert: true, text: t("annotate.pdfForbidden", "The author of this PDF does not allow notes in it.") }); file.set({ annotating: false }); return; }
    file.set({ annotating: on });
  };
  // Asked for from a note.
  useEffect(() => { if (annotating && (opened.forbidden || !markable)) annotate(!markable ? false : true); });
  const step = (by: 1 | -1) => goTo(Math.max(1, Math.min(sheets.length, page + by)));
  return <FileFrame file={file} tools={tools} canWrite={canWrite} title={nameOf(path)} annotating={annotating} onAnnotate={markable ? annotate : null} savable={unsaved} busy={busy} history={history} zoom={{ value: zoom.value, step: zoom.step }}
    onSave={() => void work.save(true)} toolList={TOOLS()} tool={tool} onTool={(next) => { finishCard(); document.getSelection()?.removeAllRanges(); held.set({ tool: next, notice: null }); }} choices={choices} notices={notices}
    menu={items} onStep={sheets.length > 1 ? step : undefined}
    detail={sheets.length > 1 ? <PageField page={page} total={sheets.length} onGo={goTo} /> : undefined}>
    <div ref={scroller} className="annotate-stage" onScroll={onScroll} onClick={onClick} data-tool={tool}>
      <div ref={content} className="annotate-pages" data-tool={tool}>
        {box && ready && sheets.map(({ viewport }, index) => <PageSlot key={index} lit={card?.kind === "saved" && card.saved.page === index + 1 ? card.saved.boxes : null} live={liveOn?.page === index + 1 ? liveOn : null} shape={liveShape} viewport={viewport}>
          <Page document={pdf} number={index + 1} viewport={viewport} fit={fit} zoom={zoom.value} scroller={box}
            marks={marksOf.get(index + 1) ?? none} removed={now.removed.filter((one) => one.page === index + 1).map(({ id }) => `${id} `).join("")} onSaved={onSaved} />
        </PageSlot>)}
      </div>
    </div>
    {card && <CardView card={card} reading={!annotating} markable={markable && !opened.forbidden} mark={card.kind === "mark" ? now.marks[card.index] : undefined} onText={(text) => held.set({ card: { ...card, text } as Card })} onDone={finishCard} onRemove={remove}
      onHighlight={() => { if (card.kind === "words") highlight(card.pieces); }}
      onQuote={() => {
        if (card.kind === "words") { void copyQuote(textOf(card.pieces), card.pieces.find(({ text }) => text.trim())!.page); return; }
        if (card.kind === "mark") { const mark = now.marks[card.index]; void copyQuote(mark.kind === "ink" ? "" : mark.text, mark.page); return; }
        if (card.kind !== "saved") return;
        const sheet = sheetAt(card.saved.page);
        void copyQuote(card.saved.kind === "Text" ? card.saved.comment : sheet ? textOf(piecesIn(sheet, card.saved.boxes, scale())) : "", card.saved.page, card.saved);
      }} onLink={() => { if (card.kind === "saved") void copyLink(card.saved); }} />}
  </FileFrame>;
}

/** How many marks of the three kinds the pages touched by a save have. */
async function marksIn({ document: pdf }: Opened, touched: PdfMarks): Promise<number> {
  let count = 0;
  for (const page of new Set([...touched.marks, ...touched.removed].map((one) => one.page))) {
    count += (await (await pdf.getPage(page)).getAnnotations() as { subtype?: string }[]).filter(({ subtype }) => subtype && subtype !== "Popup").length;
  }
  return count;
}

/** A page with the stroke being drawn on it, so a stroke draws no page anew. */
function PageSlot({ lit, live, shape, viewport, children }: {
  /** The places of the mark that is looked at. */
  lit: Box[] | null;
  live: { color: string; width: number; fill: boolean } | null; shape: React.RefObject<SVGPathElement | null>; viewport: PageViewport; children: React.ReactNode;
}) {
  return <div className="annotate-slot">{children}{lit?.map(({ left, top, right, bottom }, index) => <i key={index} className="annotate-lit" data-lit aria-hidden="true"
    style={{ left: `${left / viewport.width * 100}%`, top: `${top / viewport.height * 100}%`, width: `${(right - left) / viewport.width * 100}%`, height: `${(bottom - top) / viewport.height * 100}%` }} />)}{live && <svg className={live.fill ? "annotate-live annotate-mixed" : "annotate-live"} viewBox={`0 0 ${viewport.width} ${viewport.height}`} aria-hidden="true">
    <path ref={shape} fill={live.fill ? live.color : "none"} fillOpacity={HIGHLIGHT_OPACITY} stroke={live.fill ? "none" : live.color} strokeWidth={live.width} strokeLinecap="round" strokeLinejoin="round" />
  </svg>}</div>;
}

function PageField({ page, total, onGo }: { page: number; total: number; onGo: (page: number) => void }) {
  // While it has the focus the number stands still: pages gliding on would change it under the typing.
  const [typed, setTyped] = useState<string | null>(null);
  const asked = useRef(false);
  const go = () => {
    const wanted = Number(typed);
    if (asked.current && Number.isInteger(wanted) && wanted >= 1) onGo(Math.min(wanted, total));
    setTyped(null);
  };
  return <label className="annotate-at">
    <input inputMode="numeric" aria-label={t("annotate.page", "Page")} value={typed ?? String(page)} size={String(total).length} onFocus={(event) => { asked.current = false; setTyped(event.target.value); event.target.select(); }}
      onChange={(event) => { asked.current = true; setTyped(event.target.value.replace(/\D/g, "")); }} onBlur={go} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); asked.current = true; event.currentTarget.blur(); } }} />
    <span>{t("annotate.ofPages", "of {total}", { total })}</span>
  </label>;
}

function CardView({ card, reading, markable, mark, onText, onDone, onRemove, onHighlight, onQuote, onLink }: {
  card: Card; reading: boolean; markable: boolean; mark?: PdfMark; onText: (text: string) => void; onDone: () => void; onRemove: () => void; onHighlight: () => void; onQuote: () => void; onLink: () => void;
}) {
  const quotable = card.kind === "words" || (card.kind === "saved" ? /^(Highlight|Underline|StrikeOut|Squiggly|Text)$/.test(card.saved.kind) : mark?.kind === "highlight" || mark?.kind === "note");
  const typed = !reading && (card.kind === "new" || mark?.kind === "note");
  const names: Record<string, string> = { Text: t("annotate.note", "Note"), Ink: t("annotate.drawing", "Drawing"), Highlight: t("annotate.highlighted", "Highlighted text") };
  return <div className="annotate-card" role="group" aria-label={t("annotate.mark", "Mark")} data-annotate-card={card.kind}>
    {typed && <textarea autoFocus rows={3} aria-label={t("annotate.noteText", "Note text")} placeholder={t("annotate.notePlaceholder", "Write a note")} value={(card as { text: string }).text}
      onChange={(event) => onText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onDone(); } }} />}
    {card.kind === "saved" && (card.saved.words || card.text ? <>{card.saved.words && <q>{card.saved.words}</q>}{card.text && <p>{card.text}</p>}</> : <p>{names[card.saved.kind] ?? kindName(card.saved.kind)}</p>)}
    {card.kind === "mark" && !typed && <p>{mark?.kind === "note" ? mark.text : mark?.kind === "ink" ? names.Ink : mark?.kind === "highlight" ? mark.text || names.Highlight : ""}</p>}
    <div className="annotate-card-actions">
      {card.kind === "words" && markable && <button type="button" className="primary" data-annotate="highlight" onClick={onHighlight}>{t("annotate.highlighter", "Highlight")}</button>}
      {quotable && <button type="button" className="secondary" data-annotate="quote" onClick={onQuote}>{t("annotate.quote", "Copy as quote")}</button>}
      {card.kind === "saved" && <button type="button" className="secondary" data-annotate="link" onClick={onLink}>{t("annotate.copyLink", "Copy link")}</button>}
      {!reading && (card.kind === "mark" || (card.kind === "saved" && PICKED.test(card.saved.kind))) && <button type="button" className="ghost" data-annotate="delete" onClick={onRemove}>{t("common.delete", "Delete")}</button>}
      {card.kind !== "words" && <button type="button" className={typed ? "primary" : "ghost"} data-annotate="done" onClick={onDone}>{typed ? t("common.done", "Done") : t("common.close", "Close")}</button>}
    </div>
  </div>;
}
