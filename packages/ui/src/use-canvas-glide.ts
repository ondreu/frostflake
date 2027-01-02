import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { arrowPath, curvePoint, drawCurve, texturePlace, type Curve, type EdgeEnd, type Rect } from "./canvas";
import { cameraView, CanvasGlide, onPixels, viewBetween, type GlideEdge, type View } from "./canvas-glide";
import type { CanvasFloats } from "./canvas-floats";
import { stillness } from "./motion";

const planeOf = (frame: RefObject<HTMLElement | null>) => frame.current?.querySelector<HTMLElement>(":scope > .canvas-camera > .canvas-plane") ?? null;

/** The drawn cards and lines of a plane by their id, so that a drag on a large board does not look through all of them for each picture. */
class Drawn {
  private plane: HTMLElement | null = null;
  private cards = new Map<string, HTMLElement>();
  private lines = new Map<string, SVGElement>();

  card(plane: HTMLElement, id: string) {
    const known = this.cards.get(id);
    if (known?.parentNode === plane && known.dataset.id === id) return known;
    this.look(plane);
    return this.cards.get(id);
  }
  line(plane: HTMLElement, id: string) {
    const known = this.lines.get(id);
    if (known?.isConnected && this.plane === plane && known.dataset.glide === id) return known;
    this.look(plane);
    return this.lines.get(id);
  }
  private look(plane: HTMLElement) {
    this.plane = plane;
    this.cards.clear();
    this.lines.clear();
    for (const part of Array.from(plane.children)) {
      if (part instanceof HTMLElement) { if (part.dataset.id) this.cards.set(part.dataset.id, part); }
      else for (const item of Array.from(part.children) as SVGElement[]) if (item.dataset.glide) this.lines.set(item.dataset.glide, item);
    }
  }
}

