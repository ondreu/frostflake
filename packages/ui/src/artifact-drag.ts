// Dragging inside a page, with a mouse, a pen or a finger. The page marks what
// can be dragged with draggable="true" and listens for "drop", as in any
// document; here the pointer is followed for it, so that it works for a finger
// and for shapes of a drawing too. Only the user's own pointer drags.

export type DragStep = { type: "dragstart" | "dragenter" | "dragover" | "dragleave" | "drop" | "dragend"; targetId: string; x: number; y: number };

/** Movement in pixels before a press is a drag. */
const SLOP = 6;
/** A finger rests this long on an element of a page before it drags it; before that it scrolls. */
const HOLD_MS = 220;
/** "dragover" is told at most this often. */
const OVER_MS = 80;
/** How far beside a target a finger, or the mouse, may let go. */
const NEAR = 18, NEAR_MOUSE = 10;
/** Near the edge what scrolls goes on scrolling. */
const EDGE = 44;

const idOf = (element: Element | null) => element?.closest("[data-node]")?.getAttribute("data-node") ?? null;

/** What is under the pointer that takes a drop, and the innermost element there. */
function under(box: HTMLElement, source: Element, x: number, y: number, touch: boolean): { target: Element; taker: Element | null } | null {
  const anywhere = box.hasAttribute("data-drops");
  const near = touch ? NEAR : NEAR_MOUSE;
  const points = [[0, 0], [near, 0], [-near, 0], [0, near], [0, -near]];
  for (const [dx, dy] of points) {
    const here = document.elementsFromPoint(x + dx!, y + dy!).filter((element) => element !== box && box.contains(element) && !source.contains(element));
    for (const element of here) {
      const taker = element.closest("[data-drops]");
      if (taker && taker !== box && box.contains(taker)) return { target: element, taker };
    }
    if (anywhere && here[0]) return { target: here[0], taker: null };
  }
  return null;
}

/** A picture of the element that follows the pointer. */
function ghostOf(source: HTMLElement | SVGElement): HTMLElement {
  const place = source.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = "artifact-runner artifact-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.cssText = `left:${place.left}px;top:${place.top}px;width:${place.width}px;height:${place.height}px`;
  const copy = source.cloneNode(true) as HTMLElement | SVGElement;
  if (source instanceof SVGGraphicsElement && !(source instanceof SVGSVGElement)) {
    const drawn = source.getBBox(), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `${drawn.x} ${drawn.y} ${drawn.width || 1} ${drawn.height || 1}`);
    svg.style.cssText = "width:100%;height:100%;overflow:visible";
    const look = getComputedStyle(source);
    Object.assign(svg.style, { fill: look.fill, stroke: look.stroke, color: look.color });
    copy.removeAttribute("transform");
    copy.style.transform = "none";
    svg.append(copy);
    ghost.append(svg);
  } else {
    Object.assign(copy.style, { position: "static", margin: "0", width: "100%", height: "100%", transform: "none" });
    ghost.append(copy);
  }
  return ghost;
}

