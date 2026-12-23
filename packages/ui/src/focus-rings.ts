// A focus ring is drawn just outside its control, so any scrolling or clipped
// container cuts it where the control stands at its edge. There are far too
// many such places to pad one by one, and the next panel would bring new
// ones. So the ring is measured where it is drawn: when something would cut
// it, it is drawn inside the control instead.

export type Box = { left: number; top: number; right: number; bottom: number };

/** Whether a ring that reaches `reach` px beyond its control is cut by the box around it. */
export function ringIsCut(control: Box, reach: number, around: Box): boolean {
  const slack = 0.5;
  return control.left - reach < around.left - slack || control.top - reach < around.top - slack
    || control.right + reach > around.right + slack || control.bottom + reach > around.bottom + slack;
}

/** The part of an element its content is seen through, or null when it lets everything out. */
function opening(element: Element): Box | null {
  const style = getComputedStyle(element);
  const paints = /paint|strict|content/.test(style.contain);
  const x = paints || style.overflowX !== "visible", y = paints || style.overflowY !== "visible";
  if (!x && !y) return null;
  const box = element.getBoundingClientRect();
  const left = box.left + element.clientLeft, top = box.top + element.clientTop;
  return {
    left: x ? left : -Infinity, right: x ? left + element.clientWidth : Infinity,
    top: y ? top : -Infinity, bottom: y ? top + element.clientHeight : Infinity,
  };
}

const ringOf = (element: Element): { reach: number; color: string } | null => {
  const style = getComputedStyle(element);
  const width = parseFloat(style.outlineWidth) || 0;
  return style.outlineStyle === "none" || width === 0 ? null : { reach: width + (parseFloat(style.outlineOffset) || 0), color: style.outlineColor };
};

/** The control that has the ring: the focused one, or the label or box around it that draws one for it. */
export function ringed(focused: Element): Element | null {
  let element: Element | null = focused;
  for (let up = 0; element && up < 3; up++, element = element.parentElement) if (ringOf(element)) return element;
  return null;
}

/** Whether the ring round `element` is cut by what it stands in, or by the window. */
export function cutRing(element: Element): boolean {
  const ring = ringOf(element);
  if (!ring || ring.reach <= 0) return false;
  const control = element.getBoundingClientRect();
  if (!control.width || !control.height) return false;
  if (ringIsCut(control, ring.reach, { left: 0, top: 0, right: innerWidth, bottom: innerHeight })) return true;
  let fixed = getComputedStyle(element).position === "fixed";
  for (let around = element.parentElement; around && around !== document.documentElement && !fixed; around = around.parentElement) {
    const box = opening(around);
    if (box && ringIsCut(control, ring.reach, box)) return true;
    fixed = getComputedStyle(around).position === "fixed" || around.matches("dialog:modal, [popover]");
  }
  return false;
}

export function keepRingsWhole(root: Document = document): () => void {
  let marked: Element | null = null;
  let frame = 0;
  const clear = () => { marked?.removeAttribute("data-ring"); marked = null; };
  const look = () => {
    clear();
    const focused = root.activeElement;
    const element = focused && focused !== root.body ? ringed(focused) : null;
    if (!element || !cutRing(element)) return;
    const plain = getComputedStyle(element);
    // On a control filled with the ring's own colour a line inside would not be seen without a gap.
    element.setAttribute("data-ring", plain.backgroundColor === plain.outlineColor || element.matches(".primary, .new-obj, .new-obj-arrow, [data-accent]") ? "inside-gap" : "inside");
    marked = element;
  };
  // At once, and again when the browser has scrolled the control into view.
  const soon = () => { look(); cancelAnimationFrame(frame); frame = requestAnimationFrame(look); };
  const key = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(look); };
  // What was used last: rings are for the keyboard. Shift or Control alone says nothing.
  const page = root.documentElement;
  // On the window: an open menu takes its keys before the document hears them.
  const view = root.defaultView!;
  const pointer = () => page.setAttribute("data-pointer", "");
  const typed = (event: KeyboardEvent) => { if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) page.removeAttribute("data-pointer"); };
  view.addEventListener("pointerdown", pointer, true);
  view.addEventListener("keydown", typed, true);
  root.addEventListener("focusin", soon);
  root.addEventListener("focusout", clear);
  root.addEventListener("keyup", key);
  return () => {
    clear();
    cancelAnimationFrame(frame);
    view.removeEventListener("pointerdown", pointer, true);
    view.removeEventListener("keydown", typed, true);
    root.removeEventListener("focusin", soon);
    root.removeEventListener("focusout", clear);
    root.removeEventListener("keyup", key);
  };
}
