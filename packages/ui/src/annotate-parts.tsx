import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import "./annotate.css";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";

// What the picture and the PDF editor share: a window over the whole app, its
// bars, zoom with the wheel and two fingers, and strokes of a mouse, a pen or a
// finger. Only the editors load this file, when one is opened.

/**
 * Draws an editor in a root of its own, over the app: the note under it may be
 * drawn again while it is open (its own save does that) without taking it away.
 */
export function openOver(draw: (close: () => void) => ReactNode): void {
  const opener = document.activeElement as HTMLElement | null;
  const place = document.createElement("div");
  document.body.append(place);
  const root = createRoot(place);
  root.render(draw(() => {
    root.unmount();
    place.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }));
}

export type Tool<T extends string> = { id: T; label: string; icon: IconName };
/** Something to say above the picture, with what can be done about it. */
export type Notice = { text: string; alert?: boolean; actions?: { label: string; run: () => void }[] };

export function AnnotateFrame<T extends string>(props: {
  title: string;
  /** There are marks no file has yet. */
  dirty: boolean;
  /** Save has something to do. */
  savable?: boolean;
  busy: boolean;
  history: { undo: (() => void) | null; redo: (() => void) | null };
  zoom: { value: number; step: (by: 1 | -1) => void } | null;
  onSave: () => void;
  onClose: () => void;
  tools: Tool<T>[];
  tool: T;
  onTool: (tool: T) => void;
  /** Colours, widths and whatever else the tool in hand takes. */
  choices: ReactNode;
  notices: Notice[];
  /** Beside the title: a page number. */
  detail?: ReactNode;
  children: ReactNode;
}) {
  const { title, dirty, savable = dirty, busy, history, zoom, onSave, onClose, tools, tool, onTool, choices, notices, detail, children } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [asking, setAsking] = useState(false);
  const leaving = useRef(false);
  useEffect(() => {
    const surface = dialog.current;
    if (surface && !surface.open) surface.showModal();
    return () => { leaving.current = true; if (surface?.open) surface.close(); };
  }, []);
  // Marks made while a tab closes would be gone without a word.
  useEffect(() => {
    if (!dirty) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [dirty]);
  const leave = () => {
    if (busy) return;
    if (dirty) setAsking(true); else onClose();
  };
  function onKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "target" | "preventDefault" | "stopPropagation">) {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); if (asking) setAsking(false); else leave(); return; }
    if ((event.target as Element).closest("textarea, input")) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (command && key === "z") (event.shiftKey ? history.redo : history.undo)?.();
    else if (command && key === "y") history.redo?.();
    else if (command && key === "s") { if (savable && !busy) onSave(); }
    else if (!command && zoom && (key === "+" || key === "=")) zoom.step(1);
    else if (!command && zoom && key === "-") zoom.step(-1);
    else return;
    event.preventDefault();
  }
  // A button that goes dark under the pointer (the last Undo) lets the focus fall out of the window; its keys still count here.
  const keys = useRef(onKey);
  keys.current = onKey;
  useEffect(() => {
    const lost = (event: globalThis.KeyboardEvent) => {
      if (event.target === document.body || event.target === document.documentElement) keys.current(event as unknown as KeyboardEvent);
    };
    window.addEventListener("keydown", lost, true);
    return () => window.removeEventListener("keydown", lost, true);
  }, []);
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  const button = (label: string, icon: IconName, run: (() => void) | null, id?: string) =>
    <button type="button" className="annotate-button" aria-label={label} title={label} disabled={!run || busy} data-annotate={id} onClick={run ?? undefined}><Icon name={icon} /></button>;
  return <dialog ref={dialog} className="annotate" aria-label={title} onKeyDown={onKey} onClick={stop} onPointerDown={stop} onContextMenu={stop}
    onCancel={(event) => { event.preventDefault(); if (asking) setAsking(false); else leave(); }}
    // A browser may close a dialog in spite of that (a second Back or Escape); the marks must not go with it.
    onClose={() => { if (!leaving.current) { dialog.current?.showModal(); leave(); } }}>
    <header>
      {button(t("common.close", "Close"), "x", leave, "close")}
      <b title={title}>{title}</b>
      {detail}
      {zoom && <span className="annotate-zoom">
        {button(t("viewer.smaller", "Zoom out"), "minus", () => zoom.step(-1))}
        <output>{Math.round(zoom.value * 100)} %</output>
        {button(t("viewer.larger", "Zoom in"), "plus", () => zoom.step(1))}
      </span>}
      {button(t("annotate.undo", "Undo"), "undo", history.undo, "undo")}
      {button(t("annotate.redo", "Redo"), "redo", history.redo, "redo")}
      <button type="button" className="primary annotate-save" disabled={!savable || busy} data-annotate="save" onClick={onSave}>
        {busy ? t("annotate.saving", "Saving…") : t("common.save", "Save")}</button>
    </header>
    <div className="annotate-body">
      <div className="annotate-notices">
        {notices.map(({ text, alert, actions }) => <p key={text} role={alert ? "alert" : "status"} data-alert={alert ? "" : undefined}>
          <span>{text}</span>
          {actions?.map(({ label, run }) => <button key={label} type="button" className="secondary" disabled={busy} onClick={run}>{label}</button>)}
        </p>)}
      </div>
      <div className="annotate-room">{children}</div>
    </div>
    {asking ? <div className="annotate-ask" role="alertdialog" aria-label={t("annotate.unsaved", "The marks are not saved.")}>
      <span>{t("annotate.unsaved", "The marks are not saved.")}</span>
      <button type="button" className="ghost" data-annotate="discard" onClick={onClose}>{t("annotate.discard", "Discard them")}</button>
      <button type="button" className="secondary" autoFocus onClick={() => setAsking(false)}>{t("annotate.keep", "Keep editing")}</button>
      <button type="button" className="primary" onClick={() => { setAsking(false); onSave(); }}>{t("common.save", "Save")}</button>
    </div> : <footer>
      <div className="annotate-choices" data-empty={choices ? undefined : ""}>{choices}</div>
      <div className="annotate-tools" role="toolbar" aria-label={t("annotate.tools", "Tools")}>
        {tools.map(({ id, label, icon }) => <button key={id} type="button" className="annotate-tool" aria-pressed={id === tool} data-tool={id}
          onClick={() => onTool(id)}><Icon name={icon} /><span>{label}</span></button>)}
      </div>
    </footer>}
  </dialog>;
}

