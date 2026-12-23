import {
  lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject,
} from "react";
import {
  GRID, NOTHING, anchor, bounds, canvasColor, clickSelect, connectChange, deleteChanges, edgeCurve, edgeGeometry, edgeSides, fit,
  gridSpacing, groupsInOrder, isSelected, movedWith, nearestSide, newCanvasId, nodeAt, parseCanvas, looseEdgeCurve, pendingEdgeCurve, pendingEdgePath, rectBetween,
  reconnectChange, reconnected, rectSelect, snapMove, snapResize, curvePoint, drawCurve, wheelZoom, ZOOM_STEP,
  type Canvas, type CanvasNode, type Corner, type EdgeEnd, type Guide, type Point, type Rect,
  type Selection, type Side,
} from "./canvas";
import { errorMessage, type CanvasChange, type CanvasNewNode, type NoteHost, type Snapshot } from "./host";
import { UndoStack } from "./history";
import { t } from "./i18n";
import { writeProperty } from "./base-write";
import { useSettings } from "./settings";
import { embedForUrl } from "./web-embed-url";
import { WebEmbed } from "./web-embed";
import { viewShowing, type GlideEdge, type View } from "./canvas-glide";
import { useCanvasGlide, useViewGlide } from "./use-canvas-glide";
import { TextCard, FileCard, GroupBackground, fileName, type CardContext } from "./canvas-card";
import { inSight, onScreen, toolbarPlace } from "./canvas-place";
import { fileCardSize } from "./canvas-embed";
import { isDrawingPath } from "./drawing-model";
import {
  CanvasIcon, ColorSwatches, EdgeLabelField, LinkPicker, LivePicker, PathPicker, PRESETS, ToolButton, type ToolIcon,
} from "./canvas-tools";
import { CARDS, clipOf, copied, pasteChanges, readClip, wholeClip, wordsClip, type Clip } from "./canvas-clipboard";
import { PopMenu, pointBox, type PopItem } from "./pop-menu";
import { cardHost, watchedHost } from "./canvas-card-host";
import { writeCardText, type CardBase, type CardOutcome } from "./canvas-card-save";
import "./canvas.css";

/** The note editor, loaded only when a card is edited. */
const RichEditor = lazy(() => import("./rich-editor"));

