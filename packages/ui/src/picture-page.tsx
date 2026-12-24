import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { drawBase, drawMark, edgeOf, HIGHLIGHTER, place, strokePoints, TEXT_FONT } from "./annotate-draw";
import { canRedo, canUndo, isEditedName, lastIndex, LINE, markBounds, rectBetween, redo, shown, undo, type Mark, type Picture, type Rect } from "./annotate-model";
import { useFileVersion } from "./attachment-changes";
import { AttachmentImage } from "./attachments";
import { canAnnotate, canMark } from "./file-opening";
import { Colours, FileFrame, useAnchor, useFileMenu, useStrokes, useZoom, Widths, type Colour, type FilePageProps, type Notice, type Stroke, type Tool } from "./file-page";
import { Held, useHeld } from "./held";
import { errorMessage } from "./host";
import { t } from "./i18n";
import type { NotePicture } from "./open-files";
import { Icon } from "./icons";
import { isRemoteSource } from "./attachment-paths";
import { nameOf, originalOf, pictureWork, START, type Entry, type PictureTool, type PictureWork } from "./picture-work";

// The page of a picture. It is read as the file is; Annotate lays the marks
// and the tools over it in the same place and size.

/** The longest side drawn on the screen; the file is written at full size. */
const PREVIEW = 2560;
const IDLE = new Held(START);

const TOOLS = (): Tool<PictureTool>[] => [
  { id: "pen", label: t("annotate.pen", "Pen"), icon: "drawing" },
  { id: "arrow", label: t("annotate.arrow", "Arrow"), icon: "arrowMark" },
  { id: "box", label: t("annotate.box", "Box"), icon: "box" },
  { id: "text", label: t("annotate.text", "Text"), icon: "type" },
  { id: "highlighter", label: t("annotate.highlighter", "Highlight"), icon: "highlighter" },
  { id: "blur", label: t("annotate.blur", "Blur"), icon: "blur" },
  { id: "crop", label: t("annotate.crop", "Crop"), icon: "crop" },
];
const COLOURS = (): Colour[] => [
  { name: t("annotate.red", "Red"), value: "#E5342B" }, { name: t("annotate.yellow", "Yellow"), value: "#FFD60A" },
  { name: t("annotate.green", "Green"), value: "#1FA34A" }, { name: t("annotate.blue", "Blue"), value: "#1F6FEB" },
  { name: t("annotate.black", "Black"), value: "#111111" }, { name: t("annotate.white", "White"), value: "#FFFFFF" },
];
/** Line widths and letter heights, in thousandths of the picture's long side. */
const LINES = [2.5, 5, 10];
const MARKER = [14, 24, 40];
const LETTERS = [22, 36, 60];