export type Colour = { name: string; value: string };

export function Colours({ colours, value, onChange }: { colours: Colour[]; value: string; onChange: (value: string) => void }) {
  return <div className="annotate-row" role="group" aria-label={t("annotate.colour", "Colour")}>
    {colours.map(({ name, value: colour }) => <button key={colour} type="button" className="annotate-swatch" aria-label={name} title={name}
      aria-pressed={colour === value} style={{ "--swatch": colour } as React.CSSProperties} onClick={() => onChange(colour)} />)}
  </div>;
}

export function Widths({ value, letters = false, onChange }: { value: number; letters?: boolean; onChange: (value: number) => void }) {
  const names = [t("annotate.thin", "Thin"), t("annotate.medium", "Medium"), t("annotate.thick", "Thick")];
  const sizes = [t("annotate.small", "Small"), t("annotate.medium", "Medium"), t("annotate.large", "Large")];
  return <div className="annotate-row" role="group" aria-label={letters ? t("annotate.size", "Size") : t("annotate.width", "Width")}>
    {[0, 1, 2].map((index) => <button key={index} type="button" className="annotate-width" aria-pressed={index === value}
      aria-label={(letters ? sizes : names)[index]} title={(letters ? sizes : names)[index]} data-width={index} onClick={() => onChange(index)}>
      {letters ? <b style={{ fontSize: `${0.75 + index * 0.3}rem` }}>A</b> : <i style={{ height: 2 + index * 3 }} />}</button>)}
  </div>;
}

const STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

/**
 * Zoom of `content` in `scroller`, by a factor written to `--zoom` on it. What
 * is under the fingers or the pointer stays there. `settled` hears of a zoom
 * once it rests, for what is drawn anew at the new size.
 */
