import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { curvePoint, drawCurve, texturePlace, type EdgeEnd, type Rect } from "./canvas";
import { CanvasGlide, onPixels, viewBetween, type GlideEdge, type View } from "./canvas-glide";
import { stillness } from "./motion";

const planeOf = (frame: RefObject<HTMLElement | null>) => frame.current?.querySelector<HTMLElement>(":scope > .canvas-plane") ?? null;

/** Keeps the drawn cards and edges in `frame` gliding to where the last render put them. Only what moves is touched. */
export function useCanvasGlide(frame: RefObject<HTMLElement | null>, cards: Iterable<[string, Rect]>, edges: GlideEdge[]) {
  const glide = useRef<CanvasGlide>(null);
  glide.current ??= new CanvasGlide();
  const run = useRef(0);
  const paint = () => {
    const [state, plane] = [glide.current!, planeOf(frame)];
    if (!plane) return;
    const changed = state.changed();
    if (!changed.nodes.size && !changed.edges.size) return;
    for (const part of Array.from(plane.children)) {
      if (part instanceof SVGElement) {
        for (const item of changed.edges.size ? Array.from(part.children) as SVGElement[] : []) paintEdge(state, item, changed.edges);
      } else if (part instanceof HTMLElement && changed.nodes.has(part.dataset.id!)) {
        const box = state.box(part.dataset.id!);
        if (box) Object.assign(part.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
      }
    }
  };
  // After every render: React has just drawn the targets, and nobody has seen them yet.
  useLayoutEffect(() => {
    const state = glide.current!;
    state.aim(cards, edges);
    if (stillness()) state.step(Infinity);
    paint();
    if (!state.behind) { cancelAnimationFrame(run.current); run.current = 0; return; }
    if (run.current) return;
    let last = performance.now();
    const next = (now: number) => {
      const moving = state.step(Math.min(64, Math.max(1, now - last)));
      last = now;
      paint();
      run.current = moving ? requestAnimationFrame(next) : 0;
    };
    run.current = requestAnimationFrame(next);
  });
  useEffect(() => () => { cancelAnimationFrame(run.current); run.current = 0; }, []);
}

function paintEdge(state: CanvasGlide, item: SVGElement, changed: Set<string>) {
  const { glide, glideGrip, end, out } = item.dataset;
  const curve = glide && changed.has(glide) ? state.curve(glide) : glideGrip && changed.has(glideGrip) ? state.curve(glideGrip) : undefined;
  if (!curve) return;
  if (glideGrip) {
    const { x, y } = curvePoint(curve, end as EdgeEnd, Number(out));
    item.setAttribute("transform", `translate(${x} ${y})`);
    return;
  }
  const { path, middle } = drawCurve(curve);
  for (const line of item.matches("path") ? [item] : Array.from(item.querySelectorAll("path"))) line.setAttribute("d", path);
  const label = item.querySelector("text");
  label?.setAttribute("x", `${middle.x}`);
  label?.setAttribute("y", `${middle.y}`);
}

/** How long after its last move the view is at rest. */
const REST = 120;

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
export function useBoardView(frame: RefObject<HTMLElement | null>) {
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const shown = useRef(view);
  /** What stands beside the plane and follows it. */
  const followers = useRef(new Set<(view: View) => void>());
  const run = useRef(0);
  const goal = useRef<View | null>(null);
  const rest = useRef(0);
  /** The plane that was drawn, and with which size of controls. */
  const drawn = useRef<{ plane: HTMLElement | null; scale: number }>({ plane: null, scale: 0 });

  const draw = useCallback(() => {
    const [board, plane, { x, y, scale }] = [frame.current, planeOf(frame), shown.current];
    if (!board || !plane) return;
    plane.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    const texture = board.querySelector<HTMLElement>(":scope > .canvas-texture");
    if (texture) {
      const dots = texturePlace(shown.current);
      texture.style.transform = `translate(${dots.x}px, ${dots.y}px) scale(${dots.scale})`;
      texture.style.setProperty("--dot", `${1 / dots.scale}px`);
      texture.style.width = texture.style.height = `${dots.room * 100}%`;
    }
    for (const follow of followers.current) follow(shown.current);
  }, [frame]);

  /** Everything as it is at rest. */
  const settle = useCallback(() => {
    window.clearTimeout(rest.current);
    const [board, plane] = [frame.current, planeOf(frame)];
    if (!board || !plane) return;
    const at = board.getBoundingClientRect();
    const now = onPixels(shown.current, { x: at.left + board.clientLeft, y: at.top + board.clientTop }, window.devicePixelRatio || 1);
    if (now.x !== shown.current.x || now.y !== shown.current.y) shown.current = now;
    board.removeAttribute("data-moving");
    if (drawn.current.plane !== plane || drawn.current.scale !== now.scale) {
      for (const part of Array.from(plane.children)) if (part instanceof HTMLElement) part.style.removeProperty("--inv");
      plane.style.setProperty("--inv", `${1 / now.scale}`);
      drawn.current = { plane, scale: now.scale };
    }
    draw();
    setView((before) => (before.x === now.x && before.y === now.y && before.scale === now.scale ? before : now));
  }, [frame, draw]);

  const move = useCallback((next: View) => {
    const [board, plane] = [frame.current, planeOf(frame)];
    shown.current = next;
    if (board && plane) {
      board.toggleAttribute("data-moving", true);
      // What keeps its size on the screen is a matter of every card on the board; while it zooms, only of what shows it.
      if (drawn.current.scale !== next.scale) {
        for (const part of Array.from(plane.querySelectorAll<HTMLElement>(":scope > :is(.group, .selected)"))) part.style.setProperty("--inv", `${1 / next.scale}`);
      }
      draw();
    }
    window.clearTimeout(rest.current);
    rest.current = window.setTimeout(settle, REST);
  }, [frame, draw, settle]);

  const stop = useCallback(() => { cancelAnimationFrame(run.current); run.current = 0; goal.current = null; }, []);
  useEffect(() => () => { stop(); window.clearTimeout(rest.current); }, [stop]);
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
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, now - start) / ms);
      move(viewBetween(from, to, 1 - (1 - part) ** 3));
      if (part < 1) run.current = requestAnimationFrame(step);
      else stop();
    };
    run.current = requestAnimationFrame(step);
  }, [move, stop]);
  const follow = useCallback((follower: (view: View) => void) => {
    followers.current.add(follower);
    return () => { followers.current.delete(follower); };
  }, []);
  // A plane drawn for the first time, or again after the file could not be read, has no place yet.
  useLayoutEffect(() => { if (planeOf(frame) !== drawn.current.plane) settle(); });
  return useMemo(() => ({ view, shown, jump, glide, settle, follow }), [view, jump, glide, settle, follow]);
}
