import { fileEdited } from "./file-dates.ts";
import { OfferNote } from "./follow-link.ts";
import { bytesOf } from "./file-upload";
import { useContext,
  lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState,
  type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject,
} from "react";
import {
  GRID, NOTHING, anchor, arrowPath, bounds, canvasColor, clickSelect, connectChange, deleteChanges, edgeGeometry, edgeSides, fit, keepSame,
  groupsInOrder, isSelected, movedWith, nearestSide, newCanvasId, nodeAt, parseCanvas, drawCurve, pendingEdgeCurve, rectBetween,
  reconnectChange, reconnected, rectSelect, snapMove, snapResize, curvePoint, wheelZoom, ZOOM_STEP,
  type Canvas, type CanvasNode, type Corner, type EdgeEnd, type Gap, type Guide, type Point, type Rect,
  type Selection, type Side, type TextSize,
} from "./canvas";
import { flushSync } from "react-dom";
import type { ShowCards } from "./canvas-export";
import { errorMessage, type CanvasChange, type CanvasNewNode, type NoteHost, type Snapshot } from "./host";
import { UndoStack } from "./history";
import { savesOnLeave } from "./leave-safely";
import { t } from "./i18n";
import { writeProperty } from "./base-write";
import { useSettings } from "./settings";
import { viewShowing, type GlideEdge, type View } from "./canvas-glide";
import { CanvasGuides } from "./canvas-guides";
import { CanvasFloats } from "./canvas-floats";
import { inCard } from "./float-rooms";
import { FloatContext } from "./floating";
import { LASTING_LAYER, useBoardView, useCanvasGlide, type BoardView } from "./use-canvas-glide";
import type { CardContext } from "./canvas-card";
import { BoardCard, BoardEdge, drawnCurve, type BoardCalls, type CardLook } from "./canvas-node";
import { anchored, fitSize, groupFit } from "./canvas-fit";
import { inSight, onScreen, toolbarPlace } from "./canvas-place";
import { fileCardSize, soleFence } from "./canvas-embed";
import { readBefore, readOnce } from "./use-read";
import { isDrawingPath } from "./drawing-model";
import {
  CanvasIcon, ColorSwatches, EdgeLabelField, LinkPicker, LivePicker, PathPicker, PRESETS, ToolButton, type ToolIcon,
} from "./canvas-tools";
import { CARDS, clipOf, copied, pasteChanges, readClip, wholeClip, wordsClip, type Clip } from "./canvas-clipboard";
import { filesOfClipboard, pictureSize, systemFiles, wordsWereCopied } from "./canvas-paste";
import { pasteInto } from "./menu-clipboard";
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
function SelectionBar({ frame, around, board, children }: { frame: RefObject<HTMLElement | null>; around: Rect; board: BoardView; children: ReactNode }) {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  useBarPlace(bar, frame, around, board);
  return <div ref={setBar} className="canvas-selbar" role="toolbar" aria-label={t("canvas.selectionTools", "Selection")}>{children}</div>;
}