export function useZoom({ scroller, content, ready, onPinch, settled }: {
  scroller: RefObject<HTMLElement | null>; content: RefObject<HTMLElement | null>; ready: boolean;
  /** Two fingers are down: a stroke of the first one is not meant. */
  onPinch: () => void;
  settled?: (zoom: number) => void;
}) {
  const [value, setValue] = useState(1);
  const now = useRef(1);
  const timer = useRef(0);
  const told = useRef({ onPinch, settled });
  told.current = { onPinch, settled };
  const set = useCallback((next: number, at?: { x: number; y: number }) => {
    const box = scroller.current;
    const inner = content.current;
    if (!box || !inner) return;
    const zoom = Math.max(STEPS[0], Math.min(STEPS[STEPS.length - 1], next));
    const room = box.getBoundingClientRect();
    const focus = at ?? { x: room.left + room.width / 2, y: room.top + room.height / 2 };
    const before = inner.getBoundingClientRect();
    const across = (focus.x - before.left) / before.width;
    const down = (focus.y - before.top) / before.height;
    inner.style.setProperty("--zoom", String(zoom));
    const after = inner.getBoundingClientRect();
    box.scrollLeft += after.left + across * after.width - focus.x;
    box.scrollTop += after.top + down * after.height - focus.y;
    now.current = zoom;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setValue(zoom); told.current.settled?.(zoom); }, 120);
  }, [scroller, content]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const box = scroller.current;
    if (!box || !ready) return;
    let pinch: { distance: number; zoom: number; x: number; y: number } | null = null;
    const pair = (touches: TouchList) => {
      const [a, b] = [touches[0], touches[1]];
      return { distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 2) { pinch = null; return; }
      told.current.onPinch();
      pinch = { ...pair(event.touches), zoom: now.current };
      if (event.cancelable) event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const next = pair(event.touches);
      box.scrollLeft -= next.x - pinch.x;
      box.scrollTop -= next.y - pinch.y;
      Object.assign(pinch, { x: next.x, y: next.y });
      set(pinch.zoom * next.distance / pinch.distance, next);
    };
    const end = (event: TouchEvent) => { if (event.touches.length < 2) pinch = null; };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      set(now.current * Math.exp(-Math.max(-50, Math.min(50, event.deltaY)) / 200), { x: event.clientX, y: event.clientY });
    };
    box.addEventListener("touchstart", start, { passive: false });
    box.addEventListener("touchmove", move, { passive: false });
    box.addEventListener("touchend", end);
    box.addEventListener("touchcancel", end);
    box.addEventListener("wheel", wheel, { passive: false });
    return () => {
      box.removeEventListener("touchstart", start);
      box.removeEventListener("touchmove", move);
      box.removeEventListener("touchend", end);
      box.removeEventListener("touchcancel", end);
      box.removeEventListener("wheel", wheel);
    };
  }, [scroller, ready, set]);
  const step = useCallback((by: 1 | -1) => set(by > 0 ? STEPS.find((one) => one > now.current * 1.01) ?? now.current
    : [...STEPS].reverse().find((one) => one < now.current / 1.01) ?? now.current), [set]);
  return { value, now, set, step };
}

export type Stroke = {
  /** Every place the pointer passed since the last call, the ones between two frames too. */
  move: (events: PointerEvent[]) => void;
  end: () => void;
  cancel: () => void;
};

/**
 * One stroke at a time on `surface`, from a mouse, a pen or a finger. A second
 * finger takes the stroke back. Once a pen was used, fingers only move the
 * page, so a resting hand draws nothing.
 */
export function useStrokes(surface: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>, ready: boolean,
  start: (event: PointerEvent) => Stroke | null) {
  const begin = useRef(start);
  begin.current = start;
  const cancel = useRef(() => {});
  useEffect(() => {
    const target = surface.current;
    if (!target || !ready) return;
    let pen = false;
    let current: { id: number; stroke: Stroke } | null = null;
    const fingers = new Set<number>();
    const stop = () => { const held = current; current = null; held?.stroke.cancel(); };
    cancel.current = stop;
    const pan = (event: PointerEvent): Stroke => {
      let last = { x: event.clientX, y: event.clientY };
      return {
        move(events) {
          const { clientX: x, clientY: y } = events[events.length - 1];
          scroller.current?.scrollBy(last.x - x, last.y - y);
          last = { x, y };
        },
        end() {}, cancel() {},
      };
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType === "pen") pen = true;
      if (event.pointerType === "touch") {
        fingers.add(event.pointerId);
        if (fingers.size > 1) { if (current && fingers.has(current.id)) stop(); return; }
      }
      if (current || event.button !== 0) return;
      const stroke = event.pointerType === "touch" && pen ? pan(event) : begin.current(event);
      if (!stroke) return;
      event.preventDefault();
      current = { id: event.pointerId, stroke };
      try { target.setPointerCapture(event.pointerId); } catch { /* The pointer is gone already. */ }
    };
    const move = (event: PointerEvent) => {
      if (current?.id !== event.pointerId) return;
      const between = event.getCoalescedEvents?.() ?? [];
      current.stroke.move(between.length ? between : [event]);
    };
    const up = (event: PointerEvent) => {
      fingers.delete(event.pointerId);
      if (current?.id !== event.pointerId) return;
      const { stroke } = current;
      current = null;
      if (event.type === "pointerup") stroke.end(); else stroke.cancel();
    };
    target.addEventListener("pointerdown", down);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
    return () => {
      stop();
      target.removeEventListener("pointerdown", down);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
  }, [surface, scroller, ready]);
  return useCallback(() => cancel.current(), []);
}
