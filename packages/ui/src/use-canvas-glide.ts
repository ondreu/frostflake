import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { curvePoint, drawCurve, type EdgeEnd, type Rect } from "./canvas";
import { CanvasGlide, viewBetween, type GlideEdge, type View } from "./canvas-glide";
import { stillness } from "./motion";

/** Keeps the drawn cards and edges in `frame` gliding to where the last render put them. */
export function useCanvasGlide(frame: RefObject<HTMLElement | null>, cards: Iterable<[string, Rect]>, edges: GlideEdge[]) {
  const glide = useRef<CanvasGlide>(null);
  glide.current ??= new CanvasGlide();
  const run = useRef(0);
  const paint = () => {
    const [state, root] = [glide.current!, frame.current];
    if (!root) return;
    for (const card of Array.from(root.querySelectorAll<HTMLElement>(".canvas-node"))) {
      const box = state.box(card.dataset.id!);
      if (box) Object.assign(card.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    }
    for (const edge of Array.from(root.querySelectorAll<SVGElement>("[data-glide]"))) {
      const curve = state.curve(edge.dataset.glide!);
      if (!curve) continue;
      const { path, middle } = drawCurve(curve);
      for (const line of edge.matches("path") ? [edge] : Array.from(edge.querySelectorAll("path"))) line.setAttribute("d", path);
      const label = edge.querySelector("text");
      label?.setAttribute("x", `${middle.x}`);
      label?.setAttribute("y", `${middle.y}`);
    }
    for (const grip of Array.from(root.querySelectorAll<SVGElement>("[data-glide-grip]"))) {
      const curve = state.curve(grip.dataset.glideGrip!);
      if (!curve) continue;
      const { x, y } = curvePoint(curve, grip.dataset.end as EdgeEnd, Number(grip.dataset.out));
      grip.setAttribute("transform", `translate(${x} ${y})`);
    }
  };
  // After every render: React has just drawn the targets, and nobody has seen them yet.
  useLayoutEffect(() => {
    const state = glide.current!;
    state.aim(cards, edges);
    if (stillness()) state.step(Infinity);
    if (!state.behind) { if (run.current) { cancelAnimationFrame(run.current); run.current = 0; paint(); } return; }
    paint();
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

/**
 * Two ways to change the view: `jump` follows the hand at once and ends any
 * glide; `glide` goes there over a moment. A glide starts from the view the
 * last one was going to, so quick clicks on Zoom in all count.
 */
export function useViewGlide(shown: RefObject<View>, setView: Dispatch<SetStateAction<View>>) {
  const run = useRef(0);
  const goal = useRef<View | null>(null);
  const stop = useCallback(() => { cancelAnimationFrame(run.current); run.current = 0; goal.current = null; }, []);
  useEffect(() => stop, [stop]);
  const jump = useCallback((next: SetStateAction<View>) => { stop(); setView(next); }, [setView, stop]);
  const glide = useCallback((next: (from: View) => View, ms = 220) => {
    const to = next(goal.current ?? shown.current);
    stop();
    if (stillness()) { setView(to); return; }
    const from = shown.current;
    goal.current = to;
    const start = performance.now();
    const move = (now: number) => {
      const part = Math.min(1, Math.max(0, now - start) / ms);
      setView(viewBetween(from, to, 1 - (1 - part) ** 3));
      if (part < 1) run.current = requestAnimationFrame(move);
      else stop();
    };
    run.current = requestAnimationFrame(move);
  }, [setView, shown, stop]);
  return { jump, glide };
}