/** The rectangle of a selection being drawn, over everything on the board. */
function Marquee({ board, rect }: { board: BoardView; rect: Rect }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = (view: View) => {
      const at = onScreen(rect, view);
      if (box.current) Object.assign(box.current.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` });
    };
    place(board.shown.current);
    return board.follow(place);
  }, [board, rect]);
  return <div ref={box} className="canvas-marquee" />;
}

/** Keeps a bar beside a card, whatever moves. */
function useBarPlace(bar: HTMLElement | null, frame: RefObject<HTMLElement | null>, card: Rect | undefined, { shown, follow }: BoardView) {
  /** What it takes to place the bar, measured once: while the board moves, only the place changes. */
  const sizes = useRef<{ bar: { width: number; height: number }; frame: { width: number; height: number }; taken?: Rect } | null>(null);
  const place = () => {
    const size = sizes.current;
    if (!bar || !card || !size) return;
    const { x, y } = toolbarPlace(onScreen(card, shown.current), size.bar, size.frame, size.taken);
    Object.assign(bar.style, { left: `${x}px`, top: `${y}px`, visibility: size.bar.height ? "visible" : "hidden" });
  };
  const measure = () => {
    const element = frame.current;
    if (!bar || !element) return;
    const zoom = element.querySelector<HTMLElement>(".canvas-zoombar");
    sizes.current = { bar: { width: bar.offsetWidth, height: bar.offsetHeight }, frame: { width: element.clientWidth, height: element.clientHeight },
      taken: zoom ? { x: zoom.offsetLeft, y: zoom.offsetTop, width: zoom.offsetWidth, height: zoom.offsetHeight } : undefined };
    place();
  };
  const latest = useRef({ place, measure });
  latest.current = { place, measure };
  useLayoutEffect(() => { latest.current.measure(); }, [bar]);
  // Only placed, not measured: that would have the browser lay the board out once more for every step of a drag.
  useLayoutEffect(() => { latest.current.place(); });
  useEffect(() => follow(() => latest.current.place()), [follow]);
  // The bar changes size: it loads, and it opens a field for a link. So do the frame and what else stands on it.
  useEffect(() => {
    if (!bar) return;
    const watch = new ResizeObserver(() => latest.current.measure());
    for (const part of [bar, frame.current, frame.current?.querySelector(".canvas-zoombar")]) if (part) watch.observe(part);
    return () => watch.disconnect();
  }, [bar, frame]);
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
// A link card shows its page as a card or in a frame (canvas-link.tsx). A frame
// ignores the pointer until its card is selected, so dragging, panning and
// zooming work over it, and all frames do while a press on the board lasts: a
// page takes every pointer event over it, and the board would never hear that
// the button was let go.
//
// The view is not React state while it moves (use-canvas-glide.ts), and each
// card and edge is drawn again only when it changes (canvas-node.tsx).

/** A new node without its id and position, which addNode chooses. */
type NodeKind = CanvasNewNode extends infer N ? N extends unknown ? Omit<N, "id" | "x" | "y"> : never : never;

/** How a card looks in a picture of the board, and how many stand at once for it. */
const POSE: CardLook = { selected: false, active: false, corners: false, moving: false, aim: null, edited: false, ready: true, visible: true };
const POSED = 24;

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
/** How soon after a press on a corner another one fits the card, and how near. */
const TWICE = { ms: 500, px: 12 };
/** How long after a press of the middle button what it pastes on Linux is no paste for the board. */
const MIDDLE_PASTE = 400;
/** How long a paste chosen in the menu may take to arrive: a desktop asks the system for it. */
const MENU_PASTE = 3000;

/** So many cards moved at once are still drawn lifted, each with its shadow. */
const LIFTED = 12;

/** Room a group's label takes above it. */
const LABEL_ROOM = 36;
/** Room the phone's formatting tools take on the keyboard. */
const PHONE_TOOLS = 64;

/** A note is edited in its card, a part of one in its own tab. */
const isNote = (node: CanvasNode): node is CanvasNode & { type: "file" } =>
  node.type === "file" && /\.md$/i.test(node.file) && !isDrawingPath(node.file) && !node.subpath;
const editable = (node: CanvasNode) => node.type === "text" || isNote(node);

/** The picture a press or a drag starts on, where the card is what is meant: not in text being written, on a button, or on something that is dragged itself. */
const pictureUnder = (target: EventTarget): Element | null => (target instanceof HTMLImageElement
  && !target.closest(`${CONTROLS}, a, button, [draggable="true"], [contenteditable="true"]`) ? target : null);

const boxOf = (node: Rect): Rect => ({ x: node.x, y: node.y, width: node.width, height: node.height });

/** What a card or an edge was last drawn from, and what came of it. */
type Drawn = { from: unknown[]; element: ReactNode };

const NO_GUIDES: { lines: Guide[]; gaps: Gap[] } = { lines: [], gaps: [] };
/** What scrolls in a card. In a lasting layer canvas.css hides its overflow, and the board scrolls it (see `data-layer` there). */
const SCROLLERS = ".canvas-file-body, .canvas-card-editor, .pdf-stage, .bv-tablist, .bv-scroll, .bv-board, .bv-tl-scroll, .bv-list, .base-scroll, .tboard, .embed-table, .u-table, .u-raw, .u-code pre, .u-math-display, .mermaid-frame, .canvas-md :is(pre, table)";
/** What scrolls under the pointer, in a card in use. */
function scroller(over: Element): Element | null {
  const target = inCard(over);
  const layer = target.closest(".canvas-frame[data-layer]") !== null;
  const card = target.closest(".canvas-node.live");
  for (let at: Element | null = target; card && at && at !== card; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    const kind = layer && at.matches(SCROLLERS) ? /auto|scroll|hidden/ : /auto|scroll/;
    if ((kind.test(overflowY) && at.scrollHeight > at.clientHeight + 1)
      || (kind.test(overflowX) && at.scrollWidth > at.clientWidth + 1)) return at;
  }
  return null;
}

/** Writes one change list, planning it again on a newer version of the file. */
async function writeChanges(host: NoteHost, note: Snapshot, changes: CanvasChange[]): Promise<Snapshot> {
  let latest = note;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const patch = await host.planCanvasChanges(latest.source, changes);
    if (!patch) return latest;
    try {
      const saved = await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
      fileEdited(host, saved.path);
      return saved;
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
  const gesture = useRef<Gesture | null>(null);
  /** Touch points on the frame, for a two-finger pinch. */
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; center: Point; view: View } | null>(null);
  /** The layer beside the board for pages and videos; only where the board stays one layer. */
  const [floats] = useState(() => (LASTING_LAYER ? new CanvasFloats() : null));
  const board = useBoardView(frame, floats);
  /** `view` is where the board came to rest; `viewRef` where it is at this moment. */
  const { view, shown: viewRef, jump, glide, settle } = board;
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
      cardBases.current.set(id, { text, ...(node ? { box: boxOf(node) } : { textSize: "large" }),
        ...(node?.type === "text" && node.textSize ? { textSize: node.textSize } : {}) });
    }
    setEditing({ id, text: waiting?.text ?? text });
  }
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [guides, setGuides] = useState(NO_GUIDES);
  /** What waits for the end of a press, such as the selection's bar, is drawn then. */
  const [, released] = useReducer((count: number) => count + 1, 0);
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
  /** The group whose name is being written. */
  const [naming, setNaming] = useState<string | null>(null);
  const [formatBar, setFormatBar] = useState<HTMLDivElement | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [panel, setPanel] = useState<"note" | "file" | "live" | "link" | "color" | null>(null);
  /** The canvas's own menu: where it is on the screen and on the board. */
  const [menu, setMenu] = useState<{ x: number; y: number; at: Point; over: boolean } | null>(null);
  /** The right button was pressed: the browser's own menu event for it says nothing new. */
  const rightPress = useRef(false);
  /** Where the pointer last was over the board, for a paste. */
  const pointer = useRef<Point | null>(null);
  /** Where the menu was opened that a paste comes from. */
  const menuAt = useRef<{ at: Point; until: number } | null>(null);
  /** When the middle button was last down. */
  const middleAt = useRef(-Infinity);
  /** The last press on a corner that moved nothing. */
  const cornerPress = useRef<{ id: string; corner: Corner; at: number; x: number; y: number } | null>(null);
  /** Where a card picked from the menu goes; the toolbar's go in the middle. */
  const addAt = useRef<Point | undefined>(undefined);
  const { settings } = useSettings();
  /** The last place of the pointer in a drag, until the cards are there. */
  const dragAt = useRef<{ clientX: number; clientY: number; altKey: boolean } | null>(null);
  const dragRun = useRef(0);
  const dragStepRef = useRef(() => {});
  useEffect(() => () => cancelAnimationFrame(dragRun.current), []);
  const drawnCards = useRef(new Map<string, Drawn>());
  const drawnEdges = useRef(new Map<string, Drawn>());
  const latest = useRef(note);
  latest.current = note;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const history = useRef(new UndoStack());
  const [, setHistoryTick] = useState(0);
  /** A pointer press is choosing the selection, so a card's focus does not. */
  const pressing = useRef(false);
  /** The offset of an arrow-key move not yet saved. */
  const nudge = useRef<{ dx: number; dy: number } | null>(null);

  /** The canvas as last read: what is the same in a newer version stays the same object, so its card is not drawn again. */
  const lastCanvas = useRef<Canvas | null>(null);
  const parsed = useMemo((): { canvas: Canvas } | { error: string } => {
    try { return { canvas: (lastCanvas.current = keepSame(lastCanvas.current, parseCanvas(note.source))) }; } catch (error) { return { error: (error as Error).message }; }
  }, [note.source]);
  const canvas = "canvas" in parsed ? parsed.canvas : null;
  const nodes = useMemo(
    () => (canvas?.nodes ?? []).map((node) => (drafts[node.id] ? { ...node, ...drafts[node.id] } : node)),
    [canvas, drafts]);
  const edges = useMemo(() => canvas?.edges ?? [], [canvas]);
  const drawOrder = useMemo(() => nodes.map(({ id, type }) => ({ id, group: type === "group" })), [nodes]);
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
  const offerNote = useContext(OfferNote);
  const calls = useRef({ onOpen, onStatus, onVaultChanged, onOpenTasks, offerNote });
  calls.current = { onOpen, onStatus, onVaultChanged, onOpenTasks, offerNote };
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
      const { onOpen, onStatus, offerNote } = calls.current;
      void host.resolveLink(latest.current.path, target).then((found) => {
        if (found) onOpen(found.path + (found.heading ? `#${found.heading}` : ""));
        else if (offerNote) offerNote(target, latest.current.path, (path) => onOpen(path));
        else onStatus(t("canvas.noLinkTarget", "No file named {target} yet.", { target }));
      }, (error) => onStatus(errorMessage(error)));
    },
    openPath: (path: string) => calls.current.onOpen(path),
    editBaseProperty: canWrite ? (path, edit) => writeProperty(cardFiles, path, edit) : undefined,
    openTasks: () => calls.current.onOpenTasks?.(),
    onVaultChanged: () => calls.current.onVaultChanged?.(),
  }), [host, cardFiles, note.path, canWrite, refresh, settings.relativeDates, settings.loadRemote]);

  const fitTo = (target: Rect | null, at: "glide" | "jump" = "glide") => {
    const element = frame.current;
    if (!element) return;
    const next = fit(target, element.clientWidth, element.clientHeight, 48);
    if (at === "jump") { jump(next); settle(); }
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
      const editor = element.hasAttribute("data-layer") ? target.closest(".canvas-card-editor") : null;
      if (!editor && target.closest(CONTROLS)) return;
      const pinch = event.ctrlKey || event.metaKey;
      // Over the selected card's own content the wheel scrolls that.
      if (editor && pinch) return;
      const inside = pinch ? null : editor ?? scroller(target);
      if (inside && !element.hasAttribute("data-layer")) return;
      event.preventDefault();
      if (inside) {
        const unit = event.deltaMode === 1 ? 100 / 3 : event.deltaMode === 2 ? inside.clientHeight : 1;
        const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
        inside.scrollBy({ left: dx * unit, top: dy * unit, behavior: "instant" });
        return;
      }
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
  /** Every change waiting for a pause or for a key to be let go. */
  const writeAll = useRef<() => Promise<void>>(async () => {});
  writeAll.current = async () => {
    saveNudge();
    const written = await Promise.all([...cardWrites.current.keys()].map((id) => flushCard(id)));
    await queue.current;
    if (written.includes(false)) throw new Error("a card is not saved");
  };
  useEffect(() => savesOnLeave(() => writeAll.current()), []);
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
  function save(changes: CanvasChange[], drafted: string[] = [], done?: (saved: boolean) => void) {
    if (!changes.length) return;
    onStatus(t("canvas.saving", "Saving…"));
    let kept = false;
    queue.current = queue.current.then(async () => {
      try {
        const before = latest.current;
        const written = await writeChanges(host, before, changes);
        if (written.source !== before.source) {
          history.current.record(before.source, written.source, Date.now(), false);
          setHistoryTick((tick) => tick + 1);
        }
        latest.current = written;
        kept = true;
        onNote(written);
        onStatus(t("canvas.saved", "Saved."));
      } catch (error) {
        onStatus(errorMessage(error));
      } finally {
        if (drafted.length) {
          setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !drafted.includes(id))));
        }
        done?.(kept);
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
        fileEdited(host, written.path);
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
      x: ((element?.clientWidth ?? 0) / 2 - viewRef.current.x) / viewRef.current.scale,
      y: ((element?.clientHeight ?? 0) / 2 - viewRef.current.y) / viewRef.current.scale,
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
    else onStatus(t("canvas.cutKept", "Copied. The original stays, because it holds something a pasted card would not have, such as a group's background image."));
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
    // On Linux the middle button pastes what was last selected; on the board it pans.
    if (gesture.current?.kind === "pan" || performance.now() - middleAt.current < MIDDLE_PASTE) { event.preventDefault(); return; }
    if (pasteFrom(event.clipboardData)) event.preventDefault();
  };
  /** Adds what a clipboard holds where the pointer is, or where the menu was; false when there is nothing for a board. */
  function pasteFrom(clipboard: DataTransfer): boolean {
    const chosen = menuAt.current && performance.now() < menuAt.current.until ? menuAt.current.at : null;
    menuAt.current = null;
    const at = chosen ?? pointer.current ?? viewCenter();
    const words = clipboard.getData("text/plain");
    const cards = readClip(clipboard.getData(CARDS), words);
    // A program that copies a picture may add words for it, such as its address: the picture is what was meant.
    const files = cards || wordsWereCopied(words, clipboard.getData("text/html")) ? [] : filesOfClipboard(clipboard, !!host.clipboardPicture);
    if (files.length && host.importAttachment) { void pasteFiles(at, async () => files); return true; }
    const found = cards ?? wordsClip(words);
    if (found) { paste(found, at); return true; }
    // Some system webviews hand over nothing for a screenshot or a copied file; there the app asks the system.
    if (!host.clipboardPicture || !host.importAttachment) return false;
    void pasteFiles(at, () => systemFiles(host, note.path));
    return true;
  }
  /** Puts files into the vault and a card for each on the board, in a row around `at`, as one step to undo. */
  async function pasteFiles(at: Point, get: () => Promise<(File | string)[]>) {
    try {
      const found = await get();
      if (!found.length) return;
      onStatus(t("canvas.addingFiles", "Adding to the canvas…"));
      const cards: { file: string; width: number; height: number }[] = [];
      for (const item of found) {
        const file = typeof item === "string" ? item
          : (await host.importAttachment!({ bytes: await bytesOf(item), name: item.name, notePath: note.path })).path;
        cards.push({ file, ...(typeof item === "string" ? null : await pictureSize(item)) ?? fileCardSize(file) });
      }
      calls.current.onVaultChanged?.();
      // The board may have changed while the files were stored.
      const now = parseCanvas(latest.current.source);
      const taken = new Set([...now.nodes, ...now.edges].map((item) => item.id));
      let left = onGrid(at.x - (cards.reduce((sum, card) => sum + card.width + GRID, -GRID)) / 2);
      const added = cards.map((card): CanvasNewNode => {
        const id = newCanvasId(taken);
        taken.add(id);
        let [x, y] = [left, onGrid(at.y - card.height / 2)];
        left += Math.ceil((card.width + GRID) / GRID) * GRID;
        while (now.nodes.some((node) => node.x === x && node.y === y)) { x += 2 * GRID; y += 2 * GRID; }
        return { ...card, id, type: "file", x, y };
      });
      save(added.map((node): CanvasChange => ({ op: "add", node })));
      setSelection({ nodes: added.map((node) => node.id), edges: [] });
      setPanel(null);
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }
  // A board that was just opened does not have the keys yet: a paste made with the pointer over it is still for it.
  const strayPaste = useRef<(event: globalThis.ClipboardEvent) => void>(() => {});
  strayPaste.current = (event) => {
    const target = event.target;
    if (!canWrite || event.defaultPrevented || !event.clipboardData || !pointer.current || !frame.current || !(target instanceof HTMLElement)
      || frame.current.contains(target) || target.closest(".canvas-frame, textarea, input, select, [contenteditable], dialog, [role=dialog]")) return;
    if (performance.now() - middleAt.current < MIDDLE_PASTE) return;
    if (pasteFrom(event.clipboardData)) event.preventDefault();
  };
  useEffect(() => {
    const heard = (event: globalThis.ClipboardEvent) => strayPaste.current(event);
    document.addEventListener("paste", heard);
    return () => document.removeEventListener("paste", heard);
  }, []);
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
    const board = frame.current;
    if (!board) return;
    // The same event the keyboard makes, so a picture comes along too.
    menuAt.current = { at, until: performance.now() + MENU_PASTE };
    board.focus({ preventScroll: true });
    void pasteInto(board);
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
    const id = addNode({ type: "text", text: "", textSize: "large", width: 260, height: 140 }, at);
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

  /** Writes a group's name on its label; the label comes into view first. */
  function startName(id: string) {
    const [node, element] = [byId.get(id), frame.current];
    if (!canWrite || node?.type !== "group" || !element) return;
    if (!selection.nodes.includes(id) || !single) select({ nodes: [id], edges: [] });
    setNaming(id);
    const high = 40 / viewRef.current.scale;
    glide((current) => viewShowing(current, { x: node.x, y: node.y - high, width: Math.min(node.width, 240 / current.scale), height: high }, element.clientWidth, element.clientHeight), 160);
  }
  function endName(id: string, name: string | null) {
    const node = saved.get(id);
    const label = name?.trim() || null;
    const close = () => setNaming((now) => (now === id ? null : now));
    // The keys go back to the group, unless a press elsewhere has taken them.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".canvas-group-name")) active.closest<HTMLElement>(".canvas-node")?.focus({ preventScroll: true });
    if (name === null || node?.type !== "group" || label === (node.label || null)) close();
    // The field stays until the file has the name, so the old one does not flash.
    else save([{ op: "edit", id, label }], [], close);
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

  /** The middle button pans: the browser neither scrolls with it, nor opens a link, nor pastes when it is let go, except into text being written. */
  const noMiddle = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button === 1 && event.currentTarget.contains(event.target as HTMLElement)
      && !(event.type === "mouseup" && (event.target as HTMLElement).closest("textarea, input, [contenteditable=true]"))) event.preventDefault();
  };

  /** A press on the board began: until it ends no page in a frame takes the pointer. Written at once, before the press selects a card. */
  const press = () => frame.current?.toggleAttribute("data-pressed", true);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // A menu or window of a card is drawn elsewhere on the page.
    if (!event.currentTarget.contains(target)) return;
    rightPress.current = event.button === 2 && event.pointerType !== "touch";
    // The middle and the right button pan from anywhere on the board; the right one opens the menu when let go in place.
    if ((event.button === 1 || event.button === 2) && event.pointerType !== "touch") {
      if (target.closest(`${CONTROLS}, textarea, input`) || (event.button === 2 && target.closest(".canvas-live:not([inert])"))) return;
      if (event.button === 1) middleAt.current = performance.now();
      gesture.current = { kind: "pan", x: event.clientX, y: event.clientY, view: viewRef.current, moved: false, button: event.button };
      press();
      return;
    }
    // What is live in the selected card takes its own presses (in any other it is inert); a picture has none, so it moves its card.
    if (target.closest(`${CONTROLS}, .canvas-live, textarea, input`) && !pictureUnder(target)) return;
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
          dragAt.current = null;
          const ids = held.kind === "move" ? held.along.map((item) => item.id) : [held.id];
          setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))));
        }
        gesture.current = null;
        setGuides(NO_GUIDES);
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
    pressing.current = true;
    press();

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
    // Let go where the board could not hear it, such as over another window.
    if (event.pointerType === "mouse" && event.buttons === 0 && event.currentTarget.hasAttribute("data-pressed")) { endGesture(event); return; }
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
    if (held.kind === "pan") {
      frame.current?.toggleAttribute("data-panning", true);
      jump({ ...held.view, x: held.view.x + event.clientX - held.x, y: held.view.y + event.clientY - held.y });
      return;
    }
    // A mouse may tell of many moves between two pictures: the cards take the last of them.
    dragAt.current = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey };
    dragRun.current ||= requestAnimationFrame(() => { dragRun.current = 0; dragStepRef.current(); });
  };

  /** Takes what is dragged to where the pointer last was. */
  const dragStep = () => {
    const [held, event] = [gesture.current, dragAt.current];
    dragAt.current = null;
    if (!event || (held?.kind !== "move" && held?.kind !== "resize")) return;
    const { scale } = viewRef.current;
    const options = { enabled: !event.altKey, threshold: SNAP / scale, grid: GRID };
    const dx = (event.clientX - held.x) / scale;
    const dy = (event.clientY - held.y) / scale;
    if (held.kind === "resize") {
      const others = nodes.filter((node) => node.id !== held.id).map(boxOf);
      const result = snapResize(held.box, held.corner, dx, dy, others, options);
      const next = { x: Math.round(result.box.x), y: Math.round(result.box.y), width: Math.round(result.box.width), height: Math.round(result.box.height) };
      held.last = next;
      setGuides({ lines: result.guides, gaps: [] });
      setDrafts((current) => ({ ...current, [held.id]: next }));
      return;
    }
    const moving = new Set(held.along.map((item) => item.id));
    const others = nodes.filter((node) => !moving.has(node.id));
    // Cards keep equal gaps to cards, and groups to groups: what stands in a group has the group all around it.
    const groups = held.ids.every((id) => saved.get(id)?.type === "group");
    const spaced = others.filter((node) => (node.type === "group") === groups);
    const result = snapMove({ ...held.lead, x: held.lead.x + dx, y: held.lead.y + dy }, others, { ...options, spaced });
    held.dx = Math.round(result.box.x - held.lead.x);
    held.dy = Math.round(result.box.y - held.lead.y);
    setGuides({ lines: result.guides, gaps: result.gaps });
    draftMove(held.along, held.dx, held.dy);
  };
  dragStepRef.current = dragStep;

  const endGesture = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (cancelled) dragAt.current = null;
    else dragStep();
    touches.current.delete(event.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    pressing.current = false;
    const held = gesture.current;
    gesture.current = null;
    setGuides(NO_GUIDES);
    frame.current?.removeAttribute("data-panning");
    frame.current?.removeAttribute("data-pressed");
    if (event.button === 1) middleAt.current = performance.now();
    if (!held) return;
    released();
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
    if (held.kind === "resize" && !held.moved && !cancelled) {
      const [before, now] = [cornerPress.current, { id: held.id, corner: held.corner, at: performance.now(), x: event.clientX, y: event.clientY }];
      const twice = before && before.id === now.id && before.corner === now.corner && now.at - before.at < TWICE.ms
        && Math.hypot(now.x - before.x, now.y - before.y) < TWICE.px;
      cornerPress.current = twice ? null : now;
      if (twice) fitCards([held.id], held.corner);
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

  /** Fits cards to what is in them; the corner opposite `corner` stays where it is. */
  function fitCards(ids: string[], corner: Corner) {
    const fitted: Record<string, Rect> = {};
    let empty: CanvasNode | undefined;
    for (const id of ids) {
      const node = saved.get(id);
      const element = frame.current?.querySelector<HTMLElement>(`.canvas-node[data-id="${CSS.escape(id)}"]`);
      if (!node || !element) continue;
      const size = node.type === "group" ? null : fitSize(element);
      const box = node.type === "group" ? groupFit(canvas?.nodes ?? [], node) : size && anchored(boxOf(node), corner, size);
      if (!box) empty = node;
      else if (box.x !== node.x || box.y !== node.y || box.width !== node.width || box.height !== node.height) fitted[id] = box;
    }
    if (empty) onStatus(empty.type === "group" ? t("canvas.fitEmptyGroup", "There is nothing in this group to fit it to.")
      : t("canvas.fitNoSize", "This card has no size of its own to fit to."));
    const changed = Object.keys(fitted);
    if (!changed.length) return;
    setDrafts((current) => ({ ...current, ...fitted }));
    save(changed.map((id): CanvasChange => ({ op: "edit", id, ...fitted[id] })), changed);
  }

  /** The board moves the card a picture is on: the browser must not carry the picture away instead, which would end the press. */
  const onDragStart = (event: DragEvent<HTMLDivElement>) => { if (pictureUnder(event.target)) event.preventDefault(); };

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
    frame.current?.removeAttribute("data-pressed");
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
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); inCard(target).closest<HTMLElement>(".canvas-node")?.focus(); }
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    if (key === "Escape") {
      if (gesture.current?.kind === "link") { gesture.current = null; setPending(null); }
      if (gesture.current?.kind === "rewire") { gesture.current = null; setRewire(null); event.preventDefault(); return; }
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
    } else if (canWrite && only?.type === "group" && (key === "Enter" || key === "F2") && target.closest(".canvas-node") === target) {
      startName(only.id);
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
    if (event.key.startsWith("Arrow")) saveNudge();
  };
  function saveNudge() {
    if (!canWrite || !nudge.current) return;
    const { dx, dy } = nudge.current;
    nudge.current = null;
    const ids = selection.nodes.filter((id) => saved.has(id));
    if (!ids.length || (dx === 0 && dy === 0)) return;
    save([{ op: "move", ids, dx, dy }], alongWith(ids).map((item) => item.id));
  }

  /** The edges as they are drawn: one whose end is over a card is on that card already. */
  const shownEdges = edges.map((edge) => (rewire?.id === edge.id && rewire.target
    ? reconnected(edge, rewire.end, rewire.target.id, rewire.target.side) : edge));
  const loose = rewire && !rewire.target ? rewire : null;
  const glides = (edge: (typeof edges)[number]): GlideEdge => {
    const [from, to] = [byId.get(edge.fromNode), byId.get(edge.toNode)];
    const sides = from && to ? edgeSides(edge, from, to) : undefined;
    const free = loose?.id === edge.id ? loose : null;
    return { id: edge.id, key: free ? "free" : `${edge.fromNode} ${sides?.fromSide} ${edge.toNode} ${sides?.toSide}`,
      ends: free ? undefined : [edge.fromNode, edge.toNode], curve: (box) => {
        const [a, b] = [box(edge.fromNode), box(edge.toNode)];
        return a && b && sides ? drawnCurve(edge, a, b, free, sides) : null;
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
  useCanvasGlide(frame, nodes.map((node) => [node.id, boxOf(node)]), gliding, floats, drawOrder);
  const editedId = editing?.id ?? noteEdit;
  const named = naming ? byId.get(naming) : undefined;
  useBarPlace(formatBar, frame, editedId ? byId.get(editedId) : undefined, board);
  // A finger scrolls what the selected card holds only when there is more of it than fits.
  useEffect(() => {
    const body = frame.current?.querySelector<HTMLElement>(".canvas-node.live .canvas-file-body");
    if (!body) return;
    const look = () => body.toggleAttribute("data-scrolls", body.scrollHeight > body.clientHeight + 1);
    const watch = new ResizeObserver(look);
    for (const part of [body, ...Array.from(body.children)]) watch.observe(part);
    return () => { watch.disconnect(); body.removeAttribute("data-scrolls"); };
  }, [selection, seen, editedId]);

  /** What the cards and edges call: always the latest, under functions that stay the same. */
  const latestCalls = useRef<BoardCalls>(null!);
  latestCalls.current = {
    focused: (id) => {
      const [element, node] = [frame.current, byId.get(id)];
      if (pressing.current || !element || !node) return;
      // Reached with the keyboard: the board brings the card into view, never the browser.
      glide((current) => viewShowing(current, node, element.clientWidth, element.clientHeight), 160);
      if (!selection.nodes.includes(id)) select({ nodes: [id], edges: [] });
    },
    edgeFocused: (id) => { if (!pressing.current && !selection.edges.includes(id)) select({ nodes: [], edges: [id] }); },
    hoverEdge,
    startName,
    name: endName,
    edit: (id, event) => {
      const [target, node] = [event.target as HTMLElement, byId.get(id)];
      // Twice on a corner fits the card, and on a connection dot is no wish to write.
      if (node && editable(node) && event.currentTarget.contains(target)
        && !target.closest(`.canvas-live, .canvas-corner, .canvas-dot, button, a, ${CONTROLS}`)) edit(node);
    },
  };
  const cardCalls = useMemo<BoardCalls>(() => ({
    focused: (id) => latestCalls.current.focused(id), edgeFocused: (id) => latestCalls.current.edgeFocused(id),
    startName: (id) => latestCalls.current.startName(id), name: (id, name) => latestCalls.current.name(id, name),
    hoverEdge: (id) => latestCalls.current.hoverEdge(id), edit: (id, event) => latestCalls.current.edit(id, event),
  }), []);
  // The keyboard on a phone covers half the board: the card being written stays above it.
  const showEdited = useRef(() => {});
  showEdited.current = () => {
    // Of a group only its label is written.
    const [board, shown, node] = [frame.current, window.visualViewport, editedId ? byId.get(editedId) : named && { ...boxOf(named), width: 1, height: 1 }];
    if (!board || !shown || !node) return;
    const top = board.getBoundingClientRect().top;
    const room = Math.min(board.clientHeight, shown.offsetTop + shown.height - top - PHONE_TOOLS);
    if (room < board.clientHeight - PHONE_TOOLS && room > 80) glide((current) => viewShowing(current, node, board.clientWidth, room, 16), 200);
  };
  useEffect(() => {
    if (!editedId && !naming) return;
    const shown = window.visualViewport;
    const moved = () => showEdited.current();
    shown?.addEventListener("resize", moved);
    return () => shown?.removeEventListener("resize", moved);
  }, [editedId, naming]);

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
  // Known by the time the menu asks which of them are live.
  useEffect(() => { for (const node of selectedNodes) if (node.type === "text") void readOnce(host, node.text, soleFence).catch(() => {}); });
  const selectedEdges = selection.edges.map((id) => edges.find((edge) => edge.id === id)).filter((edge) => !!edge);
  const single = selectedNodes.length + selectedEdges.length === 1;

  const aim = (pending ?? (gesture.current?.kind === "rewire" ? rewire : null))?.target;
  const [pickedNodes, pickedEdges] = [new Set(selection.nodes), new Set(selection.edges)];
  /** Something drawn before from the same things is the same element, and React passes over it without looking inside. */
  const drawnBefore = (kind: Map<string, Drawn>, id: string, from: unknown[], draw: () => ReactNode): ReactNode => {
    const before = kind.get(id);
    if (before && before.from.length === from.length && before.from.every((part, at) => part === from[at])) return before.element;
    const element = draw();
    kind.set(id, { from, element });
    return element;
  };
  if (drawnCards.current.size > 2 * nodes.length + 100) drawnCards.current.clear();
  if (drawnEdges.current.size > 2 * edges.length + 100) drawnEdges.current.clear();
  const card = (node: CanvasNode) => {
    const selected = pickedNodes.has(node.id);
    const edited = editedId === node.id;
    const look: CardLook = {
      selected, edited, active: selected && single && !edited, corners: selected && single, moving: !!drafts[node.id],
      naming: naming === node.id && node.type === "group", aim: aim?.id === node.id ? aim.side : null, ready: seen.has(node.id), visible: near.has(node.id),
    };
    const editor = node.type === "text" && editing?.id === node.id
      ? <CardEditor host={host} canvasPath={note.path} id={node.id} text={editing.text} toolbar={formatBar}
        onText={(text) => cardText(node.id, text)} onDone={() => finishText(true)} />
      : node.type === "file" && noteEdit === node.id
        ? <NoteEditor host={host} path={node.file} vaultKey={vaultKey} toolbar={formatBar} onSaved={setWritten} onDone={finishNote}
          onStatus={onStatus} openPath={onOpen} onDraft={onDraft} /> : undefined;
    const text = node.type === "text" ? pendingCardText(node) : undefined;
    const now = node.type === "file" && written?.path === node.file ? written : undefined;
    return drawnBefore(drawnCards.current, node.id, [node, text, host, ctx, canWrite, now, editor, cardCalls, ...Object.values(look)],
      () => <BoardCard key={node.id} node={node} text={text} look={look} host={host} ctx={ctx} canWrite={canWrite}
        saved={now} editor={editor} onText={canWrite && node.type === "text" ? writerOf(node.id) : undefined} calls={cardCalls} />);
  };
  const edgeOf = (edge: (typeof edges)[number]) => {
    const [from, to, free] = [byId.get(edge.fromNode)!, byId.get(edge.toNode)!, loose?.id === edge.id ? loose : null];
    const [picked, held] = [pickedEdges.has(edge.id), rewire?.id === edge.id];
    return drawnBefore(drawnEdges.current, edge.id, [edge, from, to, free, picked, held, cardCalls],
      () => <BoardEdge key={edge.id} host={host} edge={edge} from={from} to={to} loose={free} selected={picked} held={held} calls={cardCalls} />);
  };

  // The edges layer covers every card and the edge being drawn, with room.
  const pendingFrom = pending ? byId.get(pending.from) : undefined;
  const layer = (() => {
    // Where the file has the cards: a card dragged further is still drawn, and the layer does not change with each move.
    const all = bounds(parsed.canvas.nodes) ?? { x: 0, y: 0, width: 0, height: 0 };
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
  // A group's label stands above it: the bar leaves it free, or the second click on a name would land on Delete.
  const barAround = selectionBox && single && selectedNodes[0]?.type === "group"
    ? { ...selectionBox, y: selectionBox.y - LABEL_ROOM * Math.max(1, 1 / view.scale), height: selectionBox.height + LABEL_ROOM * Math.max(1, 1 / view.scale) }
    : selectionBox;
  const selectionColor = selectedNodes.length ? selectedNodes[0].color : selectedEdges[0]?.color;
  const applyColor = (color: string | null) => {
    save([
      ...selectedNodes.map((node): CanvasChange => ({ op: "edit", id: node.id, color })),
      ...selectedEdges.map((edge): CanvasChange => ({ op: "edit_edge", id: edge.id, color })),
    ]);
  };
  const pick = (which: "note" | "file" | "live" | "link") => { addAt.current = undefined; setPanel(panel === which ? null : which); };
  // For a picture of the board its cards stand once more at 100%, a few at a time, unseen: most are out of sight or too small to have words here.
  const [posed, setPosed] = useState<CanvasNode[]>([]);
  const stage = useRef<HTMLDivElement>(null);
  const posing = useRef(false);
  const showCards: ShowCards = async (all, take) => {
    const { settled } = await import("./dom-picture");
    // What runs in a card is taken as it is now, not started anew.
    const running = (id: string) => (id === editedId ? null : frame.current?.querySelector<HTMLElement>(`.canvas-plane > .canvas-node[data-id="${CSS.escape(id)}"]:has(.artifact-view)`) ?? null);
    const rest = all.filter((node) => {
      const card = running(node.id), board = frame.current;
      if (!card || !board) return true;
      const far = board.hasAttribute("data-far"), looks = ["selected", "live", "link-target", "moving"].filter((name) => card.classList.contains(name));
      board.removeAttribute("data-far");
      card.classList.remove(...looks);
      try { take(node, card, card.getBoundingClientRect().width / node.width); } finally { card.classList.add(...looks); board.toggleAttribute("data-far", far); }
      return false;
    });
    try {
      for (let at = 0; at < rest.length; at += POSED) {
        const some = rest.slice(at, at + POSED);
        flushSync(() => setPosed(some));
        if (!stage.current) throw new Error("no board");
        await settled(stage.current);
        const cards = stage.current?.querySelectorAll<HTMLElement>(":scope > .canvas-plane > .canvas-node") ?? [];
        if (cards.length !== some.length) throw new Error("no board");
        some.forEach((node, index) => take(node, cards[index], 1));
      }
    } finally { setPosed([]); }
  };
  async function exportImage(format: "svg" | "png") {
    if (!frame.current || posing.current) return;
    posing.current = true;
    const board = { nodes: nodes.map(node => node.type === "text" ? { ...node, text: pendingCardText(node) } : node), edges };
    const style = getComputedStyle(frame.current);
    try {
      const { saveCanvasImage } = await import("./canvas-export");
      await saveCanvasImage(host, note.path, board, style, format, showCards);
    } catch {
      onStatus(format === "png" ? t("canvas.exportPngFailed", "Could not save the whole canvas as PNG. Try exporting as SVG.")
        : t("canvas.exportFailed", "Could not save the canvas as SVG."));
    } finally { posing.current = false; }
  }

  // The page's own menu offers it too.
  const exporting = useRef(exportImage);
  exporting.current = exportImage;
  useEffect(() => {
    const save = (event: Event) => {
      const { path, format } = (event as CustomEvent<{ path: string; format: "svg" | "png" }>).detail;
      if (path === note.path) void exporting.current(format);
    };
    window.addEventListener("frostflake:save-canvas", save);
    return () => window.removeEventListener("frostflake:save-canvas", save);
  }, [note.path]);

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
      { id: "exportImage", label: t("canvas.exportImage", "Export as image"), disabled: !nodes.length, items: [
        item("svg", undefined, t("canvas.svg", "SVG"), () => void exportImage("svg")),
        item("png", undefined, t("canvas.png", "PNG"), () => void exportImage("png")),
      ] },
    ];
    const only = single ? selectedNodes[0] : undefined;
    // Tasks and cards of the Hearth have their own look.
    const texts = selectedNodes.filter((node) => node.type === "text" && !readBefore(host, node.text, soleFence)) as (CanvasNode & { type: "text" })[];
    const setSize = (textSize: TextSize | null) => save(texts.map((node): CanvasChange => ({ op: "edit", id: node.id, textSize })));
    const large = texts.length > 0 && texts.every((node) => node.textSize === "large");
    const size: PopItem = { id: "textSize", label: t("canvas.textSize", "Text size"), mark: <CanvasIcon name="text" />, items: [
      { label: t("canvas.textNormal", "Normal"), checked: !large, run: () => setSize(null) },
      { label: t("canvas.textLarge", "Large"), checked: large, run: () => setSize("large") },
    ] };
    const color: PopItem = { id: "color", label: t("canvas.color", "Color"), mark: <CanvasIcon name="palette" />, items: [
      { label: t("canvas.colorNone", "No color"), mark: <span className="canvas-swatch none" />, checked: !selectionColor, run: () => applyColor(null) },
      ...PRESETS.map(({ value, label }): PopItem => ({ label, mark: <span className={`canvas-swatch c${value}`} />, checked: selectionColor === value, run: () => applyColor(value) })),
    ] };
    return [
      ...(canWrite && only && editable(only) ? [item("edit", "edit", t("canvas.editText", "Edit text"), () => edit(only))] : []),
      ...(canWrite && only?.type === "group" ? [item("name", "edit", only.label ? t("canvas.renameGroup", "Rename the group") : t("canvas.nameGroup", "Name the group"), () => startName(only.id))] : []),
      ...(only?.type === "file" ? [item("open", "open", t("common.open", "Open"), () => onOpen(only.file + (only.subpath ?? "")))] : []),
      ...(only?.type === "link" ? [item("open", "open", t("common.open", "Open"), () => void host.openUrl(only.url))] : []),
      ...(selectedNodes.length ? [
        ...(canWrite ? [item("cut", "cut", t("canvas.cut", "Cut"), () => menuCopy(true))] : []),
        item("copy", "copy", t("canvas.copy", "Copy"), () => menuCopy()),
      ] : []),
      ...(canWrite ? [pasteItem, "-" as const, color] : []),
      ...(canWrite && texts.length ? [size] : []),
      ...(canWrite && selectedNodes.length ? [item("fitCard", "fit", t("canvas.fitCard", "Fit to content"), () => fitCards(selectedNodes.map((node) => node.id), "se"))] : []),
      ...(canWrite && selectedNodes.length ? [item("group", "group", t("canvas.groupThese", "Add a group around"), () => addGroup())] : []),
      item("focus", "focus", t("canvas.zoomToSelection", "Zoom to selection"), () => fitTo(selectionBox)),
      ...(canWrite ? ["-" as const, item("delete", "trash", t("canvas.delete", "Delete"), removeSelection, { danger: true })] : []),
    ];
  };
  const counts = `${nodes.length === 1 ? t("canvas.oneCard", "1 card") : t("canvas.cards", "{count} cards", { count: nodes.length })}, ${
    edges.length === 1 ? t("canvas.oneConnection", "1 connection") : t("canvas.connections", "{count} connections", { count: edges.length })}`;
  const stack = history.current;

  return (
    <section className="canvas-view" aria-label={t("canvas.region", "Canvas")}>
      <div ref={frame} className="canvas-frame" tabIndex={0} role="application"
        aria-label={t("canvas.application", "Canvas")}
        data-many={Object.keys(drafts).length > LIFTED || undefined}
        onPointerOver={(event) => board.reached(event.target)} onFocus={(event) => board.reached(event.target)}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={(event) => endGesture(event)} onPointerCancel={(event) => endGesture(event, true)}
        onPointerLeave={() => { pointer.current = null; floats?.hover(null); }} onContextMenu={onContextMenu}
        onMouseDown={noMiddle} onMouseUp={noMiddle} onAuxClick={noMiddle}
        onCopy={onCopy} onCut={(event) => onCopy(event, canWrite)} onPaste={onPaste}
        onDragStart={onDragStart} onDoubleClick={onDoubleClick} onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
        <div className="canvas-texture" aria-hidden="true" />
        <div className="canvas-camera"><div className="canvas-plane"><FloatContext.Provider value={floats}>
          {groupsInOrder(nodes).map(card)}
          {(box || pending) && (
            <svg className="canvas-edges" style={{ left: layer.x, top: layer.y }}
              width={layer.width} height={layer.height}
              viewBox={`${layer.x} ${layer.y} ${layer.width} ${layer.height}`}>
              {shownEdges.map(edgeOf)}
              {pending && pendingFrom && (() => {
                const to = pending.target && byId.get(pending.target.id);
                const curve = pendingEdgeCurve(pendingFrom, pending.fromSide, to ? anchor(to, pending.target!.side) : pending.point, pending.target?.side, to);
                return <g data-glide="pending">
                  <path className="canvas-edge-pending" d={drawCurve(curve).path} />
                  <path className="canvas-edge-arrow pending" data-arrows="to" d={arrowPath(curve, { from: false, to: true })} />
                </g>;
              })()}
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
        </FloatContext.Provider></div></div>
        {floats && <div ref={floats.attach} className="canvas-floats" />}
        {marquee && <Marquee board={board} rect={marquee} />}
        <CanvasGuides board={board} lines={guides.lines} gaps={guides.gaps} />

        {problems.length > 0 && (
          <details className="notice canvas-problems">
            <summary>{problems.length === 1
              ? t("canvas.problemOne", "1 part is not shown as in the file.")
              : t("canvas.problemMany", "{count} parts are not shown as in the file.", { count: problems.length })}</summary>
            <ul>{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
          </details>
        )}

        {canWrite && barAround && !editedId && !naming && !gesture.current && (
          <SelectionBar frame={frame} around={barAround} board={board}>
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
                onSave={(label) => new Promise((done) => save([{ op: "edit_edge", id: selectedEdges[0]!.id, label: label === "" ? null : label }], [], done))} />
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
      {posed.length > 0 && <div ref={stage} className="canvas-frame canvas-stage" inert aria-hidden="true"><div className="canvas-plane">
        {posed.map((node) => <BoardCard key={node.id} node={{ ...node, x: 0, y: 0 }} text={node.type === "text" ? node.text : undefined} look={POSE} host={host} ctx={ctx}
          canWrite={canWrite} onText={canWrite && node.type === "text" ? writerOf(node.id) : undefined} calls={cardCalls} />)}
      </div></div>}
      {menu && <PopMenu key={`${menu.x} ${menu.y}`} at={pointBox(menu.x, menu.y)} items={menuItems(menu.at, menu.over)}
        label={t("canvas.menu", "Canvas menu")} onClose={() => { setMenu(null); frame.current?.focus({ preventScroll: true }); }} />}
    </section>
  );
}

export default CanvasView;