function scroller(from: Element): Element | null {
  for (let node: Element | null = from; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement;
}

/** Follows drags in `box` and tells each step. `busy` says whether one is under way. */
export function followDrags(box: HTMLElement, tell: (step: DragStep) => void): { busy(): boolean; stop(): void } {
  type Drag = { source: HTMLElement | SVGElement; id: string; pointer: number; touch: boolean; startX: number; startY: number; x: number; y: number; moving: boolean;
    hold?: ReturnType<typeof setTimeout>; ghost?: HTMLElement; over: ReturnType<typeof under>; told: number; frame: number };
  let drag: Drag | null = null;
  const step = (type: DragStep["type"], targetId: string | null) => {
    if (!drag || targetId === null) return;
    const edge = box.getBoundingClientRect();
    tell({ type, targetId, x: Math.round(drag.x - edge.left + box.scrollLeft), y: Math.round(drag.y - edge.top + box.scrollTop) });
  };
  const mark = (over: ReturnType<typeof under>) => {
    if (!drag) return;
    drag.over?.taker?.classList.remove("artifact-over");
    over?.taker?.classList.add("artifact-over");
    drag.over = over;
  };
  const place = () => {
    if (!drag?.moving) return;
    drag.ghost!.style.transform = `translate(${drag.x - drag.startX}px, ${drag.y - drag.startY}px)`;
    const before = idOf(drag.over?.target ?? null), over = under(box, drag.source, drag.x, drag.y, drag.touch), now = idOf(over?.target ?? null);
    if (before !== now) {
      step("dragleave", before);
      mark(over);
      step("dragenter", now);
      step("dragover", now);
      drag.told = performance.now();
    } else {
      mark(over);
      if (now !== null && performance.now() - drag.told > OVER_MS) { drag.told = performance.now(); step("dragover", now); }
    }
  };
  const scroll = () => {
    if (!drag?.moving) return;
    const room = scroller(box), edge = room?.getBoundingClientRect();
    if (room && edge) {
      // What is seen of it: the phone's dock is below, not over it.
      const top = Math.max(0, edge.top), bottom = Math.min(window.innerHeight, edge.bottom);
      const by = drag.y < top + EDGE ? -8 : drag.y > bottom - EDGE ? 8 : 0;
      if (by) { room.scrollBy(0, by); place(); }
    }
    drag.frame = requestAnimationFrame(scroll);
  };
  const begin = () => {
    if (!drag || drag.moving) return;
    clearTimeout(drag.hold);
    drag.moving = true;
    drag.ghost = ghostOf(drag.source);
    document.body.append(drag.ghost);
    drag.source.classList.add("artifact-dragged");
    getSelection()?.removeAllRanges();
    step("dragstart", drag.id);
    drag.frame = requestAnimationFrame(scroll);
    place();
  };
  const end = (dropped: boolean) => {
    const was = drag;
    if (!was) return;
    clearTimeout(was.hold);
    if (was.moving) {
      place();
      cancelAnimationFrame(was.frame);
      const target = idOf(was.over?.target ?? null);
      mark(null);
      was.ghost?.remove();
      was.source.classList.remove("artifact-dragged");
      if (dropped) step("drop", target); else step("dragleave", target);
      step("dragend", was.id);
      // The press that dragged is no click.
      const swallow = (event: Event) => { event.stopPropagation(); event.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    }
    drag = null;
    for (const [type, run] of outside) window.removeEventListener(type, run as EventListener, true);
  };
  const down = (event: PointerEvent) => {
    if (!event.isTrusted || drag || event.button !== 0 || !event.isPrimary) return;
    const at = event.target as Element;
    const source = at.closest<HTMLElement | SVGElement>("[data-drags]"), id = idOf(source);
    if (!source || !box.contains(source) || id === null || at.closest("input, select, textarea")) return;
    // What holds the page has drags and swipes of its own.
    event.stopPropagation();
    const touch = event.pointerType !== "mouse";
    drag = { source, id, pointer: event.pointerId, touch, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moving: false, over: null, told: 0, frame: 0 };
    if (touch && getComputedStyle(source).touchAction !== "none") drag.hold = setTimeout(begin, HOLD_MS);
    for (const [type, run] of outside) window.addEventListener(type, run as EventListener, true);
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moving) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < SLOP) return;
      // Moved before it was held: a finger that scrolls.
      if (drag.hold !== undefined) { end(false); return; }
      begin();
    }
    place();
  };
  const up = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    end(event.isTrusted);
  };
  const cancel = (event: PointerEvent) => { if (event.pointerId === drag?.pointer) end(false); };
  const key = (event: KeyboardEvent) => { if (event.key === "Escape" && drag?.moving) { event.stopPropagation(); end(false); } };
  const outside: [string, (event: never) => void][] = [["pointermove", move], ["pointerup", up], ["pointercancel", cancel], ["keydown", key]];
  const still = (event: Event) => { if (drag?.moving && event.cancelable) event.preventDefault(); };
  const quiet = (event: Event) => { if (drag && (drag.touch || drag.moving)) event.preventDefault(); };
  const touched = (event: Event) => { if ((event.target as Element).closest("[data-drags]")) event.stopPropagation(); };
  box.addEventListener("pointerdown", down);
  box.addEventListener("touchstart", touched, { passive: true });
  box.addEventListener("touchmove", still, { passive: false });
  box.addEventListener("contextmenu", quiet);
  return {
    busy: () => Boolean(drag?.moving),
    stop() {
      end(false);
      box.removeEventListener("pointerdown", down);
      box.removeEventListener("touchstart", touched);
      box.removeEventListener("touchmove", still);
      box.removeEventListener("contextmenu", quiet);
    },
  };
}