/** Keyed by the file, not by its name: a new name changes nothing here. */
export default function PicturePage({ file, canWrite, tools }: FilePageProps) {
  const { host } = tools;
  const { path, annotating, unsaved, busy, gone, pictures, spot: noteSpot } = file.state;
  const remote = isRemoteSource(path);
  const mime = file.kind?.kind === "image" ? file.kind.mime : "";
  const markable = canWrite && !remote && canAnnotate(host) && canMark(mime);
  const version = useFileVersion(path);
  const [work, setWork] = useState(() => file.work as PictureWork | null);
  const [unread, setUnread] = useState<string | null>(null);
  const held = work?.held ?? IDLE;
  const { steps, tool, color, marker, size, entry, problem } = useHeld(held);
  const picture = shown(steps);
  const image = work?.session.image;
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const wide = image?.naturalWidth ?? natural?.width ?? 1;
  const high = image?.naturalHeight ?? natural?.height ?? 1;
  const whole = useMemo<Rect>(() => ({ x: 0, y: 0, width: wide, height: high }), [wide, high]);
  const long = Math.max(wide, high);
  const [cropping, setCropping] = useState<Rect | null>(null);
  const region = (annotating && tool === "crop") || !picture.crop ? whole : picture.crop;
  const scale = Math.min(1, PREVIEW / Math.max(region.width, region.height));
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const marks = useRef<HTMLCanvasElement>(null);
  const live = useRef<HTMLCanvasElement>(null);
  const cancelStroke = useRef(() => {});
  const zoom = useZoom({ scroller, content: sheet, ready: room !== null, first: file.zoom, onPinch: () => cancelStroke.current(), settled: (value) => { file.zoom = value; } });

  useEffect(() => file.attach(), [file]);
  // The marks are read when they are asked for, and again when the file changed under them.
  useEffect(() => {
    // Given up: the file is shown as it is.
    if (work && file.work !== work) { setWork(null); return; }
    if (annotating && !markable) { file.set({ annotating: false }); return; }
    if (work && !unsaved && !busy && work.version !== version) { work.release(); file.work = null; setWork(null); return; }
    if (work || !annotating) return;
    let wanted = true;
    setUnread(null);
    pictureWork(file, tools).then((next) => {
      if (!wanted) { next.release(); return; }
      file.work = next;
      setWork(next);
    }, (error) => { if (wanted) { setUnread(errorMessage(error)); file.set({ annotating: false }); } });
    return () => { wanted = false; };
  }, [file, file.work, tools, work, annotating, markable, unsaved, busy, version]);
  // Put away and saved: the file itself is shown again.
  useEffect(() => {
    if (!work || annotating || unsaved || busy || problem) return;
    const timer = window.setTimeout(() => { work.release(); file.work = null; setWork(null); }, 400);
    return () => window.clearTimeout(timer);
  }, [file, work, annotating, unsaved, busy, problem]);

  useEffect(() => {
    const box = scroller.current!;
    const measure = () => { if (box.clientWidth) setRoom({ width: box.offsetWidth - 24, height: box.offsetHeight - 24 }); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  // A picture smaller than the page is shown up to twice its size; lines have no size of their own.
  const known = image !== undefined || natural !== null;
  const fit = room ? Math.min(room.width / region.width, room.height / region.height, mime === "image/svg+xml" ? Infinity : 2) : 1;
  const remember = useAnchor(file, scroller, () => sheet.current ? [sheet.current] : [], known && room ? fit : null);

  const blurs = picture.marks.filter((mark) => mark.kind === "blur");
  const blurKey = JSON.stringify(blurs);
  const cut = JSON.stringify(region);
  const lastCut = useRef<string | null>(null);
  useEffect(() => {
    if (!known) return;
    if (lastCut.current !== null && lastCut.current !== cut) zoom.set(1);
    lastCut.current = cut;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cut, known]);
  useEffect(() => {
    if (image) drawBase(base.current!, image, blurs, region, scale, false);
    // `blurs` is made anew each time; its text says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, region, scale, blurKey]);
  const drawn = useRef<{ canvas: HTMLCanvasElement; marks: Mark[]; region: Rect } | null>(null);
  useEffect(() => {
    const canvas = marks.current;
    if (!canvas) return;
    const list = entry?.index != null ? picture.marks.filter((_, index) => index !== entry.index) : picture.marks;
    const before = drawn.current;
    const added = before?.canvas === canvas && before.region === region && list.length === before.marks.length + 1 && before.marks.every((mark, index) => mark === list[index]);
    const context = canvas.getContext("2d")!;
    if (!added) {
      canvas.width = Math.max(1, Math.round(region.width * scale));
      canvas.height = Math.max(1, Math.round(region.height * scale));
    }
    place(context, region, scale);
    for (const mark of added ? list.slice(-1) : list) drawMark(context, mark);
    drawn.current = { canvas, marks: list, region };
    wipe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, picture.marks, region, scale, entry?.index]);

  function wipe(): CanvasRenderingContext2D {
    const canvas = live.current!;
    canvas.width = Math.max(1, Math.round(region.width * scale));
    canvas.height = Math.max(1, Math.round(region.height * scale));
    const context = canvas.getContext("2d")!;
    place(context, region, scale);
    return context;
  }
  const change = (next: Picture) => work?.change(next);
  const add = (mark: Mark) => change({ ...picture, marks: [...picture.marks, mark] });
  const setEntry = (next: Entry | null) => held.set({ entry: next });
  const spot = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = sheet.current!.getBoundingClientRect();
    return [region.x + (event.clientX - box.left) / box.width * region.width, region.y + (event.clientY - box.top) / box.height * region.height];
  };
  /** How many pixels of the picture one pixel of the screen covers. */
  const pixel = () => region.width / sheet.current!.getBoundingClientRect().width;
  const lineWidth = (kind: "pen" | "highlighter") => (kind === "pen" ? LINES : MARKER)[size] * long / 1000;


  const drag = (draw: (from: [number, number], to: [number, number]) => void, done: (from: [number, number], to: [number, number]) => void, first: [number, number]): Stroke => {
    let last = first;
    let frame = 0;
    return {
      move(events) {
        last = spot(events[events.length - 1]);
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(first, last); });
      },
      end() {
        cancelAnimationFrame(frame);
        if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 4 * pixel()) wipe(); else done(first, last);
      },
      cancel() { cancelAnimationFrame(frame); wipe(); },
    };
  };

  function cropStroke(event: PointerEvent): Stroke {
    const from = spot(event);
    const now = picture.crop ?? whole;
    const near = (event.pointerType === "touch" ? 28 : 12) * pixel();
    const [left, top, right, bottom] = [now.x, now.y, now.x + now.width, now.y + now.height];
    const beside = (value: number, edge: number) => Math.abs(value - edge) < near;
    const along = from[0] > left - near && from[0] < right + near && from[1] > top - near && from[1] < bottom + near;
    const grip = { left: along && beside(from[0], left), top: along && beside(from[1], top), right: along && beside(from[0], right), bottom: along && beside(from[1], bottom) };
    // A small crop: both edges are near, and the far one is meant.
    if (grip.left && grip.right) grip.left = false;
    if (grip.top && grip.bottom) grip.top = false;
    // Nothing is cut yet: only the corners are held, and from an edge a new part is drawn.
    if (!picture.crop && !((grip.left || grip.right) && (grip.top || grip.bottom))) grip.left = grip.top = grip.right = grip.bottom = false;
    const held = grip.left || grip.top || grip.right || grip.bottom;
    const inside = !held && picture.crop && from[0] > left && from[0] < right && from[1] > top && from[1] < bottom;
    let next: Rect | null = null;
    return {
      move(events) {
        const to = spot(events[events.length - 1]);
        const by = [to[0] - from[0], to[1] - from[1]];
        if (inside) {
          next = { ...now, x: Math.round(Math.max(0, Math.min(whole.width - now.width, left + by[0]))), y: Math.round(Math.max(0, Math.min(whole.height - now.height, top + by[1]))) };
        } else if (held) {
          next = rectBetween([grip.left ? to[0] : left, grip.top ? to[1] : top], [grip.right ? to[0] : right, grip.bottom ? to[1] : bottom], whole.width, whole.height);
        } else next = rectBetween(from, to, whole.width, whole.height);
        setCropping(next);
      },
      end() {
        setCropping(null);
        if (!next || Math.min(next.width, next.height) < Math.min(16, whole.width, whole.height)) return;
        const all = next.width >= whole.width && next.height >= whole.height;
        change({ ...picture, crop: all ? null : next });
      },
      cancel() { setCropping(null); },
    };
  }

  cancelStroke.current = useStrokes(sheet, scroller, annotating && room !== null && image !== undefined && !busy, (event) => {
    if ((event.target as Element).closest("textarea")) return null;
    if (tool === "crop") return cropStroke(event);
    const first = spot(event);
    if (entry) { work!.commit(); return null; }
    if (tool === "text") {
      const box = (mark: Mark) => markBounds(mark);
      const index = lastIndex(picture.marks, (mark) => {
        if (mark.kind !== "text") return false;
        const { x, y, width, height } = box(mark);
        return first[0] >= x && first[0] <= x + width && first[1] >= y && first[1] <= y + height;
      });
      const old = picture.marks[index];
      return { move() {}, cancel() {}, end() {
        if (old?.kind === "text") { held.set({ color: old.color, entry: { at: old.at, text: old.text, index, color: old.color, size: old.width } }); }
        else {
          const letters = LETTERS[size] * long / 1000;
          setEntry({ at: [first[0], Math.max(region.y, first[1] - letters * LINE / 2)], text: "", index: null, color, size: letters });
        }
      } };
    }
    if (tool === "pen" || tool === "highlighter") {
      const width = lineWidth(tool);
      const ink = tool === "pen" ? color : marker;
      const points = first.map((value) => Math.round(value * 10) / 10);
      const context = wipe();
      const step = pixel();
      strokePoints(context, points, width, ink);
      return {
        move(events) {
          const from = points.length / 2;
          for (const one of events) {
            const [x, y] = spot(one);
            if (Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) >= step) points.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
          }
          if (points.length / 2 > from) strokePoints(context, points, width, ink, from);
        },
        end() { add({ kind: tool, color: ink, width, points }); },
        cancel() { wipe(); },
      };
    }
    if (tool === "arrow") {
      const mark = (from: [number, number], to: [number, number]): Mark => ({ kind: "arrow", color, width: lineWidth("pen"), from, to });
      return drag((from, to) => drawMark(wipe(), mark(from, to)), (from, to) => add(mark(from, to)), first);
    }
    if (tool === "box") {
      const mark = (from: [number, number], to: [number, number]): Mark => ({ kind: "box", color, width: lineWidth("pen"), rect: rectBetween(from, to, whole.width, whole.height) });
      return drag((from, to) => drawMark(wipe(), mark(from, to)), (from, to) => add(mark(from, to)), first);
    }
    return drag((from, to) => {
      const context = wipe();
      const { x, y, width, height } = rectBetween(from, to, whole.width, whole.height);
      context.fillStyle = "#7F8C97B0";
      context.fillRect(x, y, width, height);
    }, (from, to) => {
      const rect = rectBetween(from, to, whole.width, whole.height);
      if (rect.width && rect.height) add({ kind: "blur", rect }); else wipe();
    }, first);
  });

  const history = {
    undo: canUndo(steps) && !entry ? () => held.set({ problem: null, steps: undo(steps) }) : null,
    redo: canRedo(steps) && !entry ? () => held.set({ problem: null, steps: redo(steps) }) : null,
  };
  const annotate = (on: boolean) => { if (!on) work?.commit(); file.set({ annotating: on }); };
  const pick = (value: string) => held.set({ ...(tool === "highlighter" ? { marker: value } : { color: value }), ...(entry ? { entry: { ...entry, color: value } } : {}) });

  // A picture the note shows twice is one step: its page is the same.
  const addressOf = (one: NotePicture) => one.path ?? one.url;
  const row = pictures.filter((one, at) => pictures.findIndex((other) => addressOf(other) === addressOf(one)) === at);
  const index = row.findIndex((one) => addressOf(one) === path);
  const go = (by: 1 | -1) => {
    const next = row[index + by];
    if (next && !busy) tools.instead(file, { path: addressOf(next), spot: next.path === null ? null : next.spot, pictures });
  };
  const { items, notice } = useFileMenu(file, tools, isEditedName(nameOf(path)) && host.readAttachment ? { id: "open-original", icon: "history", label: t("annotate.openOriginal", "Open the original"), run: async () => {
    const original = await originalOf(host, path);
    if (!original) throw new Error(t("annotate.noOriginal", "The original of this picture was not found beside it."));
    tools.instead(file, { path: original, spot: noteSpot, pictures: [] });
  } } : undefined);

  const notices: Notice[] = [];
  if (problem) notices.push(problem);
  if (unread) notices.push({ alert: true, text: unread });
  if (notice) notices.push(notice);
  if (gone) notices.push({ alert: true, text: unsaved ? t("annotate.gone", "{name} was deleted or moved elsewhere. Its marks are still here: Save puts them in another file.", { name: nameOf(path) })
    : t("annotate.goneRead", "{name} is not in the vault any more.", { name: nameOf(path) }) });
  if (work && annotating) {
    const { session } = work;
    if (session.lost) notices.push({ text: t("annotate.lost", "The original of this picture is not on this device, so its earlier marks cannot be changed. New ones can be added.") });
    if (session.copies && !session.edited) notices.push({ text: session.copies === "history"
      ? t("annotate.willCopyHistory", "No version history is kept for this vault here, so the original could not be brought back. Save makes a copy and leaves this file as it is.")
      : t("annotate.willCopyFormat", "This kind of picture cannot be written with marks. Save makes a copy and leaves this file as it is.") });
    if (blurs.length) notices.push({ text: session.edited && !session.edited.own
      ? t("annotate.blurHistory", "The original in the version history still shows the blurred part.")
      : t("annotate.blurNotice", "The original, {name}, still shows the blurred part.", { name: nameOf(session.original.path) }) });
    if (session.other && !session.edited && !unsaved) notices.push({ text: t("annotate.other", "An edited picture of this one is already there."),
      actions: [{ label: t("annotate.continue", "Continue with it"), run: () => tools.instead(file, { path: session.other!, annotate: true, spot: noteSpot, pictures }) }] });
    // It stays while the part is drawn: a line that goes would move the picture under the finger.
    if (tool === "crop" && !picture.crop) notices.push({ text: t("annotate.cropHint", "Drag over the part to keep.") });
  }

  const frame = cropping ?? picture.crop ?? whole;
  const part = (value: number, of: number) => `${value / of * 100}%`;
  const choices = tool === "blur" ? null : tool === "crop"
    ? <button type="button" className="secondary" disabled={!picture.crop} onClick={() => change({ ...picture, crop: null })}>{t("annotate.whole", "Whole picture")}</button>
    : <>
      <Colours colours={COLOURS()} value={entry?.color ?? (tool === "highlighter" ? marker : color)} onChange={pick} />
      <Widths value={size} letters={tool === "text"} onChange={(next) => held.set({ size: next, ...(entry ? { entry: { ...entry, size: LETTERS[next] * long / 1000 } } : {}) })} />
    </>;
  const loaded = useCallback((shownImage: HTMLImageElement) => setNatural({ width: shownImage.naturalWidth || 300, height: shownImage.naturalHeight || 150 }), []);
  const looks = { style: { visibility: image ? "hidden" : undefined } as const, alt: nameOf(path), className: "file-picture" };
  const twice = (event: MouseEvent) => { if (!annotating) zoom.set(zoom.now.current > 1.01 ? 1 : 2, { x: event.clientX, y: event.clientY }); };

  return <FileFrame file={file} tools={tools} canWrite={canWrite} title={nameOf(path)} annotating={annotating} onAnnotate={markable ? annotate : null} savable={Boolean(work) && (unsaved || work!.elsewhere())} busy={busy}
    history={history} zoom={{ value: zoom.value, step: zoom.step }} onSave={() => void work?.save(true)} toolList={TOOLS()} tool={tool} onTool={(next) => { work?.commit(); held !== IDLE && held.set({ tool: next }); }}
    choices={choices} notices={notices} menu={items} onStep={row.length > 1 && index >= 0 ? go : undefined}
    detail={row.length > 1 && index >= 0 && !annotating ? <span className="file-steps">
      <button type="button" className="annotate-button back" aria-label={t("viewer.previous", "Previous")} title={t("viewer.previous", "Previous")} disabled={index === 0} onClick={() => go(-1)}><Icon name="chevron" /></button>
      <span data-viewer-count>{t("viewer.count", "{index} of {total}", { index: index + 1, total: row.length })}</span>
      <button type="button" className="annotate-button" aria-label={t("viewer.next", "Next")} title={t("viewer.next", "Next")} disabled={index === row.length - 1} onClick={() => go(1)}><Icon name="chevron" /></button>
    </span> : undefined}>
    <div ref={scroller} className="annotate-stage" onScroll={remember}>
      <div ref={sheet} className="annotate-sheet" data-tool={annotating && image ? tool : undefined} data-picture-sheet={image ? "marks" : known ? "file" : ""} onDoubleClick={twice} style={known ? {
        width: `calc(${region.width * fit}px * var(--zoom, 1))`, height: `calc(${region.height * fit}px * var(--zoom, 1))`,
        visibility: room ? undefined : "hidden" } : undefined}>
        {remote ? <img {...looks} src={path} referrerPolicy="no-referrer" draggable={false} data-remote-image="" onLoad={(event) => loaded(event.currentTarget)} />
          : <AttachmentImage host={host} path={path} mime={mime} {...looks} onShown={loaded} />}
        {image && <>
          <canvas ref={base} role="img" aria-label={nameOf(path)} />
          <canvas ref={marks} />
          <canvas ref={live} style={{ opacity: tool === "highlighter" ? HIGHLIGHTER : 1 }} />
        </>}
        {annotating && image && tool === "crop" && <div className="annotate-crop" aria-hidden="true"><div style={{ left: part(frame.x, whole.width), top: part(frame.y, whole.height),
          width: part(frame.width, whole.width), height: part(frame.height, whole.height) }}><i /><i /><i /><i /></div></div>}
        {annotating && entry && <TextEntry entry={entry} region={region} fit={fit} onChange={(text) => setEntry({ ...entry, text })} onDone={() => work?.commit()}
          onCancel={() => setEntry(null)} />}
      </div>
    </div>
  </FileFrame>;
}

function TextEntry({ entry, region, fit, onChange, onDone, onCancel }: {
  entry: Entry; region: Rect; fit: number; onChange: (text: string) => void; onDone: () => void; onCancel: () => void;
}) {
  const field: RefObject<HTMLTextAreaElement | null> = useRef(null);
  useEffect(() => { field.current?.focus(); }, []);
  const lines = entry.text.split("\n");
  return <textarea ref={field} className="annotate-text" aria-label={t("annotate.textField", "Text on the picture")} value={entry.text} rows={lines.length}
    spellCheck={false} placeholder={t("annotate.typeHere", "Type here")} style={{
      left: `${(entry.at[0] - region.x) / region.width * 100}%`, top: `${(entry.at[1] - region.y) / region.height * 100}%`,
      fontSize: `calc(${entry.size * fit}px * var(--zoom, 1))`, lineHeight: LINE, fontFamily: TEXT_FONT, color: entry.color,
      width: `${Math.max(9, ...lines.map((line) => line.length + 1)) * 0.68}em`,
      textShadow: [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([x, y]) => `${x * 0.05}em ${y * 0.05}em 0 ${edgeOf(entry.color)}`).join(", "),
    }} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
      else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); onDone(); }
    }} />;
}