/** Keeps the drawn cards and edges in `frame` gliding to where the last render put them. Only what moves is touched. `floats` follow their cards; `order` is how these are drawn. */
export function useCanvasGlide(frame: RefObject<HTMLElement | null>, cards: Iterable<[string, Rect]>, edges: GlideEdge[], floats: CanvasFloats | null, order: { id: string; group: boolean }[]) {
  const glide = useRef<CanvasGlide>(null);
  glide.current ??= new CanvasGlide();
  const run = useRef(0);
  const drawn = useRef<Drawn>(null);
  drawn.current ??= new Drawn();
  const paint = () => {
    const [state, plane] = [glide.current!, planeOf(frame)];
    if (!plane) return;
    const changed = state.changed();
    if (!changed.nodes.size && !changed.edges.size) return;
    for (const id of changed.nodes) {
      const box = state.box(id);
      const card = box && drawn.current!.card(plane, id);
      if (card) Object.assign(card.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    }
    for (const id of changed.edges) {
      const curve = state.curve(id);
      const line = curve && drawn.current!.line(plane, id);
      if (line) paintEdge(curve, line);
    }
    // The grips of the few chosen lines come and go.
    if (changed.edges.size) for (const grip of Array.from(plane.getElementsByClassName("canvas-grip")) as SVGElement[]) {
      const curve = changed.edges.has(grip.dataset.glideGrip!) ? state.curve(grip.dataset.glideGrip!) : undefined;
      if (!curve) continue;
      const { x, y } = curvePoint(curve, grip.dataset.end as EdgeEnd, Number(grip.dataset.out));
      grip.setAttribute("transform", `translate(${x} ${y})`);
    }
  };
  const float = () => {
    const plane = floats && planeOf(frame);
    if (plane) floats.update({ order, box: (id) => glide.current!.box(id), element: (id) => drawn.current!.card(plane, id) });
  };
  const floatRef = useRef(float);
  floatRef.current = float;
  // After every render: React has just drawn the targets, and nobody has seen them yet.
  useLayoutEffect(() => {
    const state = glide.current!;
    state.aim(cards, edges);
    if (stillness()) state.step(Infinity);
    paint();
    float();
    if (!state.behind) { cancelAnimationFrame(run.current); run.current = 0; return; }
    if (run.current) return;
    let last = performance.now();
    const next = (now: number) => {
      const moving = state.step(Math.min(64, Math.max(1, now - last)));
      last = now;
      paint();
      floatRef.current();
      run.current = moving ? requestAnimationFrame(next) : 0;
    };
    run.current = requestAnimationFrame(next);
  });
  useEffect(() => () => { cancelAnimationFrame(run.current); run.current = 0; }, []);
}

function paintEdge(curve: Curve, item: SVGElement) {
  const { path, middle } = drawCurve(curve);
  for (const line of Array.from(item.querySelectorAll("path"))) {
    const { arrows } = line.dataset;
    line.setAttribute("d", arrows === undefined ? path : arrowPath(curve, { from: arrows.includes("from"), to: arrows.includes("to") }));
  }
  const label = item.querySelector("text");
  label?.setAttribute("x", `${middle.x}`);
  label?.setAttribute("y", `${middle.y}`);
  for (const line of Array.from(label?.children ?? [])) line.setAttribute("x", `${middle.x}`);
}

/** How long after its last move was shown the view is at rest. */
const REST = 120;
/**
 * In a lasting layer another zoom is painted anew at rest, and nothing moves
 * meanwhile: 40 ms and more on a fast graphics card, several frames on a
 * laptop. Between two notches of a wheel that was felt as a stutter with each
 * of them, so it waits until the zooming is over.
 */
const REST_ZOOMED = 450;
/** A glide has done 95% of its way in the time it was given. */
const PULL = 3;
/** Below this zoom a card's words are under 3 points high: nobody reads them, and they are not drawn. */
const FAR = 0.2;
/**
 * WebKit (the Linux app) takes longer to make a layer of the board than to show
 * a hundred frames of it, so there the board stays one, also at rest. Such a
 * layer is painted at 100% and enlarged, which is not sharp. So the layer is
 * the camera around the plane, and the plane in it stands at the zoom of the
 * last rest: at rest the camera enlarges nothing, and only a new zoom is painted.
 */
export const LASTING_LAYER = typeof navigator !== "undefined" && /^Apple/.test(navigator.vendor ?? "");
/** What on the plane keeps its size on the screen, and so has to know the zoom, next to the card under the pointer. The rest is not touched by a zoom at all. */
const FIXED_SIZE = ["group", "selected", "link-target", "editing", "canvas-grip"];
/**
 * Another size of one outline has Chromium paint the whole board again. So on
 * the way the size follows roughly, a quarter off at most, and at rest it is right.
 */
const ROUGH = 1.25;
function sizePart(part: HTMLElement | SVGElement, inv: number, moving = false) {
  const now = Number(part.style.getPropertyValue("--inv"));
  if (now === inv || (moving && now > 0 && now < inv * ROUGH && inv < now * ROUGH)) return;
  part.style.setProperty("--inv", `${inv}`);
}

/** Tells what keeps its size on the screen how large the board is drawn. */
function sizeFixed(plane: HTMLElement, scale: number, reached: Iterable<HTMLElement>, moving = false) {
  const inv = 1 / scale;
  // Lists the browser keeps itself: this runs with every step of a drag, on a board of a thousand cards too.
  for (const name of FIXED_SIZE) {
    for (const part of Array.from(plane.getElementsByClassName(name)) as (HTMLElement | SVGElement)[]) {
      if (part.parentNode === plane || name === "canvas-grip") sizePart(part, inv, moving);
    }
  }
  for (const card of reached) sizePart(card, inv, moving);
}

/**
 * How wide around the lines the pointer finds them, at rest. All of them are
 * drawn again for it, so it changes only when the zoom halved or doubled.
 */
function sizeLines(plane: HTMLElement, scale: number) {
  const inv = `${2 ** Math.round(Math.log2(1 / scale))}`;
  const lines = plane.querySelector<SVGElement>(":scope > .canvas-edges");
  if (lines && lines.style.getPropertyValue("--inv") !== inv) lines.style.setProperty("--inv", inv);
}

export type BoardView = ReturnType<typeof useBoardView>;

/**
 * The view of a board. While it moves only the plane that holds the cards is
 * moved, as one picture, and nothing is drawn again; at rest the plane stands
 * on whole pixels, everything on it is drawn sharp, and `view` says where it
 * is. `shown` is where it is at any moment.
 *
 * Two ways to change it: `jump` follows the hand at once and ends any glide;
 * `glide` goes there over a moment. A glide starts from the view the last one
 * was going to, so quick clicks on Zoom in all count.
 */
export function useBoardView(frame: RefObject<HTMLElement | null>, floats: CanvasFloats | null) {
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const shown = useRef(view);
  /** What stands beside the plane and follows it. */
  const followers = useRef(new Set<(view: View) => void>());
  const run = useRef(0);
  const goal = useRef<View | null>(null);
  const rest = useRef({ frame: 0, timer: 0 });
  /** The cards the pointer or the keys came to. */
  const near = useRef(new Set<HTMLElement>());
  /** The plane that was drawn, and with which size of controls. */
  const drawn = useRef<{ plane: HTMLElement | null; scale: number }>({ plane: null, scale: 0 });

  /** Where the plane in a lasting layer was painted. */
  const painted = useRef<View | null>(null);
  /** It was painted at rest, on whole pixels. */
  const whole = useRef(false);

  const draw = useCallback(() => {
    const [board, plane, { x, y, scale }] = [frame.current, planeOf(frame), shown.current];
    if (!board || !plane) return;
    /** What is on the plane may change now: it is painted anew with this picture, or costs little. */
    let anew = !LASTING_LAYER;
    if (LASTING_LAYER) {
      const camera = plane.parentElement!;
      // Painted on the way only when far too large, so that the picture of the whole board does not fill the memory. Each time costs many frames.
      const zoomed = painted.current ? scale / painted.current.scale : 0;
      const resting = !board.hasAttribute("data-moving");
      if (camera.style.transform === "" || zoomed < 0.15 || (resting && (zoomed !== 1 || !whole.current))) {
        painted.current = shown.current;
        anew = true;
        // Painted on the way it stands between two pixels, which is not sharp either.
        whole.current = resting;
        plane.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      }
      const at = cameraView(shown.current, painted.current!);
      camera.style.transform = `translate(${at.x}px, ${at.y}px) scale(${at.scale})`;
      floats?.draw(at, painted.current!);
    } else plane.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    // In a lasting layer it would have the whole board painted in the middle of a move.
    if (!anew && board.hasAttribute("data-moving")) { /* At rest. */ }
    // The words go at once, and come back when the board is at rest: drawing those of every card takes longer than a frame.
    else if (scale < FAR) { if (!board.hasAttribute("data-far")) board.setAttribute("data-far", ""); }
    else if (!board.hasAttribute("data-moving")) board.removeAttribute("data-far");
    const texture = board.querySelector<HTMLElement>(":scope > .canvas-texture");
    if (texture) {
      const dots = texturePlace(shown.current);
      texture.style.transform = `translate(${dots.x}px, ${dots.y}px) scale(${dots.scale})`;
      texture.style.setProperty("--dot", `${1 / dots.scale}px`);
      texture.style.width = texture.style.height = `${dots.room * 100}%`;
    }
    for (const follow of followers.current) follow(shown.current);
  }, [frame, floats]);

  const restless = useCallback(() => { cancelAnimationFrame(rest.current.frame); window.clearTimeout(rest.current.timer); }, []);
  /** Everything as it is at rest. */
  const settle = useCallback(() => {
    restless();
    const [board, plane] = [frame.current, planeOf(frame)];
    if (!board || !plane) return;
    const at = board.getBoundingClientRect();
    const now = onPixels(shown.current, { x: at.left + board.clientLeft, y: at.top + board.clientTop }, window.devicePixelRatio || 1);
    if (now.x !== shown.current.x || now.y !== shown.current.y) shown.current = now;
    board.removeAttribute("data-moving");
    sizeFixed(plane, now.scale, near.current);
    if (drawn.current.plane !== plane || drawn.current.scale !== now.scale) {
      board.toggleAttribute("data-layer", LASTING_LAYER);
      sizeLines(plane, now.scale);
      drawn.current = { plane, scale: now.scale };
    }
    draw();
    setView((before) => (before.x === now.x && before.y === now.y && before.scale === now.scale ? before : now));
  }, [frame, draw, restless]);

  const move = useCallback((next: View) => {
    const [board, plane] = [frame.current, planeOf(frame)];
    shown.current = next;
    if (board && plane) {
      board.toggleAttribute("data-moving", true);
      // What keeps its size on the screen is a matter of every card on the board; while it zooms, only of what shows it.
      sizeFixed(plane, next.scale, near.current, true);
      draw();
    }
    restless();
    // Counted from the next frame: on a slow machine one takes longer than the
    // rest, and the board would be painted anew between two steps of the hand,
    // which makes the next frame later still.
    rest.current.frame = requestAnimationFrame(() => { rest.current.timer = window.setTimeout(settle, LASTING_LAYER && painted.current && painted.current.scale !== next.scale ? REST_ZOOMED : REST); });
  }, [frame, draw, settle, restless]);

  const stop = useCallback(() => { cancelAnimationFrame(run.current); run.current = 0; goal.current = null; }, []);
  useEffect(() => () => { stop(); restless(); }, [stop, restless]);
  const jump = useCallback((next: View | ((from: View) => View)) => {
    stop();
    move(typeof next === "function" ? next(shown.current) : next);
  }, [move, stop]);
  const glide = useCallback((next: (from: View) => View, ms = 220) => {
    const to = next(goal.current ?? shown.current);
    stop();
    if (stillness()) { move(to); return; }
    const from = shown.current;
    goal.current = to;
    const start = performance.now();
    // Fast at first, then ever slower: another notch of the wheel meets a view that still moves, and adds to it.
    const step = (now: number) => {
      const left = Math.exp(-Math.max(0, now - start) * PULL / ms);
      move(left < 0.003 ? to : viewBetween(from, to, 1 - left));
      if (left < 0.003) stop();
      else run.current = requestAnimationFrame(step);
    };
    run.current = requestAnimationFrame(step);
  }, [move, stop]);
  const follow = useCallback((follower: (view: View) => void) => {
    followers.current.add(follower);
    return () => { followers.current.delete(follower); };
  }, []);
  // A plane drawn for the first time, or again after the file could not be read, has no place yet.
  useLayoutEffect(() => {
    const plane = planeOf(frame);
    if (plane !== drawn.current.plane) settle();
    // What was just selected or added keeps its size from now on.
    else if (plane) sizeFixed(plane, shown.current.scale, near.current, frame.current!.hasAttribute("data-moving"));
  });
  /** The pointer or the keys came to something on the board: a card then shows its dots or its focus. */
  const reached = useCallback((target: EventTarget) => {
    const card = (target as Element).closest?.<HTMLElement>(".canvas-plane > .canvas-node");
    floats?.hover(card?.dataset.id ?? null);
    if (!card || near.current.has(card)) return;
    for (const other of near.current) if (!other.isConnected || !other.matches(":hover, :focus-within")) near.current.delete(other);
    near.current.add(card);
    sizePart(card, 1 / shown.current.scale);
  }, [floats]);
  return useMemo(() => ({ view, shown, jump, glide, settle, follow, reached }), [view, jump, glide, settle, follow, reached]);
}