/** The editor of a card: its text takes focus once it is there, and it is done when focus leaves on Escape. */
function EditorShell({ label, toolbar, onDone, children }: {
  label: string; toolbar: HTMLElement | null; onDone: () => void; children: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  // The editor loads lazily: focus its text once it is drawn.
  useEffect(() => {
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const editable = wrap.current?.querySelector<HTMLElement>(".ProseMirror");
      if (editable) { editable.focus({ preventScroll: true }); return; }
      if ((tries += 1) < 120) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div className="canvas-text-editor canvas-card-editor" ref={wrap} aria-label={label}
    onKeyDown={(event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onDone(); return; }
      // The editor's own Escape closes its menus first, then blurs the text:
      // the card closes once focus has left it and its toolbar.
      if (event.key === "Escape") {
        window.setTimeout(() => {
          const at = document.activeElement;
          if (!wrap.current?.contains(at) && !toolbar?.contains(at)) onDone();
        }, 250);
      }
    }}>
    <Suspense fallback={null}>{children}</Suspense>
  </div>;
}

/**
 * A text card edited with the note editor (what you see is what you get):
 * the card's text is a small in-memory note; every save of it reaches
 * `onText`, which writes it into the canvas.
 */
function CardEditor({ host, canvasPath, id, text, toolbar, onText, onDone }: {
  host: NoteHost; canvasPath: string; id: string; text: string; toolbar: HTMLElement | null;
  onText: (text: string) => void; onDone: () => void;
}) {
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const [card] = useState(() => cardHost(host, `${canvasPath}#card-${id}.md`, canvasPath, text,
    (next) => onTextRef.current(next)));
  return <EditorShell label={t("canvas.cardText", "Card text")} toolbar={toolbar} onDone={onDone}>
    <RichEditor host={card.host} note={card.snapshot} canWrite toolbarTarget={toolbar} onNote={() => {}} onStatus={() => {}}
      onRecovery={() => {}} openPath={() => {}} />
  </EditorShell>;
}

/** A note card edited in place: the note itself, saved as in its own tab. */
function NoteEditor({ host, path, vaultKey, toolbar, onSaved, onDone, onStatus, openPath, onDraft }: {
  host: NoteHost; path: string; vaultKey?: string; toolbar: HTMLElement | null; onSaved: (note: Snapshot) => void; onDone: () => void;
  onStatus: (status: string) => void; openPath: (path: string) => void; onDraft?: (path: string, text: string) => void;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  useEffect(() => {
    let live = true;
    host.readNote(path).then((found) => { if (live) setNote(found); }, (error) => { if (live) { onStatus(errorMessage(error)); onDone(); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, path]);
  if (!note) return null;
  return <EditorShell label={t("canvas.noteText", "Note text")} toolbar={toolbar} onDone={onDone}>
    <RichEditor host={host} note={note} vaultKey={vaultKey} canWrite toolbarTarget={toolbar} onStatus={onStatus} onRecovery={() => {}} openPath={openPath}
      onNote={(saved) => { setNote(saved); onSaved(saved); }} onAbandonedBlockDraft={onDraft} />
  </EditorShell>;
}

/** The selection's own bar, beside what is selected and never off the board. */
function SelectionBar({ frame, around, view, children }: { frame: RefObject<HTMLElement | null>; around: Rect; view: View; children: ReactNode }) {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  useBarPlace(bar, frame, around, view);
  return <div ref={setBar} className="canvas-selbar" role="toolbar" aria-label={t("canvas.selectionTools", "Selection")}>{children}</div>;
}

/** Keeps a bar beside a card, whatever moves. */
function useBarPlace(bar: HTMLElement | null, frame: RefObject<HTMLElement | null>, card: Rect | undefined, view: View) {
  const place = () => {
    const board = frame.current;
    if (!bar || !board || !card) return;
    const zoom = board.querySelector<HTMLElement>(".canvas-zoombar");
    const size = { width: bar.offsetWidth, height: bar.offsetHeight };
    const { x, y } = toolbarPlace(onScreen(card, view), size, { width: board.clientWidth, height: board.clientHeight },
      zoom ? { x: zoom.offsetLeft, y: zoom.offsetTop, width: zoom.offsetWidth, height: zoom.offsetHeight } : undefined);
    Object.assign(bar.style, { left: `${x}px`, top: `${y}px`, visibility: size.height ? "visible" : "hidden" });
  };
  const latest = useRef(place);
  latest.current = place;
  useLayoutEffect(() => { latest.current(); });
  // The bar itself changes size: it loads, and it opens a field for a link.
  useEffect(() => {
    if (!bar) return;
    const watch = new ResizeObserver(() => latest.current());
    watch.observe(bar);
    return () => watch.disconnect();
  }, [bar]);
}

// A JSON Canvas editor (jsoncanvas.org/spec/1.0) in the manner of Obsidian's:
// the canvas fills the panel; a floating icon toolbar adds cards and groups,
// zooms and undoes; a selected card shows resize corners and every hovered or
// selected card shows connection dots to draw edges from; drags snap to other
// cards and the grid (Alt turns snapping off); a drag on the background draws
// a selection rectangle, and the middle or right button pans (one finger does
// on a touch screen); the right button without a drag opens the canvas's own
// menu; Ctrl+C, X and V copy, cut and paste cards; Delete removes them. Every write is one change
// list planned by the shared core, which touches only the values it changes,
// so a file made elsewhere keeps its bytes. Undo and redo restore the bytes
// of one write and refuse when the file changed elsewhere.
//
// While a card is edited its formatting toolbar floats beside it, outside the
// zoomed plane, so it takes no room in the card. Either end of an edge can be
// taken to another card or side; dropped on nothing it goes back.
//
// A link card to a page that embeds shows the page in a frame (web-embed.tsx)
// that ignores the pointer until its card is selected, so dragging, panning
// and zooming work over it.

/** A new node without its id and position, which addNode chooses. */
type NodeKind = CanvasNewNode extends infer N ? N extends unknown ? Omit<N, "id" | "x" | "y"> : never : never;

const SIDES: Side[] = ["top", "right", "bottom", "left"];
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];
/** How far a pointer moves before a press becomes a drag, in screen pixels. */
const DRAG = 3;
/** How close an edge must come to snap, in screen pixels. */
const SNAP = 6;
/** How far outside a card an edge dropped still lands on it, in screen pixels: its dots stand half outside. */
const NEAR_CARD = 10;
/** How near an end of an edge a press takes hold of that end, in screen pixels. */
const GRIP = { mouse: 28, touch: 40 };
/** The canvas's own controls and what is being edited: a press or key there is not for the board. */
const CONTROLS = ".canvas-toolbar, .canvas-zoombar, .canvas-selbar, .canvas-popover, .canvas-formatbar, .canvas-text-editor, dialog";
/** The paints of an edge: the default, and the selection's accent. */
const EDGE = "var(--canvas-edge)";
const ACCENT = "var(--color-accent, var(--color-accent-ink))";

/** Room the phone's formatting tools take on the keyboard. */
const PHONE_TOOLS = 64;

/** A note is edited in its card, a part of one in its own tab. */
const isNote = (node: CanvasNode): node is CanvasNode & { type: "file" } =>
  node.type === "file" && /\.md$/i.test(node.file) && !isDrawingPath(node.file) && !node.subpath;
const editable = (node: CanvasNode) => node.type === "text" || isNote(node);

const boxOf = (node: Rect): Rect => ({ x: node.x, y: node.y, width: node.width, height: node.height });

/** How a card is named to assistive technology and in connection labels. */
function nodeLabel(node: CanvasNode): string {
  return node.type === "text" ? node.text.split("\n")[0].replace(/^#+\s*/, "") || t("canvas.textCard", "Text card")
    : node.type === "file" ? fileName(node.file) : node.type === "link" ? node.url : node.label ?? t("canvas.group", "Group");
}

/** Whether something under the pointer, in a card in use, scrolls. */
function scrolls(target: Element): boolean {
  const card = target.closest(".canvas-node.live");
  for (let at: Element | null = target; card && at && at !== card; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if ((/auto|scroll/.test(overflowY) && at.scrollHeight > at.clientHeight + 1)
      || (/auto|scroll/.test(overflowX) && at.scrollWidth > at.clientWidth + 1)) return true;
  }
  return false;
}

/** Writes one change list, planning it again on a newer version of the file. */
async function writeChanges(host: NoteHost, note: Snapshot, changes: CanvasChange[]): Promise<Snapshot> {
  let latest = note;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const patch = await host.planCanvasChanges(latest.source, changes);
    if (!patch) return latest;
    try {
      return await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
      latest = await host.readNote(latest.path);
    }
  }
  throw { kind: "failed", code: "conflict", message: t("canvas.keepsChanging", "The canvas keeps changing; try again.") };
}

/** A press or drag in progress. */
type Gesture =
  | { kind: "pan"; x: number; y: number; view: View; moved: boolean; button: number }
  | { kind: "move"; x: number; y: number; moved: boolean; ids: string[]; along: { id: string; box: Rect }[];
      lead: Rect; dx: number; dy: number; narrowTo?: string }
  | { kind: "resize"; x: number; y: number; moved: boolean; id: string; corner: Corner; box: Rect; last?: Rect }
  | { kind: "link"; from: string; fromSide: Side }
  | { kind: "rewire"; x: number; y: number; moved: boolean; id: string; end: EdgeEnd }
  | { kind: "marquee"; x: number; y: number; moved: boolean; start: Point; base: Selection; group?: string };

export function CanvasView({ host, note, canWrite, onNote, onStatus, onOpen, refresh = 0, onVaultChanged, onOpenTasks, onDraft, vaultKey }: {
  host: NoteHost;
  vaultKey?: string;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot) => void;
  onStatus: (status: string) => void;
  onOpen: (path: string) => void;
  /** Changes when files changed elsewhere: the cards read theirs again. */
  refresh?: number;
  /** A card wrote a file of the vault. */
  onVaultChanged?: () => void;
  onOpenTasks?: () => void;
  /** Words an editor could not save, to keep with their note. */
  onDraft?: (path: string, text: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  /** Marker ids stay unique when two canvases are open. */
  const uid = useId().replace(/[^\w-]/g, "");
  const gesture = useRef<Gesture | null>(null);
  /** Touch points on the frame, for a two-finger pinch. */
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; center: Point; view: View } | null>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const { jump, glide } = useViewGlide(viewRef, setView);
  /** Positions and sizes shown before the file has them. */
  const [drafts, setDrafts] = useState<Record<string, Rect>>({});
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  /** For each edited card, the text its editor last read from or wrote to the file. */
  const cardBases = useRef(new Map<string, CardBase>());
  /** Card texts not yet in the file; an entry stays until it is written. */
  const cardWrites = useRef(new Map<string, { text: string; timer: number }>());
  /** Cards whose text went into a new card, for words the closing editor still sends. */
  const cardMoved = useRef(new Map<string, string>());
  function openCard(id: string, text: string) {
    // A double-click inside the open editor selects a word; it opens nothing.
    if (editingRef.current?.id === id) return;
    const waiting = cardWrites.current.get(id);
    if (!waiting) {
      const node = saved.get(id);
      cardMoved.current.delete(id);
      cardBases.current.set(id, { text, ...(node ? { box: boxOf(node) } : {}) });
    }
    setEditing({ id, text: waiting?.text ?? text });
  }
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [pending, setPending] = useState<{ from: string; fromSide: Side; point: Point; target?: { id: string; side: Side } } | null>(null);
  /** An end of an edge in the hand, or on its way into the file. */
  const [rewire, setRewire] = useState<{ id: string; end: EdgeEnd; point: Point; target?: { id: string; side: Side } } | null>(null);
  /** The edge under the pointer, whose ends show. */
  const [overEdge, setOverEdge] = useState<string | null>(null);
  const leaving = useRef(0);
  const hoverEdge = (id: string | null) => {
    window.clearTimeout(leaving.current);
    if (id) setOverEdge(id);
    else leaving.current = window.setTimeout(() => setOverEdge(null), 180);
  };
  /** The note card being edited in place, and what its editor last wrote. */
  const [noteEdit, setNoteEdit] = useState<string | null>(null);
  const [written, setWritten] = useState<Snapshot | null>(null);
  const [formatBar, setFormatBar] = useState<HTMLDivElement | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [panel, setPanel] = useState<"note" | "file" | "live" | "link" | "color" | null>(null);
  /** The link card whose web embed was clicked, so it takes pointer input. */
  const [activeLink, setActiveLink] = useState<string | null>(null);
  /** The canvas's own menu: where it is on the screen and on the board. */
  const [menu, setMenu] = useState<{ x: number; y: number; at: Point; over: boolean } | null>(null);
  /** The right button was pressed: the browser's own menu event for it says nothing new. */
  const rightPress = useRef(false);
  /** Where the pointer last was over the board, for a paste. */
  const pointer = useRef<Point | null>(null);
  /** Where a card picked from the menu goes; the toolbar's go in the middle. */
  const addAt = useRef<Point | undefined>(undefined);
  const { settings } = useSettings();
  const latest = useRef(note);
  latest.current = note;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const history = useRef(new UndoStack());
  const [, setHistoryTick] = useState(0);
  /** A pointer press is choosing the selection, so a card's focus does not. */
  const pressing = useRef(false);
  /** The offset of an arrow-key move not yet saved. */
  const nudge = useRef<{ dx: number; dy: number } | null>(null);

  const parsed = useMemo((): { canvas: Canvas } | { error: string } => {
    try { return { canvas: parseCanvas(note.source) }; } catch (error) { return { error: (error as Error).message }; }
  }, [note.source]);
  const canvas = "canvas" in parsed ? parsed.canvas : null;
  const nodes = useMemo(
    () => (canvas?.nodes ?? []).map((node) => (drafts[node.id] ? { ...node, ...drafts[node.id] } : node)),
    [canvas, drafts]);
  const edges = useMemo(() => canvas?.edges ?? [], [canvas]);
  const box = useMemo(() => bounds(nodes), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  /** The nodes as the file has them, without drafts. */
  const saved = useMemo(() => new Map((canvas?.nodes ?? []).map((node) => [node.id, node])), [canvas]);

  // A selection keeps only what still exists in the file.
  useEffect(() => {
    setSelection((current) => {
      const kept = {
        nodes: current.nodes.filter((id) => saved.has(id)),
        edges: current.edges.filter((id) => edges.some((edge) => edge.id === id)),
      };
      return kept.nodes.length === current.nodes.length && kept.edges.length === current.edges.length ? current : kept;
    });
  }, [saved, edges]);

  // The cards are drawn again only when what they show changes, not with every
  // move of the view: what they call stays the same.
  const calls = useRef({ onOpen, onStatus, onVaultChanged, onOpenTasks });
  calls.current = { onOpen, onStatus, onVaultChanged, onOpenTasks };
  const cardFiles = useMemo(() => {
    let timer = 0;
    return watchedHost(host, () => { window.clearTimeout(timer); timer = window.setTimeout(() => calls.current.onVaultChanged?.(), 300); });
  }, [host]);
  const ctx = useMemo<CardContext>(() => ({
    host: cardFiles,
    notePath: note.path,
    canWrite,
    refresh,
    taskRefresh: refresh,
    settings: { relativeDates: settings.relativeDates, loadRemote: settings.loadRemote },
    follow: (target: string) => {
      const { onOpen, onStatus } = calls.current;
      void host.resolveLink(latest.current.path, target).then((found) => {
        if (found) onOpen(found.path + (found.heading ? `#${found.heading}` : ""));
        else onStatus(t("canvas.noLinkTarget", "No file named {target} yet.", { target }));
      }, (error) => onStatus(errorMessage(error)));
    },
    openPath: (path: string) => calls.current.onOpen(path),
    editBaseProperty: canWrite ? async (path, edit) => { await writeProperty(cardFiles, path, edit); } : undefined,
    openTasks: () => calls.current.onOpenTasks?.(),
    onVaultChanged: () => calls.current.onVaultChanged?.(),
  }), [host, cardFiles, note.path, canWrite, refresh, settings.relativeDates, settings.loadRemote]);

  const fitTo = (target: Rect | null, at: "glide" | "jump" = "glide") => {
    const element = frame.current;
    if (!element) return;
    const next = fit(target, element.clientWidth, element.clientHeight, 48);
    if (at === "jump") jump(next);
    else glide(() => next, 280);
  };
  const fitView = (at?: "jump") => fitTo(bounds(nodes), at);
  // Fit when the canvas opens and when the frame first gets its size; not
  // after each edit, so the view stays where the user put it.
  const fitted = useRef(false);
  useLayoutEffect(() => {
    if (!fitted.current && nodes.length) { fitted.current = true; fitView("jump"); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length]);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let first = true;
    const observer = new ResizeObserver(() => { if (first) { first = false; fitView("jump"); } });
    observer.observe(element);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** A point on the screen in canvas coordinates. */
  const toCanvas = useCallback((clientX: number, clientY: number): Point => {
    const rect = frame.current?.getBoundingClientRect();
    const current = viewRef.current;
    return {
      x: (clientX - (rect?.left ?? 0) - current.x) / current.scale,
      y: (clientY - (rect?.top ?? 0) - current.y) / current.scale,
    };
  }, []);

  const zoom = useCallback((factor: number, at?: Point, by: "glide" | "jump" = "glide") => {
    const element = frame.current;
    const point = at ?? { x: (element?.clientWidth ?? 0) / 2, y: (element?.clientHeight ?? 0) / 2 };
    const next = (current: View) => {
      const scale = Math.min(4, Math.max(0.05, current.scale * factor));
      const ratio = scale / current.scale;
      return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
    };
    if (by === "jump") jump(next);
    else glide(next, 160);
  }, [jump, glide]);

  const resetZoom = () => {
    const element = frame.current;
    zoom(1 / viewRef.current.scale, { x: (element?.clientWidth ?? 0) / 2, y: (element?.clientHeight ?? 0) / 2 });
  };

  // What is in a card loads once the card is in sight and large enough to be
  // read, when the view has come to rest; it then stays.
  const [near, setNear] = useState<Set<string>>(() => new Set());
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!size.width) return;
    const timer = window.setTimeout(() => {
      const now = inSight(nodes, view, size);
      setNear((before) => (before.size === now.size && [...now].every((id) => before.has(id)) ? before : now));
      setSeen((before) => ([...now].every((id) => before.has(id)) ? before : new Set([...before, ...now])));
    }, 80);
    return () => window.clearTimeout(timer);
  }, [nodes, view, size]);

  // The wheel scrolls or zooms, as set; with Ctrl or Cmd it always zooms (a
  // trackpad pinch sends Ctrl), with Shift it always scrolls sideways. A
  // native listener, so the page and the browser do not scroll or zoom instead.
  const wheel = settings.canvasWheel;
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest(CONTROLS)) return;
      const pinch = event.ctrlKey || event.metaKey;
      // Over the selected card's own content the wheel scrolls that.
      if (!pinch && scrolls(target)) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      // A trackpad sends many small steps and is followed at once; a mouse
      // wheel sends few large ones, and the view glides between them.
      const notch = event.deltaMode !== 0 || Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY)) >= 50;
      if (pinch || (wheel === "zoom" && !event.shiftKey)) {
        if (!event.deltaY) return;
        zoom(wheelZoom(event, pinch), { x: event.clientX - rect.left, y: event.clientY - rect.top }, notch ? "glide" : "jump");
      } else {
        const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
        const next = (current: View) => ({ ...current, x: current.x - dx, y: current.y - dy });
        if (notch) glide(next, 140);
        else jump(next);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoom, jump, glide, wheel]);

  const mounted = useRef(true);
  /** Every save of the card editor lands here; the canvas write follows a short pause. */
  function cardText(id: string, text: string) {
    window.clearTimeout(cardWrites.current.get(id)?.timer);
    cardWrites.current.set(id, { text, timer: window.setTimeout(() => { void flushCard(id); }, 400) });
  }
  /**
   * Writes a card's waiting text, after every earlier write. False when it is
   * not in the file: the text then stays waiting and its editor stays open.
   * A card that is closing (or closed) has no editor to keep the text, so a
   * refused text goes into a new card beside it instead.
   */
  async function flushCard(id: string, closing = false): Promise<boolean> {
    window.clearTimeout(cardWrites.current.get(id)?.timer);
    let done = true;
    queue.current = queue.current.then(async () => {
      const waiting = cardWrites.current.get(id);
      if (!waiting) return;
      const target = cardMoved.current.get(id) ?? id;
      const base = cardBases.current.get(target) ?? { text: waiting.text };
      const rescue = closing || !mounted.current || target !== id || editingRef.current?.id !== id;
      let outcome: CardOutcome;
      try {
        outcome = await writeCardText(host, note.path, target, waiting.text, base, rescue);
      } catch (error) {
        done = false;
        onStatus(errorMessage(error));
        return;
      }
      if (outcome.kind === "blocked") {
        done = false;
        onStatus(t("canvas.cardChangedOutside", "This card changed outside the editor. Your text is not saved yet; closing the card puts it in a new card."));
        return;
      }
      if (cardWrites.current.get(id) === waiting) cardWrites.current.delete(id);
      const { before, written } = outcome;
      if (outcome.kind === "rescued") cardMoved.current.set(id, outcome.id);
      cardBases.current.set(outcome.kind === "rescued" ? outcome.id : target, { ...base, text: waiting.text });
      if (written.source !== before.source) {
        history.current.record(before.source, written.source, Date.now(), false);
        setHistoryTick((tick) => tick + 1);
      }
      latest.current = written;
      onNote(written);
      onStatus(outcome.kind === "rescued"
        ? t("canvas.cardRescued", "This card changed outside the editor. Your text is in a new card next to it.")
        : t("canvas.saved", "Saved."));
    });
    await queue.current;
    return done;
  }
  /** What a card shows: its text from the file, or a newer one about to be written. */
  function pendingCardText(node: { id: string; text: string }) {
    return cardWrites.current.get(node.id)?.text ?? node.text;
  }
  // A canvas closed mid-edit still writes its cards' last words.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const id of cardWrites.current.keys()) void flushCard(id, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Saves one change list after any earlier one, as one undo step; the
   * drafts of `drafted` go once it is saved (or refused).
   */
  function save(changes: CanvasChange[], drafted: string[] = [], done?: () => void) {
    if (!changes.length) return;
    onStatus(t("canvas.saving", "Saving…"));
    queue.current = queue.current.then(async () => {
      try {
        const before = latest.current;
        const written = await writeChanges(host, before, changes);
        if (written.source !== before.source) {
          history.current.record(before.source, written.source, Date.now(), false);
          setHistoryTick((tick) => tick + 1);
        }
        latest.current = written;
        onNote(written);
        onStatus(t("canvas.saved", "Saved."));
      } catch (error) {
        onStatus(errorMessage(error));
      } finally {
        if (drafted.length) {
          setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !drafted.includes(id))));
        }
        done?.();
      }
    });
  }

  /** Undo (or redo) one write: its bytes go back only if the file still holds what it wrote. */
  function step(direction: "undo" | "redo") {
    queue.current = queue.current.then(async () => {
      const stack = history.current;
      const entry = direction === "undo" ? stack.peekUndo() : stack.peekRedo();
      if (!entry) return;
      const check = (source: string) => (direction === "undo" ? stack.checkUndo(source) : stack.checkRedo(source)).ok;
      try {
        let current = latest.current;
        if (!check(current.source)) {
          current = await host.readNote(current.path);
          if (!check(current.source)) {
            onStatus(direction === "undo"
              ? t("canvas.undoRefused", "The canvas changed elsewhere, so this step cannot be undone.")
              : t("canvas.redoRefused", "The canvas changed elsewhere, so this step cannot be redone."));
            return;
          }
        }
        const written = await host.editNote({
          path: current.path, revision: current.revision,
          patches: direction === "undo" ? entry.inverse : entry.forward,
        });
        if (direction === "undo") { stack.popUndo(); stack.pushRedo(entry); } else { stack.popRedo(); stack.pushUndo(entry); }
        setHistoryTick((tick) => tick + 1);
        latest.current = written;
        // The step may have changed the open card's text: that is no outside change.
        const open = editingRef.current?.id;
        const base = open ? cardBases.current.get(open) : undefined;
        const node = open ? parseCanvas(written.source).nodes.find((item) => item.id === open) : undefined;
        if (open && base && node?.type === "text") cardBases.current.set(open, { ...base, text: node.text });
        onNote(written);
        onStatus(direction === "undo" ? t("canvas.undone", "Undone.") : t("canvas.redone", "Redone."));
      } catch (error) {
        onStatus(errorMessage(error));
      }
    });
  }

  /** Every id in the file, so new ones never collide. */
  const takenIds = () => new Set([...(canvas?.nodes ?? []).map((node) => node.id), ...edges.map((edge) => edge.id)]);

  /** The middle of what the frame shows, in canvas coordinates. */
  const viewCenter = (): Point => {
    const element = frame.current;
    return {
      x: ((element?.clientWidth ?? 0) / 2 - view.x) / view.scale,
      y: ((element?.clientHeight ?? 0) / 2 - view.y) / view.scale,
    };
  };
  const onGrid = (value: number) => Math.round(value / GRID) * GRID;

  // ---- Copy and paste -------------------------------------------------------

  /** The selected cards as they are now, with words still on their way into the file. */
  const clip = () => canvas && clipOf({ nodes: canvas.nodes.map((node) => (node.type === "text" ? { ...node, text: pendingCardText(node) } : node)), edges }, selection.nodes);
  /** Adds a clip around `at` and selects it. */
  function paste(found: Clip | null, at: Point) {
    if (!found || !canvas) return;
    const { changes, ids } = pasteChanges(found, { nodes, edges }, at);
    save(changes);
    setSelection({ nodes: ids, edges: [] });
    setPanel(null);
  }
  /** Whether the board has the keys: nothing in a card or a field is being used. */
  const boardHas = (target: HTMLElement) => target.closest("button.canvas-tool, .canvas-swatch") !== null
    || !target.closest(`${CONTROLS}, .canvas-live, textarea, input, select, [contenteditable]`);
  /** The second half of a cut, once the cards are safely on the clipboard. */
  function cutAway(found: Clip) {
    if (wholeClip(found)) removeSelection();
    else onStatus(t("canvas.cutKept", "Copied. The original stays, because a group's background image cannot be pasted."));
  }
  const onCopy = (event: ClipboardEvent<HTMLDivElement>, cut = false) => {
    if (!event.currentTarget.contains(event.target as HTMLElement) || !boardHas(event.target as HTMLElement)) return;
    const found = clip();
    if (!found) return;
    const { words, data } = copied(found);
    event.clipboardData.setData("text/plain", words);
    event.clipboardData.setData(CARDS, data);
    event.preventDefault();
    if (cut && canWrite) cutAway(found);
  };
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!canWrite || !event.currentTarget.contains(event.target as HTMLElement) || !boardHas(event.target as HTMLElement)) return;
    const words = event.clipboardData.getData("text/plain");
    const found = readClip(event.clipboardData.getData(CARDS), words) ?? wordsClip(words);
    if (!found) return;
    event.preventDefault();
    paste(found, pointer.current ?? viewCenter());
  };
  /** The same from the menu, which has no clipboard event. */
  function menuCopy(cut = false) {
    const found = clip();
    if (!found) return;
    const { words } = copied(found);
    const refused = () => onStatus(t("canvas.clipboardRefused", "The clipboard is not available."));
    if (!navigator.clipboard) { refused(); return; }
    navigator.clipboard.writeText(words).then(() => { if (cut) cutAway(found); }, refused);
  }
  function menuPaste(at: Point) {
    const refused = () => onStatus(t("canvas.clipboardRefused", "The clipboard is not available."));
    if (!navigator.clipboard?.readText) { refused(); return; }
    navigator.clipboard.readText().then((words) => paste(readClip("", words) ?? wordsClip(words), at), refused);
  }

  /** Adds a node centred on `at` (the view's middle by default) and selects it. */
  function addNode(kind: NodeKind, at = addAt.current ?? viewCenter()) {
    addAt.current = undefined;
    const id = newCanvasId(takenIds());
    let [x, y] = [onGrid(at.x - kind.width / 2), onGrid(at.y - kind.height / 2)];
    // A card added where another starts goes down and right, so it is seen.
    while (nodes.some((node) => node.x === x && node.y === y)) { x += 2 * GRID; y += 2 * GRID; }
    const node = { ...kind, id, x, y } as CanvasNewNode;
    save([{ op: "add", node }]);
    setSelection({ nodes: [id], edges: [] });
    return id;
  }

  /** Writes a text card's words from a part of it that was used, not edited; false when they changed meanwhile. */
  async function writeCard(id: string, text: string, was: string): Promise<boolean> {
    const node = saved.get(id);
    if (editingRef.current?.id === id || cardWrites.current.has(id) || node?.type !== "text" || node.text !== was) return false;
    // Like the card editor, this compares with the file itself: a card that
    // changed there since keeps the text it has.
    let done = false;
    onStatus(t("canvas.saving", "Saving…"));
    queue.current = queue.current.then(async () => {
      try {
        const outcome = await writeCardText(host, note.path, id, text, { text: was }, false);
        if (outcome.kind === "blocked") {
          const now = await host.readNote(note.path);
          latest.current = now;
          onNote(now);
          onStatus(t("canvas.cardChangedElsewhere", "This card changed elsewhere, so nothing was saved. Try again."));
          return;
        }
        const { before, written } = outcome;
        if (written.source !== before.source) {
          history.current.record(before.source, written.source, Date.now(), false);
          setHistoryTick((tick) => tick + 1);
        }
        latest.current = written;
        onNote(written);
        onStatus(t("canvas.saved", "Saved."));
        done = true;
      } catch (error) {
        onStatus(errorMessage(error));
      }
    });
    await queue.current;
    return done;
  }
  const writeCardRef = useRef(writeCard);
  writeCardRef.current = writeCard;
  /** One function per card, the same from one drawing to the next. */
  const writers = useRef(new Map<string, (text: string, was: string) => Promise<boolean>>());
  const writerOf = (id: string) => {
    if (!writers.current.has(id)) writers.current.set(id, (text, was) => writeCardRef.current(id, text, was));
    return writers.current.get(id);
  };

  function addText(at?: Point) {
    const id = addNode({ type: "text", text: "", width: 260, height: 140 }, at);
    openCard(id, "");
  }

  function addGroup(at = viewCenter()) {
    // A group goes around the selected cards, or in the middle of the view.
    const picked = selection.nodes.map((id) => byId.get(id)).filter((node): node is CanvasNode => !!node);
    const around = bounds(picked);
    const id = newCanvasId(takenIds());
    const node: CanvasNewNode = around
      ? { id, type: "group", x: around.x - 40, y: around.y - 40, width: around.width + 80, height: around.height + 80 }
      : { id, type: "group", x: onGrid(at.x - 200), y: onGrid(at.y - 150), width: 400, height: 300 };
    save([{ op: "add", node }]);
    setSelection({ nodes: [id], edges: [] });
  }

  function removeSelection() {
    const changes = deleteChanges(selection, edges);
    // A deleted card's waiting text goes with it.
    for (const id of selection.nodes) {
      window.clearTimeout(cardWrites.current.get(id)?.timer);
      cardWrites.current.delete(id);
    }
    setSelection(NOTHING);
    setPanel(null);
    save(changes);
    frame.current?.focus();
  }

  /** What a move of `ids` takes along, with where each starts (the file's positions). */
  const alongWith = (ids: string[]) => [...movedWith(canvas?.nodes ?? [], ids)]
    .map((item) => saved.get(item))
    .filter((node): node is CanvasNode => !!node)
    .map((node) => ({ id: node.id, box: boxOf(node) }));

  /** Shows a move by (`dx`, `dy`) on every card it takes along. */
  function draftMove(along: { id: string; box: Rect }[], dx: number, dy: number) {
    setDrafts((current) => {
      const next = { ...current };
      for (const item of along) next[item.id] = { ...item.box, x: item.box.x + dx, y: item.box.y + dy };
      return next;
    });
  }

  const select = (next: Selection) => {
    setSelection(next);
    setPanel(null);
  };

  // ---- Pointer input -------------------------------------------------------

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // A menu or window of a card is drawn elsewhere on the page.
    if (!event.currentTarget.contains(target)) return;
    rightPress.current = event.button === 2 && event.pointerType !== "touch";
    // The middle and the right button pan from anywhere on the board; the right one opens the menu when let go in place.
    if ((event.button === 1 || event.button === 2) && event.pointerType !== "touch") {
      if (target.closest(`${CONTROLS}, textarea, input`) || (event.button === 2 && target.closest(".canvas-live:not([inert])"))) return;
      gesture.current = { kind: "pan", x: event.clientX, y: event.clientY, view: viewRef.current, moved: false, button: event.button };
      return;
    }
    // What is live in the selected card takes its own presses (in any other it is inert).
    if (target.closest(`${CONTROLS}, .canvas-live, textarea, input`)) return;
    // A press anywhere else on the canvas closes the card being edited.
    if (editingRef.current) finishText(true);
    if (noteEdit) setNoteEdit(null);
    // A label typed in the selection bar saves before the bar goes away.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.closest(".canvas-selbar")) active.blur();
    if (event.pointerType === "touch") {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.current.size === 2) {
        // A second finger turns whatever began into a pinch.
        const [a, b] = [...touches.current.values()];
        const held = gesture.current;
        if (held?.kind === "move" || held?.kind === "resize") {
          // The drag is dropped unsaved: its cards go back to the file's places.
          const ids = held.kind === "move" ? held.along.map((item) => item.id) : [held.id];
          setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))));
        }
        gesture.current = null;
        setGuides([]);
        setPending(null);
        setRewire(null);
        setMarquee(null);
        pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view: viewRef.current };
        return;
      }
    }
    if (event.button !== 0) return;
    setMenu(null);
    if (target.closest("a, button")) return;
    const point = toCanvas(event.clientX, event.clientY);
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const dot = target.closest<HTMLElement>(".canvas-dot");
    const corner = target.closest<HTMLElement>(".canvas-corner");
    const card = target.closest<HTMLElement>(".canvas-node");
    const node = card ? byId.get(card.dataset.id ?? "") : undefined;
    const edgeElement = (event.target as Element).closest?.(".canvas-edge");
    const edgeId = edgeElement instanceof SVGElement ? edgeElement.dataset.id : undefined;
    const grip = (event.target as Element).closest<SVGElement>("[data-glide-grip]");
    if (!card) setActiveLink(null);
    pressing.current = true;

    if (canWrite && grip) {
      const id = grip.dataset.glideGrip!;
      if (!selection.edges.includes(id)) select({ nodes: [], edges: [id] });
      gesture.current = { kind: "rewire", x: event.clientX, y: event.clientY, moved: false, id, end: grip.dataset.end as EdgeEnd };
      event.preventDefault();
      return;
    }

    if (canWrite && dot && node) {
      const side = dot.dataset.side as Side;
      gesture.current = { kind: "link", from: node.id, fromSide: side };
      setPending({ from: node.id, fromSide: side, point });
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (canWrite && corner && node) {
      select({ nodes: [node.id], edges: [] });
      gesture.current = { kind: "resize", x: event.clientX, y: event.clientY, moved: false, id: node.id,
        corner: corner.dataset.corner as Corner, box: boxOf(node) };
      event.preventDefault();
      return;
    }
    const finger = event.pointerType === "touch";
    // With Shift, a drag from inside a group picks what stands in it; a click picks the group.
    if (node?.type === "group" && additive && !finger) {
      gesture.current = { kind: "marquee", x: event.clientX, y: event.clientY, moved: false, start: point, base: selection, group: node.id };
      return;
    }
    if (node) {
      const wasSelected = isSelected(selection, { kind: "node", id: node.id });
      const next = clickSelect(selection, { kind: "node", id: node.id }, additive);
      if (next !== selection) select(next);
      if (canWrite && next.nodes.includes(node.id)) {
        const ids = next.nodes.filter((id) => saved.has(id));
        const leads = ids.map((id) => saved.get(id)!).map(boxOf);
        gesture.current = {
          kind: "move", x: event.clientX, y: event.clientY, moved: false, ids, along: alongWith(ids),
          lead: bounds(leads) ?? boxOf(node), dx: 0, dy: 0,
          narrowTo: wasSelected && !additive && next.nodes.length + next.edges.length > 1 ? node.id : undefined,
        };
      } else {
        gesture.current = finger ? { kind: "pan", x: event.clientX, y: event.clientY, view: viewRef.current, moved: false, button: 0 } : null;
      }
      return;
    }
    if (edgeId) {
      select(clickSelect(selection, { kind: "edge", id: edgeId }, additive));
      (edgeElement as SVGElement).focus();
      const curve = curveOf(edgeId);
      const ends = curve && [Math.hypot(curve[0] - point.x, curve[1] - point.y), Math.hypot(curve[10] - point.x, curve[11] - point.y)];
      const reach = GRIP[event.pointerType === "touch" ? "touch" : "mouse"] / viewRef.current.scale;
      gesture.current = canWrite && !additive && ends && Math.min(...ends) <= reach
        ? { kind: "rewire", x: event.clientX, y: event.clientY, moved: false, id: edgeId, end: ends[0] < ends[1] ? "from" : "to" } : null;
      return;
    }
    // The background: a drag draws a selection rectangle (with Shift it adds to
    // the selection) and a finger pans; a click clears the selection.
    if (!additive && (selection.nodes.length || selection.edges.length)) select(NOTHING);
    gesture.current = finger
      ? { kind: "pan", x: event.clientX, y: event.clientY, view: viewRef.current, moved: false, button: 0 }
      : { kind: "marquee", x: event.clientX, y: event.clientY, moved: false, start: point, base: additive ? selection : NOTHING };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch") pointer.current = toCanvas(event.clientX, event.clientY);
    if (event.pointerType === "touch" && touches.current.has(event.pointerId)) {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const start = pinch.current;
      if (start && touches.current.size >= 2) {
        const [a, b] = [...touches.current.values()];
        const rect = frame.current!.getBoundingClientRect();
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const scale = Math.min(4, Math.max(0.05, start.view.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, start.distance)));
        const origin = { x: start.center.x - rect.left, y: start.center.y - rect.top };
        const ratio = scale / start.view.scale;
        jump({
          scale,
          x: origin.x - (origin.x - start.view.x) * ratio + (center.x - start.center.x),
          y: origin.y - (origin.y - start.view.y) * ratio + (center.y - start.center.y),
        });
        return;
      }
    }
    const held = gesture.current;
    if (!held) return;
    const scale = viewRef.current.scale;
    if (held.kind === "link") {
      const point = toCanvas(event.clientX, event.clientY);
      const over = nodeAt(nodes, point, held.from, NEAR_CARD / scale);
      setPending({ from: held.from, fromSide: held.fromSide, point,
        target: over ? { id: over.id, side: nearestSide(over, point) } : undefined });
      return;
    }
    if (!held.moved && Math.hypot(event.clientX - held.x, event.clientY - held.y) < DRAG) return;
    if (!held.moved) event.currentTarget.setPointerCapture(event.pointerId);
    held.moved = true;
    if (held.kind === "marquee") {
      const rect = rectBetween(held.start, toCanvas(event.clientX, event.clientY));
      setMarquee(rect);
      setSelection(rectSelect(nodes, rect, held.base));
      return;
    }
    if (held.kind === "rewire") {
      const edge = edges.find((item) => item.id === held.id);
      if (!edge) return;
      const point = toCanvas(event.clientX, event.clientY);
      const over = nodeAt(nodes, point, held.end === "from" ? edge.toNode : edge.fromNode, NEAR_CARD / scale);
      setRewire({ id: held.id, end: held.end, point, target: over ? { id: over.id, side: nearestSide(over, point) } : undefined });
      return;
    }
    const options = { enabled: !event.altKey, threshold: SNAP / scale, grid: GRID };
    if (held.kind === "pan") {
      frame.current?.toggleAttribute("data-panning", true);
      jump({ ...held.view, x: held.view.x + event.clientX - held.x, y: held.view.y + event.clientY - held.y });
      return;
    }
    const dx = (event.clientX - held.x) / scale;
    const dy = (event.clientY - held.y) / scale;
    if (held.kind === "resize") {
      const others = nodes.filter((node) => node.id !== held.id).map(boxOf);
      const result = snapResize(held.box, held.corner, dx, dy, others, options);
      const next = { x: Math.round(result.box.x), y: Math.round(result.box.y), width: Math.round(result.box.width), height: Math.round(result.box.height) };
      held.last = next;
      setGuides(result.guides);
      setDrafts((current) => ({ ...current, [held.id]: next }));
      return;
    }
    const moving = new Set(held.along.map((item) => item.id));
    const others = nodes.filter((node) => !moving.has(node.id)).map(boxOf);
    const result = snapMove({ ...held.lead, x: held.lead.x + dx, y: held.lead.y + dy }, others, options);
    held.dx = Math.round(result.box.x - held.lead.x);
    held.dy = Math.round(result.box.y - held.lead.y);
    setGuides(result.guides);
    draftMove(held.along, held.dx, held.dy);
  };

  const endGesture = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    touches.current.delete(event.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    pressing.current = false;
    const held = gesture.current;
    gesture.current = null;
    setGuides([]);
    frame.current?.removeAttribute("data-panning");
    if (!held) return;
    if (held.kind === "pan" && held.button === 2 && !held.moved && !cancelled) {
      openMenu(event.target as HTMLElement, event.clientX, event.clientY);
      return;
    }
    if (held.kind === "link") {
      const target = pending?.target;
      setPending(null);
      if (cancelled || !target) return;
      const change = connectChange(newCanvasId(takenIds()), held.from, held.fromSide, target.id, target.side);
      if (change) save([change]);
      return;
    }
    if (held.kind === "marquee") {
      setMarquee(null);
      if (!held.moved && held.group && !cancelled) select(clickSelect(selection, { kind: "node", id: held.group }, true));
      return;
    }
    if (held.kind === "rewire") {
      const [edge, target] = [edges.find((item) => item.id === held.id), rewire?.target];
      const change = !cancelled && edge && target ? reconnectChange(edge, held.end, target.id, target.side) : null;
      // Let go over nothing, the end goes back. Else it stays where it is until the file has it.
      if (change) save([change], [], () => setRewire((now) => (now === rewire ? null : now)));
      else setRewire(null);
      return;
    }
    if (held.kind === "move" && !held.moved && held.narrowTo) {
      select({ nodes: [held.narrowTo], edges: [] });
      return;
    }
    if (cancelled || !held.moved) {
      if (held.kind === "move" || held.kind === "resize") {
        const ids = held.kind === "move" ? held.along.map((item) => item.id) : [held.id];
        if (held.moved) setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))));
      }
      return;
    }
    if (held.kind === "resize" && held.last) {
      const { x, y, width, height } = held.last;
      const start = held.box;
      const edit: CanvasChange = { op: "edit", id: held.id, width, height };
      if (x !== start.x) edit.x = x;
      if (y !== start.y) edit.y = y;
      save([edit], [held.id]);
    } else if (held.kind === "move") {
      const ids = held.along.map((item) => item.id);
      if (held.dx === 0 && held.dy === 0) setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))));
      else save([{ op: "move", ids: held.ids, dx: held.dx, dy: held.dy }], ids);
    }
  };

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!canWrite || !event.currentTarget.contains(target)
      || target.closest(`.canvas-node, .canvas-edge, [data-glide-grip], ${CONTROLS}`)) return;
    addText(toCanvas(event.clientX, event.clientY));
  };

  // ---- The canvas's own menu -------------------------------------------------

  function openMenu(target: Element, x: number, y: number) {
    if (editingRef.current) finishText(true);
    if (noteEdit) setNoteEdit(null);
    const id = target.closest<HTMLElement>(".canvas-node")?.dataset.id;
    const edge = target.closest<SVGElement>(".canvas-edge")?.dataset.id;
    // On something not selected it is about that alone; on the selection, about all of it.
    if (id && !selection.nodes.includes(id)) select({ nodes: [id], edges: [] });
    else if (edge && !selection.edges.includes(edge)) select({ nodes: [], edges: [edge] });
    else if (!id && !edge) select(NOTHING);
    else setPanel(null);
    setMenu({ x, y, at: toCanvas(x, y), over: !!(id || edge) });
  }

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    // Text being written and what is live in a card keep their own menus.
    if (target.closest(`${CONTROLS}, .canvas-live:not([inert]), textarea, input`)) return;
    event.preventDefault();
    event.stopPropagation();
    // The right button opens it when let go, so it can also pan.
    if (rightPress.current && event.button === 2) return;
    // A long press, the menu key, or Ctrl and a click: whatever the press began is over.
    gesture.current = null;
    setMarquee(null);
    setPending(null);
    setRewire(null);
    let [x, y] = [event.clientX, event.clientY];
    if (!(event.nativeEvent as globalThis.PointerEvent).pointerType && event.button !== 2) {
      const box = (target.closest(".canvas-node") ?? target).getBoundingClientRect();
      const board = event.currentTarget.getBoundingClientRect();
      [x, y] = [Math.max(board.left, box.left) + 16, Math.max(board.top, box.top) + 16];
    }
    openMenu(target, x, y);
  };

  // ---- Keyboard ------------------------------------------------------------

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target) || target.closest(`${CONTROLS}, textarea, input, select, [contenteditable]`)) {
      // The bars keep the board's own keys; only what is written in does not.
      if (!event.currentTarget.contains(target) || !target.closest("button.canvas-tool, .canvas-swatch")) return;
    }
    // What is live in a card has its own keys; Escape comes back to the card.
    if (target.closest(".canvas-live")) {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); target.closest<HTMLElement>(".canvas-node")?.focus(); }
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    if (key === "Escape") {
      if (gesture.current?.kind === "link") { gesture.current = null; setPending(null); }
      if (gesture.current?.kind === "rewire") { gesture.current = null; setRewire(null); event.preventDefault(); return; }
      setActiveLink(null);
      setPanel(null);
      select(NOTHING);
      event.preventDefault();
      return;
    }
    if (canWrite && mod && (key === "z" || key === "Z")) {
      event.preventDefault();
      step(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (canWrite && mod && (key === "y" || key === "Y")) {
      event.preventDefault();
      step("redo");
      return;
    }
    if (mod && (key === "a" || key === "A")) {
      event.preventDefault();
      select({ nodes: nodes.map((node) => node.id), edges: [] });
      return;
    }
    if (canWrite && (key === "Delete" || key === "Backspace") && (selection.nodes.length || selection.edges.length)) {
      event.preventDefault();
      removeSelection();
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const only = selection.nodes.length === 1 && !selection.edges.length ? byId.get(selection.nodes[0]) : undefined;
    if (canWrite && selection.nodes.length && arrows[key]) {
      // The selection moves; the move is saved when the key is let go.
      const stepSize = event.shiftKey ? 5 * GRID : GRID / 2;
      const [dx, dy] = arrows[key];
      const offset = nudge.current ?? { dx: 0, dy: 0 };
      nudge.current = { dx: offset.dx + dx * stepSize, dy: offset.dy + dy * stepSize };
      draftMove(alongWith(selection.nodes), nudge.current.dx, nudge.current.dy);
    } else if (canWrite && only && key === "Enter" && target.closest(".canvas-node") === target && editable(only)) {
      edit(only);
    } else if (arrows[key]) {
      const [dx, dy] = arrows[key];
      glide((current) => ({ ...current, x: current.x - dx * 60, y: current.y - dy * 60 }), 140);
    } else if (key === "+" || key === "=") zoom(ZOOM_STEP);
    else if (key === "-") zoom(1 / ZOOM_STEP);
    else if (key === "0") fitView();
    else return;
    event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canWrite || !event.key.startsWith("Arrow") || !nudge.current) return;
    const { dx, dy } = nudge.current;
    nudge.current = null;
    const ids = selection.nodes.filter((id) => saved.has(id));
    if (!ids.length || (dx === 0 && dy === 0)) return;
    save([{ op: "move", ids, dx, dy }], alongWith(ids).map((item) => item.id));
  };

  /** The edges as they are drawn: one whose end is over a card is on that card already. */
  const shownEdges = edges.map((edge) => (rewire?.id === edge.id && rewire.target
    ? reconnected(edge, rewire.end, rewire.target.id, rewire.target.side) : edge));
  const loose = rewire && !rewire.target ? rewire : null;
  const glides = (edge: (typeof edges)[number]): GlideEdge => {
    const [from, to] = [byId.get(edge.fromNode), byId.get(edge.toNode)];
    const sides = from && to ? edgeSides(edge, from, to) : undefined;
    const free = loose?.id === edge.id ? loose : null;
    return { id: edge.id, key: free ? "free" : `${edge.fromNode} ${sides?.fromSide} ${edge.toNode} ${sides?.toSide}`, curve: (box) => {
      const [a, b] = [box(edge.fromNode), box(edge.toNode)];
      if (!a || !b || !sides) return null;
      if (free) return looseEdgeCurve(free.end === "to" ? a : b, free.end === "to" ? sides.fromSide : sides.toSide, free.end, free.point);
      return edgeCurve(a, b, sides.fromSide, sides.toSide);
    } };
  };
  const gliding: GlideEdge[] = shownEdges.map(glides);
  /** Where an edge belongs now. */
  const curveOf = (id: string) => gliding.find((edge) => edge.id === id)?.curve((node) => byId.get(node));
  if (pending) {
    const { from, fromSide, point, target } = pending;
    gliding.push({ id: "pending", key: target ? `${target.id} ${target.side}` : "", curve: (box) => {
      const [a, b] = [box(from), target && box(target.id)];
      return a ? pendingEdgeCurve(a, fromSide, b && target ? anchor(b, target.side) : point, target?.side, b) : null;
    } });
  }
  useCanvasGlide(frame, nodes.map((node) => [node.id, boxOf(node)]), gliding);
  const editedId = editing?.id ?? noteEdit;
  useBarPlace(formatBar, frame, editedId ? byId.get(editedId) : undefined, view);
  // A finger scrolls what the selected card holds only when there is more of it than fits.
  useEffect(() => {
    const body = frame.current?.querySelector<HTMLElement>(".canvas-node.live .canvas-file-body");
    if (!body) return;
    const look = () => body.toggleAttribute("data-scrolls", body.scrollHeight > body.clientHeight + 1);
    const watch = new ResizeObserver(look);
    for (const part of [body, ...Array.from(body.children)]) watch.observe(part);
    return () => { watch.disconnect(); body.removeAttribute("data-scrolls"); };
  }, [selection, seen, editedId]);
  // The keyboard on a phone covers half the board: the card being written stays above it.
  const showEdited = useRef(() => {});
  showEdited.current = () => {
    const [board, shown, node] = [frame.current, window.visualViewport, editedId ? byId.get(editedId) : undefined];
    if (!board || !shown || !node) return;
    const top = board.getBoundingClientRect().top;
    const room = Math.min(board.clientHeight, shown.offsetTop + shown.height - top - PHONE_TOOLS);
    if (room < board.clientHeight - PHONE_TOOLS && room > 80) glide((current) => viewShowing(current, node, board.clientWidth, room, 16), 200);
  };
  useEffect(() => {
    if (!editedId) return;
    const shown = window.visualViewport;
    const moved = () => showEdited.current();
    shown?.addEventListener("resize", moved);
    return () => shown?.removeEventListener("resize", moved);
  }, [editedId]);

  if ("error" in parsed) return <p className="notice" role="alert">{parsed.error}</p>;
  const { problems } = parsed.canvas;

  async function finishText(commit: boolean) {
    const current = editingRef.current;
    if (!current || !commit) {
      editingRef.current = null;
      setEditing(null);
      return;
    }
    // The editor saves its last words as it closes; they reach cardText.
    // Text that could not be written keeps the editor open.
    if (!(await flushCard(current.id, true))) return;
    // Another card may have been opened meanwhile.
    if (editingRef.current?.id !== current.id) return;
    editingRef.current = null;
    setEditing(null);
    frame.current?.querySelector<HTMLElement>(`.canvas-node[data-id="${CSS.escape(current.id)}"]`)?.focus();
  }

  function edit(node: CanvasNode) {
    if (node.type === "text") openCard(node.id, node.text);
    else if (isNote(node) && noteEdit !== node.id) { setWritten(null); setNoteEdit(node.id); }
  }
  function finishNote() {
    const id = noteEdit;
    setNoteEdit(null);
    // Other cards may show the same note, or count it.
    window.setTimeout(() => calls.current.onVaultChanged?.(), 300);
    if (id) frame.current?.querySelector<HTMLElement>(`.canvas-node[data-id="${CSS.escape(id)}"]`)?.focus();
  }

  const selectedNodes = selection.nodes.map((id) => byId.get(id)).filter((node): node is CanvasNode => !!node);
  const selectedEdges = selection.edges.map((id) => edges.find((edge) => edge.id === id)).filter((edge) => !!edge);
  const single = selectedNodes.length + selectedEdges.length === 1;

  const card = (node: CanvasNode) => {
    const color = canvasColor(node.color);
    const selected = selection.nodes.includes(node.id);
    const style = {
      left: node.x, top: node.y, width: node.width, height: node.height,
      ...(color ? { "--card": color } : {}),
    } as CSSProperties;
    const aim = (pending ?? (gesture.current?.kind === "rewire" ? rewire : null))?.target;
    const target = aim?.id === node.id;
    const isEdited = editedId === node.id;
    // The one selected card is in use: what is live in it takes the pointer.
    const active = selected && single && !isEdited;
    const [ready, visible] = [seen.has(node.id), near.has(node.id)];
    const className = `canvas-node ${node.type}${color ? " colored" : ""}${drafts[node.id] ? " moving" : ""}` +
      `${selected ? " selected" : ""}${target ? " link-target" : ""}${isEdited ? " editing" : ""}${active ? " live" : ""}`;
    const label = nodeLabel(node);
    const common = {
      className, style, "data-id": node.id, tabIndex: 0,
      "aria-label": `${node.type === "group" ? t("canvas.groupNamed", "Group") : t("canvas.cardNamed", "Card")}: ${label}`,
      "aria-selected": selected,
      onFocus: (event: FocusEvent) => {
        // Focus on something inside the card is not on the card.
        if (event.target !== event.currentTarget) return;
        const board = frame.current;
        // Reached with the keyboard: the board brings the card into view, never the browser.
        if (!pressing.current && board) glide((current) => viewShowing(current, node, board.clientWidth, board.clientHeight), 160);
        if (!pressing.current && !selection.nodes.includes(node.id)) select({ nodes: [node.id], edges: [] });
      },
    };
    const editOn = (which: CanvasNode) => (event: MouseEvent) => {
      if (event.currentTarget.contains(event.target as HTMLElement) && !(event.target as HTMLElement).closest(`.canvas-live, button, a, ${CONTROLS}`)) edit(which);
    };
    const handles = canWrite && (
      <>
        {SIDES.map((side) => (
          <span key={side} className={`canvas-dot ${side}${target && aim?.side === side ? " hot" : ""}`}
            data-side={side} aria-hidden="true" />
        ))}
        {selected && single && CORNERS.map((corner) => (
          <span key={corner} className={`canvas-corner ${corner}`} data-corner={corner} aria-hidden="true" />
        ))}
      </>
    );
    switch (node.type) {
      case "group":
        return (
          <div key={node.id} {...common}>
            {node.background && <GroupBackground host={host} path={node.background} fill={node.backgroundStyle} />}
            {node.label && <span className="canvas-group-label">{node.label}</span>}
            {handles}
          </div>
        );
      case "text":
        return (
          <div key={node.id} {...common} onDoubleClick={canWrite ? editOn(node) : undefined}>
            <div className="canvas-card">
              {editing?.id === node.id ? (
                <CardEditor host={host} canvasPath={note.path} id={node.id} text={editing.text} toolbar={formatBar}
                  onText={(text) => cardText(node.id, text)} onDone={() => finishText(true)} />
              ) : <TextCard id={node.id} text={pendingCardText(node)} ctx={ctx} ready={ready} active={active} visible={visible}
                onText={canWrite ? writerOf(node.id) : undefined} />}
            </div>
            {handles}
          </div>
        );
      case "link": {
        const embed = embedForUrl(node.url, location.origin);
        const interactive = selected || activeLink === node.id;
        return (
          <div key={node.id} {...common} onClick={() => setActiveLink(node.id)}>
            <div className="canvas-card">
              {embed ? ready && (
                <WebEmbed embed={embed} load={settings.loadRemote} openUrl={(url) => void host.openUrl(url)}
                  interactive={interactive} className="canvas-web" />
              ) : (
                <a className="canvas-link" href={node.url} target="_blank" rel="noopener noreferrer"
                  onClick={(event) => { event.preventDefault(); void host.openUrl(node.url); }}>{node.url}</a>
              )}
            </div>
            {handles}
          </div>
        );
      }
      case "file":
        return (
          <div key={node.id} {...common} onDoubleClick={canWrite && isNote(node) ? editOn(node) : undefined}>
            <div className="canvas-card"><FileCard path={node.file} subpath={node.subpath} ctx={ctx} ready={ready} active={active} visible={visible}
              saved={written?.path === node.file ? written : undefined}
              editor={noteEdit === node.id && <NoteEditor host={host} path={node.file} vaultKey={vaultKey} toolbar={formatBar} onSaved={setWritten} onDone={finishNote}
                onStatus={onStatus} openPath={onOpen} onDraft={onDraft} />} /></div>
            {handles}
          </div>
        );
    }
  };

  // The edges layer covers every card and the edge being drawn, with room.
  const pendingFrom = pending ? byId.get(pending.from) : undefined;
  const layer = (() => {
    const all = bounds(nodes) ?? { x: 0, y: 0, width: 0, height: 0 };
    const left = Math.min(all.x, pending?.point.x ?? all.x) - 600;
    const top = Math.min(all.y, pending?.point.y ?? all.y) - 600;
    const right = Math.max(all.x + all.width, pending?.point.x ?? all.x) + 600;
    const bottom = Math.max(all.y + all.height, pending?.point.y ?? all.y) + 600;
    return { x: left, y: top, width: right - left, height: bottom - top };
  })();

  // The ends of the selected edge and of the one under the pointer can be taken.
  const touch = matchMedia("(pointer: coarse)").matches;
  const gripped = [...new Set([
    ...(rewire ? [rewire.id] : !gesture.current && !editedId ? [...(single ? selection.edges : []), ...(overEdge ? [overEdge] : [])] : []),
  ])].filter((id) => edges.some((edge) => edge.id === id));

  // Where the selection bar floats: above the selection, on the screen.
  const selectionBox = (() => {
    if (!selectedNodes.length && !selectedEdges.length) return null;
    const boxes: Rect[] = selectedNodes.map(boxOf);
    for (const edge of selectedEdges) {
      const [from, to] = [byId.get(edge.fromNode), byId.get(edge.toNode)];
      if (!from || !to) continue;
      const { middle } = edgeGeometry(from, to, edge.fromSide, edge.toSide);
      boxes.push({ x: middle.x, y: middle.y, width: 0, height: 0 });
    }
    return bounds(boxes);
  })();
  const selectionColor = selectedNodes.length ? selectedNodes[0].color : selectedEdges[0]?.color;
  const applyColor = (color: string | null) => {
    save([
      ...selectedNodes.map((node): CanvasChange => ({ op: "edit", id: node.id, color })),
      ...selectedEdges.map((edge): CanvasChange => ({ op: "edit_edge", id: edge.id, color })),
    ]);
  };
  const pick = (which: "note" | "file" | "live" | "link") => { addAt.current = undefined; setPanel(panel === which ? null : which); };
  const menuItems = (at: Point, over: boolean): PopItem[] => {
    const item = (id: string, icon: ToolIcon | undefined, label: string, run: () => void, more: { danger?: boolean; disabled?: boolean } = {}): PopItem =>
      ({ id, label, run, mark: icon ? <CanvasIcon name={icon} /> : undefined, ...more });
    const picker = (which: "note" | "file" | "live" | "link") => () => { setPanel(which); addAt.current = at; };
    const pasteItem = item("paste", "paste", t("canvas.paste", "Paste"), () => menuPaste(at));
    if (!over) return [
      ...(canWrite ? [
        item("addText", "text", t("canvas.addText", "Add text card"), () => addText(at)),
        item("addNote", "note", t("canvas.addNote", "Add note card"), picker("note")),
        item("addMedia", "media", t("canvas.addMedia", "Add media or file card"), picker("file")),
        item("addLive", "live", t("canvas.addLive", "Add tasks or a Hearth card"), picker("live")),
        item("addLink", "link", t("canvas.addLink", "Add link card"), picker("link")),
        item("addGroup", "group", t("canvas.addGroup", "Add group"), () => addGroup(at)),
        "-" as const, pasteItem,
      ] : []),
      item("selectAll", "all", t("canvas.selectAll", "Select all"), () => select({ nodes: nodes.map((node) => node.id), edges: [] }), { disabled: !nodes.length }),
      item("fit", "fit", t("canvas.zoomFit", "Zoom to fit"), () => fitView()),
    ];
    const only = single ? selectedNodes[0] : undefined;
    const color: PopItem = { id: "color", label: t("canvas.color", "Color"), mark: <CanvasIcon name="palette" />, items: [
      { label: t("canvas.colorNone", "No color"), mark: <span className="canvas-swatch none" />, checked: !selectionColor, run: () => applyColor(null) },
      ...PRESETS.map(({ value, label }): PopItem => ({ label, mark: <span className={`canvas-swatch c${value}`} />, checked: selectionColor === value, run: () => applyColor(value) })),
    ] };
    return [
      ...(canWrite && only && editable(only) ? [item("edit", "edit", t("canvas.editText", "Edit text"), () => edit(only))] : []),
      ...(only?.type === "file" ? [item("open", "open", t("common.open", "Open"), () => onOpen(only.file + (only.subpath ?? "")))] : []),
      ...(only?.type === "link" ? [item("open", "open", t("common.open", "Open"), () => void host.openUrl(only.url))] : []),
      ...(selectedNodes.length ? [
        ...(canWrite ? [item("cut", "cut", t("canvas.cut", "Cut"), () => menuCopy(true))] : []),
        item("copy", "copy", t("canvas.copy", "Copy"), () => menuCopy()),
      ] : []),
      ...(canWrite ? [pasteItem, "-" as const, color] : []),
      ...(canWrite && selectedNodes.length ? [item("group", "group", t("canvas.groupThese", "Add a group around"), () => addGroup())] : []),
      item("focus", "focus", t("canvas.zoomToSelection", "Zoom to selection"), () => fitTo(selectionBox)),
      ...(canWrite ? ["-" as const, item("delete", "trash", t("canvas.delete", "Delete"), removeSelection, { danger: true })] : []),
    ];
  };
  // One arrowhead marker per paint: a marker does not take its edge's color.
  const arrows = new Map<string, string>();
  const arrowFor = (paint: string) => {
    if (!arrows.has(paint)) arrows.set(paint, `canvas-arrow-${uid}-${arrows.size}`);
    return `url(#${arrows.get(paint)})`;
  };
  const counts = `${nodes.length === 1 ? t("canvas.oneCard", "1 card") : t("canvas.cards", "{count} cards", { count: nodes.length })}, ${
    edges.length === 1 ? t("canvas.oneConnection", "1 connection") : t("canvas.connections", "{count} connections", { count: edges.length })}`;
  const spacing = gridSpacing(view.scale);
  const stack = history.current;

  return (
    <section className="canvas-view" aria-label={t("canvas.region", "Canvas")}>
      <div ref={frame} className="canvas-frame" tabIndex={0} role="application"
        aria-label={t("canvas.application", "Canvas")}
        style={{ backgroundSize: `${spacing}px ${spacing}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={(event) => endGesture(event)} onPointerCancel={(event) => endGesture(event, true)}
        onPointerLeave={() => { pointer.current = null; }} onContextMenu={onContextMenu}
        onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
        onAuxClick={(event) => { if (event.button === 1) event.preventDefault(); }}
        onCopy={onCopy} onCut={(event) => onCopy(event, canWrite)} onPaste={onPaste}
        onDoubleClick={onDoubleClick} onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
        <div className="canvas-plane" style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          "--inv": 1 / view.scale,
        } as CSSProperties}>
          {groupsInOrder(nodes).map(card)}
          {(box || pending) && (
            <svg className="canvas-edges" style={{ left: layer.x, top: layer.y }}
              width={layer.width} height={layer.height}
              viewBox={`${layer.x} ${layer.y} ${layer.width} ${layer.height}`}>
              {shownEdges.map((edge) => {
                const [from, to] = [byId.get(edge.fromNode)!, byId.get(edge.toNode)!];
                const sides = edgeSides(edge, from, to);
                const { path, middle } = drawCurve(curveOf(edge.id)!);
                const color = canvasColor(edge.color);
                const selected = selection.edges.includes(edge.id);
                const arrow = arrowFor(selected ? ACCENT : color ?? EDGE);
                return (
                  <g key={edge.id} className={`canvas-edge${selected ? " selected" : ""}${rewire?.id === edge.id ? " held" : ""}`}
                    onPointerEnter={(event) => { if (event.pointerType !== "touch") hoverEdge(edge.id); }} onPointerLeave={() => hoverEdge(null)} data-id={edge.id} data-glide={edge.id}
                    style={color ? { color } : undefined} tabIndex={0} role="img" aria-selected={selected}
                    aria-label={`${t("canvas.connection", "Connection")}: ${nodeLabel(from)} → ${nodeLabel(to)}${edge.label ? ` (${edge.label})` : ""}`}
                    onFocus={() => { if (!pressing.current && !selected) select({ nodes: [], edges: [edge.id] }); }}>
                    <path className="canvas-edge-hit" d={path} />
                    <path className="canvas-edge-line" d={path} markerEnd={edge.toArrow ? arrow : undefined}
                      markerStart={edge.fromArrow ? arrow : undefined} />
                    {edge.label && (
                      <text x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="middle">{edge.label}</text>
                    )}
                  </g>
                );
              })}
              {pending && pendingFrom && (
                <path className="canvas-edge-pending" data-glide="pending" markerEnd={arrowFor(ACCENT)}
                  d={pendingEdgePath(pendingFrom, pending.fromSide, pending.target
                    ? anchor(byId.get(pending.target.id)!, pending.target.side) : pending.point, pending.target?.side, pending.target && byId.get(pending.target.id))} />
              )}
              <defs>
                {[...arrows].map(([paint, id]) => (
                  <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0 0L10 5L0 10z" style={{ fill: paint }} />
                  </marker>
                ))}
              </defs>
              {guides.map((guide, index) => guide.axis === "x"
                ? <line key={index} className="canvas-guide" x1={guide.at} x2={guide.at} y1={guide.from - 20} y2={guide.to + 20} />
                : <line key={index} className="canvas-guide" y1={guide.at} y2={guide.at} x1={guide.from - 20} x2={guide.to + 20} />)}
            </svg>
          )}
          {nodes.filter((node) => node.type !== "group").map(card)}
          {canWrite && gripped.length > 0 && (
            <svg className="canvas-edges canvas-grips" style={{ left: layer.x, top: layer.y }} width={layer.width} height={layer.height}
              viewBox={`${layer.x} ${layer.y} ${layer.width} ${layer.height}`} aria-hidden="true">
              {gripped.flatMap((id) => (["from", "to"] as const).map((end) => {
                const curve = curveOf(id);
                if (!curve) return null;
                const held = rewire?.id === id && rewire.end === end;
                const out = held ? 0 : (touch ? 26 : 16) / view.scale;
                const { x, y } = curvePoint(curve, end, out);
                return <g key={`${id} ${end}`} className={`canvas-grip${held ? " held" : ""}`} data-glide-grip={id} data-end={end} data-out={out}
                  transform={`translate(${x} ${y})`} onPointerEnter={() => hoverEdge(id)} onPointerLeave={() => hoverEdge(null)}>
                  <circle className="canvas-grip-hit" /><circle className="canvas-grip-dot" />
                </g>;
              }))}
            </svg>
          )}
          {marquee && <div className="canvas-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
        </div>

        {problems.length > 0 && (
          <details className="notice canvas-problems">
            <summary>{problems.length === 1
              ? t("canvas.problemOne", "1 part is not shown as in the file.")
              : t("canvas.problemMany", "{count} parts are not shown as in the file.", { count: problems.length })}</summary>
            <ul>{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
          </details>
        )}

        {canWrite && selectionBox && !editedId && !gesture.current && (
          <SelectionBar frame={frame} around={selectionBox} view={view}>
            <ToolButton icon="trash" label={t("canvas.delete", "Delete")} onClick={removeSelection} />
            <ToolButton icon="palette" label={t("canvas.color", "Color")} pressed={panel === "color"}
              onClick={() => setPanel(panel === "color" ? null : "color")} />
            <ToolButton icon="focus" label={t("canvas.zoomToSelection", "Zoom to selection")}
              onClick={() => fitTo(selectionBox)} />
            {single && selectedNodes[0] && editable(selectedNodes[0]) && (
              <ToolButton icon="edit" label={t("canvas.editText", "Edit text")} onClick={() => edit(selectedNodes[0])} />
            )}
            {single && selectedEdges[0] && (
              <EdgeLabelField key={selectedEdges[0].id} label={selectedEdges[0].label ?? ""}
                onSave={(label) => save([{ op: "edit_edge", id: selectedEdges[0]!.id, label: label === "" ? null : label }])} />
            )}
            {panel === "color" && <ColorSwatches color={selectionColor} onChange={applyColor} />}
          </SelectionBar>
        )}

        {editedId && <div ref={setFormatBar} className="canvas-formatbar" />}

        <div className="canvas-zoombar" role="group" aria-label={t("canvas.zoom", "Zoom")}>
          <ToolButton icon="zoomIn" label={t("canvas.zoomIn", "Zoom in")} onClick={() => zoom(ZOOM_STEP)} />
          <ToolButton icon="zoomOut" label={t("canvas.zoomOut", "Zoom out")} onClick={() => zoom(1 / ZOOM_STEP)} />
          <ToolButton icon="fit" label={t("canvas.zoomFit", "Zoom to fit")}
            title={`${t("canvas.zoomFit", "Zoom to fit")} · ${counts}`} onClick={() => fitView()} />
          <ToolButton icon="reset" label={t("canvas.zoomReset", "Reset zoom")}
            title={`${t("canvas.zoomReset", "Reset zoom")} · ${Math.round(view.scale * 100)}%`} onClick={resetZoom} />
        </div>

        {canWrite && (
          <div className="canvas-toolbar" role="toolbar" aria-label={t("canvas.tools", "Canvas tools")}>
            <ToolButton icon="text" label={t("canvas.addText", "Add text card")} onClick={() => addText()} />
            <ToolButton icon="note" label={t("canvas.addNote", "Add note card")} pressed={panel === "note"}
              onClick={() => pick("note")} />
            <ToolButton icon="media" label={t("canvas.addMedia", "Add media or file card")} pressed={panel === "file"}
              onClick={() => pick("file")} />
            <ToolButton icon="live" label={t("canvas.addLive", "Add tasks or a Hearth card")} pressed={panel === "live"}
              onClick={() => pick("live")} />
            <ToolButton icon="group" label={t("canvas.addGroup", "Add group")} onClick={() => addGroup()} />
            <ToolButton icon="link" label={t("canvas.addLink", "Add link card")} pressed={panel === "link"}
              onClick={() => pick("link")} />
            <span className="canvas-tool-sep" aria-hidden="true" />
            <ToolButton icon="undo" label={t("canvas.undo", "Undo")} disabled={!stack.canUndo()} onClick={() => step("undo")} />
            <ToolButton icon="redo" label={t("canvas.redo", "Redo")} disabled={!stack.canRedo()} onClick={() => step("redo")} />
          </div>
        )}
        {canWrite && panel && panel !== "color" && (
          <div className="canvas-pickers">
            {(panel === "note" || panel === "file") && (
              <PathPicker host={host} kind={panel} onClose={() => setPanel(null)} onPick={(path) => {
                setPanel(null);
                addNode({ type: "file", file: path, ...fileCardSize(path) });
              }} />
            )}
            {panel === "live" && (
              <LivePicker host={host} onClose={() => setPanel(null)} onPick={(text) => {
                setPanel(null);
                addNode({ type: "text", text, width: 400, height: 360 });
              }} />
            )}
            {panel === "link" && (
              <LinkPicker onClose={() => setPanel(null)} onPick={(url) => {
                setPanel(null);
                addNode({ type: "link", url, width: 400, height: 300 });
              }} />
            )}
          </div>
        )}
      </div>
      {menu && <PopMenu key={`${menu.x} ${menu.y}`} at={pointBox(menu.x, menu.y)} items={menuItems(menu.at, menu.over)}
        label={t("canvas.menu", "Canvas menu")} onClose={() => { setMenu(null); frame.current?.focus({ preventScroll: true }); }} />}
    </section>
  );
}

export default CanvasView;
