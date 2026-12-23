import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { drawBase, drawMark, edgeOf, exportPicture, HIGHLIGHTER, place, strokePoints, TEXT_FONT } from "./annotate-draw";
import { addressOf, canRedo, canUndo, editedName, editIn, EMPTY, lastIndex, LINE, markBounds, newTarget, originalPlaces, rectBetween, redo, shown,
  stepsOf, stepTo, undo, withEdit, withoutHidden, type Mark, type Picture, type Rect, type Steps } from "./annotate-model";
import { AnnotateFrame, Colours, openOver, useStrokes, useZoom, Widths, type Colour, type Notice, type Stroke, type Tool } from "./annotate-parts";
import type { PictureJob, PicturePlace } from "./annotate-open";
import { fileChanged } from "./attachment-changes";
import { imageSrcToVaultPath } from "./attachment-paths";
import { errorMessage, type AttachmentBytes, type NoteHost } from "./host";
import { t } from "./i18n";

// Marks on a picture. The original's file is never written: the marked-up
// picture is a file of its own beside it, which also remembers its marks, so
// they can be changed later.

/** The longest side drawn on the screen; the file is written at full size. */
const PREVIEW = 2560;
const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

type Session = {
  image: HTMLImageElement;
  release: () => void;
  picture: Picture;
  /** The file the marks are made on: the original, or an edited picture whose original is gone. */
  original: { path: string; hash: string };
  /** The edited file these marks came from; saving writes it again. Null: saving makes a new one. */
  edited: { path: string; revision: string } | null;
  type: "image/png" | "image/jpeg";
  /** The file opened says it has an original, and it is not there. */
  lost: boolean;
  /** An edited picture that is already beside this original. */
  other: string | null;
};

async function decode(host: NoteHost, path: string, bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<{ image: HTMLImageElement; release: () => void }> {
  const image = new Image();
  const own = URL.createObjectURL(new Blob([bytes], { type: mime }));
  image.src = own;
  try {
    await image.decode();
    return { image, release: () => URL.revokeObjectURL(own) };
  } catch {
    URL.revokeObjectURL(own);
    const converted = await host.convertImage(path);
    if (!converted) throw new Error(t("annotate.unreadable", "This picture could not be opened for marking."));
    image.src = converted.url;
    await image.decode();
    return { image, release: converted.release };
  }
}

/** Whether a picture has see-through parts, judged on a small copy. */
function seeThrough(image: HTMLImageElement): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, 64, 64);
  const { data } = context.getImageData(0, 0, 64, 64);
  for (let at = 3; at < data.length; at += 4) if (data[at] < 250) return true;
  return false;
}

