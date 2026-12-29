import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { rememberFloat, type Float } from "./float-rooms.ts";

// A page in a frame and a video always have a layer of their own. On a canvas
// in WebKit such a layer has the whole board drawn at 100% and enlarged, so
// there they stand in a layer beside the board (canvas-floats.ts) and only
// their room is in the card. Everywhere else they are where they are written.

export type FloatBoard = {
  /** Shows it over its room, until the answer is called. It stays the same element, so a page in it is not loaded again. */
  add: (float: Float) => () => void;
};

/** The layer beside the board, or null where things stay in their place. */
export const FloatContext = createContext<FloatBoard | null>(null);
/** What is around it takes no input now. */
export const StillContext = createContext(false);

const TABBABLE = "a[href], button:not(:disabled), input:not(:disabled), select, textarea, iframe, video[controls], [tabindex]:not([tabindex='-1'])";

/** What Tab reaches next to `room`, had its content stood in it. */
function beside(room: HTMLElement, back: boolean): HTMLElement | null {
  const root = room.closest(".canvas-frame") ?? document;
  const all = Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter((item) => !item.closest(".canvas-floats, [inert]") && item.getClientRects().length > 0);
  const at = all.indexOf(room);
  return all[back ? at - 1 : at + 1] ?? null;
}

/**
 * Something with a layer of its own. `fill`: it is as large as its room, which
 * `className` and `style` size as they would the thing itself. Otherwise the
 * room is as high as what floats over it.
 */
export function Floating({ fill = false, className = "", style, children }: {
  fill?: boolean; className?: string; style?: CSSProperties; children: ReactNode;
}) {
  const board = useContext(FloatContext);
  return board ? <Afloat board={board} fill={fill} className={className} style={style}>{children}</Afloat> : children;
}

function Afloat({ board, fill, className, style, children }: { board: FloatBoard; fill: boolean; className: string; style?: CSSProperties; children: ReactNode }) {
  const room = useRef<HTMLSpanElement>(null);
  const still = useContext(StillContext);
  const [{ outer, inner }] = useState(() => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    inner.className = "canvas-float-in";
    outer.append(inner);
    return { outer, inner };
  });
  outer.className = `canvas-float canvas-live${fill ? " fill" : ""}`;
  useLayoutEffect(() => { outer.toggleAttribute("inert", still); }, [outer, still]);
  useLayoutEffect(() => {
    const float = { room: room.current!, outer, inner };
    rememberFloat(float);
    const remove = board.add(float);
    if (fill) return remove;
    const watch = new ResizeObserver(() => { float.room.style.height = `${inner.offsetHeight}px`; });
    watch.observe(inner);
    return () => { watch.disconnect(); remove(); };
  }, [board, outer, inner, fill]);
  // The keys go through it where its room is, not where it is drawn.
  const enter = (event: FocusEvent) => {
    if (event.target !== room.current) return;
    inner.querySelector<HTMLElement>("iframe, video, button")?.focus({ preventScroll: true });
  };
  const leave = (back: boolean) => () => beside(room.current!, back)?.focus({ preventScroll: true });
  return <>
    <span ref={room} className={`canvas-float-room ${className}`} style={style} tabIndex={still ? undefined : 0} onFocus={enter} />
    {createPortal(<>
      {!still && <span className="canvas-float-end" tabIndex={0} onFocus={leave(true)} />}
      {children}
      {!still && <span className="canvas-float-end" tabIndex={0} onFocus={leave(false)} />}
    </>, inner)}
  </>;
}
