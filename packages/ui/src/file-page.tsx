import { InNotices } from "./notice";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import "./file-page.css";
import { isRemoteSource } from "./attachment-paths";
import type { FileTools } from "./file-opening";
import { errorMessage } from "./host";
import { Icon, type IconName } from "./icons";
import type { Anchor, OpenFile } from "./open-files";
import { usePhoneLayer } from "./phone-sheet";
import { PopMenu, type MenuPoint, type PopItem } from "./pop-menu";
import { Toast, type Said } from "./said";
import { t } from "./i18n";

// What the page of a picture and the page of a PDF share, in the middle panel:
// the bar, the tools that come with Annotate and go with Done, zoom with the
// wheel and two fingers, and strokes of a mouse, a pen or a finger. The tools
// lie as the page's own width allows, not the window's.

const FileVersions = lazy(() => import("./file-versions"));

export type FilePageProps = { file: OpenFile; canWrite: boolean; tools: FileTools };

export type Tool<T extends string> = { id: T; label: string; icon: IconName };
/** Something to say above the picture, with what can be done about it. */
export type Notice = { text: string; alert?: boolean; actions?: { label: string; run: () => void }[] };

export function FileFrame<T extends string>(props: {
  file: OpenFile;
  tools: FileTools;
  canWrite: boolean;
  title: string;
  /** Its tools are shown. */
  annotating: boolean;
  /** Shows or puts away the tools; null where the file takes no marks. */
  onAnnotate: ((on: boolean) => void) | null;
  /** Save has something to do. */
  savable: boolean;
  busy: boolean;
  history: { undo: (() => void) | null; redo: (() => void) | null };
  zoom: { value: number; step: (by: 1 | -1) => void } | null;
  onSave: () => void;
  toolList: Tool<T>[];
  tool: T;
  onTool: (tool: T) => void;
  /** Colours, widths and whatever else the tool in hand takes. */
  choices: ReactNode;
  notices: Notice[];
  /** The way through the pages or the note's pictures. */
  detail?: ReactNode;
  /** The arrow keys, while no field has them. */
  onStep?: (by: 1 | -1) => void;
  menu: PopItem[];
  children: ReactNode;
}) {
  const { title, annotating, onAnnotate, savable, busy, history, zoom, onSave, file, tools, canWrite, toolList, tool, onTool, choices, notices, detail, onStep, menu, children } = props;
  const page = useRef<HTMLDivElement>(null);
  const [menuAt, setMenuAt] = useState<MenuPoint | null>(null);
  const [versions, setVersions] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const { host } = tools;
  const items: PopItem[] = host.attachmentVersions && host.readAttachmentVersion && !isRemoteSource(file.state.path)
    ? [{ id: "versions", icon: "history", label: t("versions.open", "Version history"), run: () => setVersions(true) }, "-", ...menu] : menu;
  function onKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "target" | "preventDefault" | "stopPropagation">) {
    if (event.altKey || (event.target as Element).closest?.("textarea, input")) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === "Escape" && annotating && onAnnotate) onAnnotate(false);
    else if (command && key === "z" && annotating) (event.shiftKey ? history.redo : history.undo)?.();
    else if (command && key === "y" && annotating) history.redo?.();
    else if (command && key === "s" && savable) { if (!busy) onSave(); }
    else if (!command && zoom && (key === "+" || key === "=")) zoom.step(1);
    else if (!command && zoom && key === "-") zoom.step(-1);
    else if (!command && onStep && !annotating && (key === "arrowleft" || key === "arrowright")) onStep(key === "arrowleft" ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  // Nothing has the focus after a tab opened, or after the button that had it went dark (the last Undo): the keys are the page's then.
  const keys = useRef(onKey);
  keys.current = onKey;
  // Before the page is painted: the next key can come as soon as the next file shows.
  useLayoutEffect(() => {
    const lost = (event: globalThis.KeyboardEvent) => {
      const nobody = event.target === document.body || event.target === document.documentElement;
      if (nobody && page.current?.getClientRects().length && !document.querySelector("dialog:modal")) keys.current(event as unknown as KeyboardEvent);
    };
    window.addEventListener("keydown", lost, true);
    return () => window.removeEventListener("keydown", lost, true);
  }, []);
  // Back on a phone puts the tools away first, and asks before unsaved marks are left.
  usePhoneLayer(tools.phone && (annotating || file.state.unsaved), () => {
    if (annotating && onAnnotate) onAnnotate(false); else tools.leave(file);
    return false;
  });
  const button = (label: string, icon: IconName, run: (() => void) | null, id?: string) =>
    <button type="button" className="annotate-button" aria-label={label} title={label} disabled={!run || busy} data-annotate={id} onClick={run ?? undefined}><Icon name={icon} /></button>;
  return <div ref={page} className="file-page" role="group" aria-label={title} data-annotating={annotating ? "" : undefined} onKeyDown={onKey}>
    <header>
      <b title={title}>{title}</b>
      {detail}
      {zoom && <span className="annotate-zoom">
        {button(t("viewer.smaller", "Zoom out"), "minus", () => zoom.step(-1))}
        <output>{Math.round(zoom.value * 100)} %</output>
        {button(t("viewer.larger", "Zoom in"), "plus", () => zoom.step(1))}
      </span>}
      {annotating && <>
        {button(t("annotate.undo", "Undo"), "undo", history.undo, "undo")}
        {button(t("annotate.redo", "Redo"), "redo", history.redo, "redo")}
      </>}
      {(annotating || savable) && <button type="button" className="primary annotate-word" disabled={!savable || busy} data-annotate="save" onClick={onSave}>
        {busy ? t("annotate.saving", "Saving…") : t("common.save", "Save")}</button>}
      {onAnnotate && <button type="button" className="secondary annotate-word" data-annotate={annotating ? "done" : "start"} disabled={busy} onClick={() => onAnnotate(!annotating)}>
        {annotating ? t("common.done", "Done") : t("annotate.open", "Annotate")}</button>}
      <button type="button" className="annotate-button" data-annotate="more" aria-haspopup="menu" aria-expanded={menuAt !== null}
        aria-label={t("embed.more", "More for {name}", { name: title })} title={t("embed.moreShort", "More")}
        onClick={(event) => setMenuAt(event.currentTarget.getBoundingClientRect())}><Icon name="dots" /></button>
      {menuAt && <PopMenu at={menuAt} items={items} label={title} onClose={() => setMenuAt(null)} />}
      {versions && <Suspense><FileVersions file={file} tools={tools} canWrite={canWrite} onClose={() => setVersions(false)} onRestored={setSaid} /></Suspense>}
      {said && <InNotices><div className="said-floating"><Toast key={said.text} said={said} onClose={() => setSaid(null)} onUndone={setSaid} /></div></InNotices>}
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
    {annotating && <footer>
      <div className="annotate-choices" data-empty={choices ? undefined : ""}>{choices}</div>
      <div className="annotate-tools" role="toolbar" aria-label={t("annotate.tools", "Tools")}>
        {toolList.map(({ id, label, icon }) => <button key={id} type="button" className="annotate-tool" aria-label={label} title={label} aria-pressed={id === tool} data-tool={id}
          onClick={() => onTool(id)}><Icon name={icon} /><span>{label}</span></button>)}
      </div>
    </footer>}
  </div>;
}