const typeOf = (bytes: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | null => bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xFF ? "image/jpeg" : bytes[0] === 0x47 ? "image/gif" : null;

async function load(host: NoteHost, path: string): Promise<Session> {
  const file = await host.readAttachment!(path);
  const edit = editIn(file.bytes);
  let base: AttachmentBytes = file;
  let original = path;
  let found = false;
  if (edit) for (const place of originalPlaces(path, edit.original)) {
    const candidate = await host.readAttachment!(place).catch(() => null);
    if (candidate?.revision.startsWith(edit.hash)) { base = candidate; original = place; found = true; break; }
  }
  const mime = (kind: Awaited<ReturnType<NoteHost["fileKind"]>>) => kind.kind === "image" ? kind.mime : "";
  const own = typeOf(file.bytes);
  const { image, release } = await decode(host, original, base.bytes, mime(await host.fileKind(original)));
  const type = found ? own as "image/png" | "image/jpeg" : own === "image/jpeg" ? own : own === "image/png" || own === "image/gif" || seeThrough(image) ? "image/png" : "image/jpeg";
  let other: string | null = null;
  if (!found && !edit) {
    const name = `${folderOf(path) ? `${folderOf(path)}/` : ""}${editedName(nameOf(path), type)}`;
    const candidate = await host.readAttachment!(name).catch(() => null);
    if (candidate && editIn(candidate.bytes)?.hash === base.revision.slice(0, 16)) other = name;
  }
  return {
    image, release, type, other, lost: edit !== null && !found,
    picture: edit && found ? { marks: edit.marks, crop: edit.crop } : EMPTY,
    original: { path: original, hash: base.revision.slice(0, 16) },
    edited: edit && found ? { path, revision: file.revision } : null,
  };
}

/** What the embed at `place` must say to show `path`: its own way of writing when that finds the file, else the whole path. */
async function targetFor(host: NoteHost, place: PicturePlace, path: string): Promise<string> {
  const near = newTarget(place.target, path, place.wiki);
  if (place.wiki) return (await host.resolveLink(place.from, near).catch(() => null))?.path === path ? near : path;
  return imageSrcToVaultPath(place.from, near) === path ? near : `/${addressOf(path)}`;
}

/** Shows `path` where the note showed another picture. */
export async function showInNote(host: NoteHost, place: PicturePlace, path: string): Promise<boolean> {
  return place.retarget(await targetFor(host, place, path));
}

/** The original of the edited picture at `path`, or null when it is not there any more. */
export async function originalOf(host: NoteHost, path: string): Promise<string | null> {
  const edit = editIn((await host.readAttachment!(path)).bytes);
  if (edit) {
    for (const place of originalPlaces(path, edit.original)) {
      if ((await host.readAttachment!(place).catch(() => null))?.revision.startsWith(edit.hash)) return place;
    }
  }
  return null;
}

type ToolName = "pen" | "arrow" | "box" | "text" | "highlighter" | "blur" | "crop";
const TOOLS = (): Tool<ToolName>[] => [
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

type Entry = { at: [number, number]; text: string; index: number | null; color: string; size: number };

function PictureEditor({ job, session, again, close }: { job: PictureJob; session: Session; again: (path: string) => void; close: () => void }) {
  const { host } = job;
  const { image } = session;
  const whole = useMemo<Rect>(() => ({ x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }), [image]);
  const long = Math.max(whole.width, whole.height);
  const [steps, setSteps] = useState<Steps<Picture>>(() => stepsOf(session.picture));
  const [clean, setClean] = useState<Picture>(() => shown(steps));
  const picture = shown(steps);
  const [tool, setTool] = useState<ToolName>("pen");
  const [color, setColor] = useState("#E5342B");
  const [marker, setMarker] = useState("#FFD60A");
  const [size, setSize] = useState(1);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [cropping, setCropping] = useState<Rect | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Notice | null>(null);
  const region = tool === "crop" || !picture.crop ? whole : picture.crop;
  const scale = Math.min(1, PREVIEW / Math.max(region.width, region.height));
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const marks = useRef<HTMLCanvasElement>(null);
  const live = useRef<HTMLCanvasElement>(null);
  const cancelStroke = useRef(() => {});
  const zoom = useZoom({ scroller, content: sheet, ready: room !== null, onPinch: () => cancelStroke.current() });

  useEffect(() => {
    const box = scroller.current!;
    const measure = () => setRoom({ width: box.clientWidth - 24, height: box.clientHeight - 24 });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  // A picture smaller than the window is shown up to twice its size.
  const fit = room ? Math.min(room.width / region.width, room.height / region.height, 2) : 1;

  const blurs = picture.marks.filter((mark) => mark.kind === "blur");
  const blurKey = JSON.stringify(blurs);
  useEffect(() => {
    zoom.set(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region]);
  useEffect(() => {
    drawBase(base.current!, image, blurs, region, scale, false);
    // `blurs` is made anew each time; its text says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, region, scale, blurKey]);
  const drawn = useRef<{ marks: Mark[]; region: Rect } | null>(null);
  useEffect(() => {
    const canvas = marks.current!;
    const list = entry?.index != null ? picture.marks.filter((_, index) => index !== entry.index) : picture.marks;
    const before = drawn.current;
    const added = before?.region === region && list.length === before.marks.length + 1 && before.marks.every((mark, index) => mark === list[index]);
    const context = canvas.getContext("2d")!;
    if (!added) {
      canvas.width = Math.max(1, Math.round(region.width * scale));
      canvas.height = Math.max(1, Math.round(region.height * scale));
    }
    place(context, region, scale);
    for (const mark of added ? list.slice(-1) : list) drawMark(context, mark);
    drawn.current = { marks: list, region };
    wipe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture.marks, region, scale, entry?.index]);

  function wipe(): CanvasRenderingContext2D {
    const canvas = live.current!;
    canvas.width = Math.max(1, Math.round(region.width * scale));
    canvas.height = Math.max(1, Math.round(region.height * scale));
    const context = canvas.getContext("2d")!;
    place(context, region, scale);
    return context;
  }
  const change = (next: Picture) => { setProblem(null); setSteps((now) => stepTo(now, next)); };
  const add = (mark: Mark) => change({ ...picture, marks: [...picture.marks, mark] });
  const spot = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = sheet.current!.getBoundingClientRect();
    return [region.x + (event.clientX - box.left) / box.width * region.width, region.y + (event.clientY - box.top) / box.height * region.height];
  };
  /** How many pixels of the picture one pixel of the screen covers. */
  const pixel = () => region.width / sheet.current!.getBoundingClientRect().width;
  const lineWidth = (kind: "pen" | "highlighter") => (kind === "pen" ? LINES : MARKER)[size] * long / 1000;

  function commitText() {
    if (!entry) return;
    const text = entry.text.replace(/\s+$/, "");
    setEntry(null);
    const old = entry.index === null ? null : picture.marks[entry.index];
    if (old?.kind === "text") {
      if (old.text === text && old.color === entry.color && old.width === entry.size) return;
      const list = [...picture.marks];
      if (text) list[entry.index!] = { ...old, text, color: entry.color, width: entry.size }; else list.splice(entry.index!, 1);
      change({ ...picture, marks: list });
    } else if (text) add({ kind: "text", color: entry.color, width: entry.size, at: entry.at, text });
  }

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

  cancelStroke.current = useStrokes(sheet, scroller, room !== null && !busy, (event) => {
    if ((event.target as Element).closest("textarea")) return null;
    if (tool === "crop") return cropStroke(event);
    const first = spot(event);
    if (entry) { commitText(); return null; }
    if (tool === "text") {
      const box = (mark: Mark) => markBounds(mark);
      const index = lastIndex(picture.marks, (mark) => {
        if (mark.kind !== "text") return false;
        const { x, y, width, height } = box(mark);
        return first[0] >= x && first[0] <= x + width && first[1] >= y && first[1] <= y + height;
      });
      const old = picture.marks[index];
      return { move() {}, cancel() {}, end() {
        if (old?.kind === "text") { setColor(old.color); setEntry({ at: old.at, text: old.text, index, color: old.color, size: old.width }); }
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
    undo: canUndo(steps) && !entry ? () => { setProblem(null); setSteps(undo(steps)); } : null,
    redo: canRedo(steps) && !entry ? () => { setProblem(null); setSteps(redo(steps)); } : null,
  };
  const dirty = picture !== clean || Boolean(entry?.text.trim());
  /** The note shows another picture than the one open here: saving puts this one there. */
  const elsewhere = Boolean(job.place && session.edited && session.edited.path !== job.path);

  async function save(asNew = false) {
    if (entry) { commitText(); setPending(true); return; }
    if (picture === clean && session.edited) { await finish(session.edited.path); return; }
    setBusy(true);
    setProblem(null);
    // One frame, so the button says what is going on before the picture is drawn at full size.
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    const kept = withoutHidden(picture);
    let path: string;
    try {
      const drawing = await exportPicture(image, kept, session.type);
      if (!drawing) throw new Error(t("annotate.tooLarge", "This device cannot draw a picture this large. Nothing was saved."));
      const bytes = withEdit(drawing, { original: session.original.path, hash: session.original.hash, width: whole.width, height: whole.height, ...kept });
      if (session.edited && !asNew) {
        path = session.edited.path;
        session.edited.revision = await host.replaceAttachment!({ path, bytes, expectedRevision: session.edited.revision });
        fileChanged(path);
      } else {
        const name = editedName(nameOf(session.edited?.path ?? session.original.path), session.type);
        path = (await host.importAttachment!({ bytes, name, folder: folderOf(session.original.path) })).path;
        session.edited = { path, revision: (await host.readAttachment!(path)).revision };
      }
    } catch (error) {
      setBusy(false);
      setProblem(isConflict(error) ? {
        alert: true, text: t("annotate.changedElsewhere", "{name} was changed elsewhere meanwhile, so it was not written over.", { name: nameOf(session.edited!.path) }),
        actions: [{ label: t("annotate.saveAsNew", "Save as another file"), run: () => void save(true) }],
      } : { alert: true, text: errorMessage(error) });
      return;
    }
    setClean(picture);
    await finish(path);
  }
  async function finish(path: string) {
    if (job.place && path !== job.path && !await showInNote(host, job.place, path).catch(() => false)) {
      setBusy(false);
      setProblem({ alert: true, text: t("annotate.noteKept", "Saved as {name}, but the note still shows the other picture: its text changed meanwhile.", { name: nameOf(path) }) });
      return;
    }
    close();
    job.onSaved?.(path);
  }
  // Saving while letters are being typed takes them in first.
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!pending || entry) return;
    setPending(false);
    void save();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, entry]);

  const originalName = nameOf(session.original.path);
  const notices: Notice[] = [];
  if (problem) notices.push(problem);
  if (session.lost) notices.push({ text: t("annotate.lost", "The original of this picture is not beside it any more, so its earlier marks cannot be changed. New ones can be added.") });
  if (blurs.length) notices.push({ text: t("annotate.blurNotice", "The original, {name}, still shows the blurred part.", { name: originalName }) });
  if (session.other && !dirty) notices.push({ text: t("annotate.other", "An edited picture of this one is already there."),
    actions: [{ label: t("annotate.continue", "Continue with it"), run: () => again(session.other!) }] });
  // It stays while the part is drawn: a line that goes would move the picture under the finger.
  if (tool === "crop" && !picture.crop) notices.push({ text: t("annotate.cropHint", "Drag over the part to keep.") });

  const frame = cropping ?? picture.crop ?? whole;
  const part = (value: number, of: number) => `${value / of * 100}%`;
  const pick = (value: string) => {
    if (tool === "highlighter") setMarker(value); else setColor(value);
    if (entry) setEntry({ ...entry, color: value });
  };
  const choices = tool === "blur" ? null : tool === "crop"
    ? <button type="button" className="secondary" disabled={!picture.crop} onClick={() => change({ ...picture, crop: null })}>{t("annotate.whole", "Whole picture")}</button>
    : <>
      <Colours colours={COLOURS()} value={entry?.color ?? (tool === "highlighter" ? marker : color)} onChange={pick} />
      <Widths value={size} letters={tool === "text"} onChange={(next) => { setSize(next); if (entry) setEntry({ ...entry, size: LETTERS[next] * long / 1000 }); }} />
    </>;

  return <AnnotateFrame title={nameOf(job.path)} dirty={dirty} savable={dirty || elsewhere} busy={busy} history={history} zoom={{ value: zoom.value, step: zoom.step }}
    onSave={() => void save()} onClose={close} tools={TOOLS()} tool={tool} onTool={(next) => { commitText(); setTool(next); }} choices={choices} notices={notices}>
    <div ref={scroller} className="annotate-stage">
      <div ref={sheet} className="annotate-sheet" data-tool={tool} data-picture-sheet style={{
        width: `calc(${region.width * fit}px * var(--zoom, 1))`, height: `calc(${region.height * fit}px * var(--zoom, 1))`,
        visibility: room ? undefined : "hidden" }}>
        <canvas ref={base} role="img" aria-label={nameOf(job.path)} />
        <canvas ref={marks} />
        <canvas ref={live} style={{ opacity: tool === "highlighter" ? HIGHLIGHTER : 1 }} />
        {tool === "crop" && <div className="annotate-crop" aria-hidden="true"><div style={{ left: part(frame.x, whole.width), top: part(frame.y, whole.height),
          width: part(frame.width, whole.width), height: part(frame.height, whole.height) }}><i /><i /><i /><i /></div></div>}
        {entry && <TextEntry entry={entry} region={region} fit={fit} onChange={(text) => setEntry({ ...entry, text })} onDone={commitText}
          onCancel={() => setEntry(null)} />}
      </div>
    </div>
  </AnnotateFrame>;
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

/** Opens the picture at `job.path` large, with the tools. Rejects when it cannot be read. */
export async function openPictureEditor(job: PictureJob): Promise<void> {
  let session = await load(job.host, job.path);
  openOver((close) => <Sessions first={session} job={job} close={() => { session.release(); close(); }} swap={(next) => { session.release(); session = next; }} />);
}

/** The editor, and the change to a picture edited before. */
function Sessions({ first, job, close, swap }: { first: Session; job: PictureJob; close: () => void; swap: (next: Session) => void }) {
  const [session, setSession] = useState(first);
  return <PictureEditor key={session.edited?.path ?? session.original.path} job={job} session={session} close={close}
    again={(path) => void load(job.host, path).then((next) => { swap(next); setSession(next); }, () => undefined)} />;
}