/** What the three dots of every file's page offer, and what went wrong with the last of them. */
export function useFileMenu(file: OpenFile, { host }: FileTools, more?: { id: string; icon: IconName; label: string; run: () => Promise<unknown> }): { items: PopItem[]; notice: Notice | null } {
  const [notice, setNotice] = useState<Notice | null>(null);
  const { path } = file.state;
  const run = (action: () => Promise<unknown>) => () => {
    setNotice(null);
    action().then((result) => { if (result === "downloaded") setNotice({ text: t("viewer.downloaded", "Downloaded.") }); }, (error) => setNotice({ alert: true, text: errorMessage(error) }));
  };
  if (isRemoteSource(path)) return { notice, items: [{ id: "browser", icon: "external", label: t("embed.openBrowser", "Open in browser"), run: run(async () => host.openUrl(path)) }] };
  const items: PopItem[] = more ? [{ ...more, run: run(more.run) }, "-"] : [];
  items.push({ id: "external", icon: "external", label: host.openExternalLabel, run: run(() => host.openExternal(path)) });
  if (host.canOpenInTab && file.kind?.kind === "pdf") items.push({ id: "new-tab", icon: "external", label: t("viewer.newTab", "Open in a new tab"), run: run(async () => {
    const next = await host.attachmentUrl(path, "application/pdf");
    window.open(next.url, "_blank", "noopener");
    window.setTimeout(next.release, 60_000);
  }) });
  if (host.revealInFolder) items.push({ id: "reveal", icon: "folder", label: t("embed.reveal", "Show in folder"), run: run(() => host.revealInFolder!(path)) });
  return { items, notice };
}

/**
 * Keeps the place at the top of the window where it is: when the page is shown
 * again, and when the panel beside it opens or closes and everything on it
 * takes another size. `size` changes with that size.
 */
export function useAnchor(file: { anchor: Anchor | null }, scroller: RefObject<HTMLElement | null>, pages: () => ArrayLike<Element>, size: number | null) {
  const list = useRef(pages);
  list.current = pages;
  const remember = useCallback(() => {
    const box = scroller.current?.getBoundingClientRect();
    const all = list.current();
    if (!box?.height || !all.length) return;
    let low = 0;
    let high = all.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (all[middle].getBoundingClientRect().bottom <= box.top) low = middle + 1; else high = middle;
    }
    const page = all[low].getBoundingClientRect();
    if (page.height) file.anchor = { ...file.anchor, page: low, down: (box.top - page.top) / page.height, across: (box.left + box.width / 2 - page.left) / page.width };
  }, [file, scroller]);
  useLayoutEffect(() => {
    const box = scroller.current;
    const page = file.anchor && list.current()[file.anchor.page]?.getBoundingClientRect();
    if (!box || !page || !size) return;
    const room = box.getBoundingClientRect();
    const { down, across } = file.anchor!;
    box.scrollTop += page.top + down * page.height - room.top;
    box.scrollLeft += page.left + across * page.width - room.left - room.width / 2;
  }, [file, scroller, size]);
  return remember;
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
export function useZoom({ scroller, content, ready, first, onPinch, settled }: {
  scroller: RefObject<HTMLElement | null>; content: RefObject<HTMLElement | null>; ready: boolean;
  /** The zoom the page had when it was last shown. */
  first: number;
  /** Two fingers are down: a stroke of the first one is not meant. */
  onPinch: () => void;
  settled: (zoom: number) => void;
}) {
  const [value, setValue] = useState(first);
  const now = useRef(first);
  useLayoutEffect(() => { content.current?.style.setProperty("--zoom", String(now.current)); }, [content, ready]);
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
    timer.current = window.setTimeout(() => { setValue(zoom); told.current.settled(zoom); }, 120);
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
