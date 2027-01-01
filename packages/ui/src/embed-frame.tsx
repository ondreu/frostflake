import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { fileSize } from "./attachment-info";
import { errorMessage, type NoteHost } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { embedMenus } from "./menu-targets";
import { PopMenu, type MenuPoint, type PopItem } from "./pop-menu";
import type { EmbedShape } from "./embed-edit";
import type { Inline } from "./units";

// What every embed in a note shares: nothing around the content at rest, one
// small bar at the top right while it is pointed at (on touch only its three
// dots, always), one grip for the width, and one row for a file.

/** What the note can do with the embed's own text; null where it is only shown. */
export type EmbedActions = {
  /** Writes a width into the embed; null is the original size. False when it was not saved. Null where its text has no room for one. */
  resize: ((width: number | null) => Promise<boolean>) | null;
  shape: EmbedShape;
  /** The shapes its text can take; a Markdown image is an embed or a link. */
  shapes: EmbedShape[];
  become: (shape: EmbedShape) => void;
  /** Names another file in the embed. False when it was not saved. */
  retarget: (target: string) => Promise<boolean>;
  /** Writes a checkbox's status mark, where the place is a checkbox. */
  setMark: (mark: string) => void;
  editSource: () => void;
};
export const EmbedActionsContext = createContext<EmbedActions | null>(null);

/**
 * Finds what may be done with an embed that is drawn as part of a larger block (a callout,
 * a table's cell): the embed's bytes count from the start of the text it was read from.
 */
export type EmbedPlace = (embed: Inline) => EmbedActions | null;
export const EmbedPlaceContext = createContext<EmbedPlace | null>(null);

export type BarButton = { label: string; icon: IconName; text?: string; run: () => void };

/** The bar: the commonest actions, then three dots for the rest. */
export function EmbedBar({ name, buttons = [], items, className = "" }: {
  /** What the bar belongs to, for assistive tech. */
  name: string;
  buttons?: BarButton[];
  items: PopItem[];
  className?: string;
}) {
  const [at, setAt] = useState<MenuPoint | null>(null);
  // The right-click menu on what the bar stands in offers the same.
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const embed = bar.current?.parentElement;
    if (embed) embedMenus.set(embed, () => [
      ...buttons.filter(({ label }) => !items.some((item) => item !== "-" && item.label === label)).map(({ label, icon, run }): PopItem => ({ id: label, label, icon, run })), "-", ...items]);
  });
  return <span ref={bar} className={`embed-bar ${className}`} contentEditable={false} data-open={at ? "" : undefined}
    onClick={(event) => event.stopPropagation()}>
    {buttons.map((button) => <button key={button.label} type="button" className={button.text ? "icobtn worded" : "icobtn"}
      aria-label={button.label} title={button.label} onClick={button.run}>
      {button.text ?? <Icon name={button.icon} />}</button>)}
    {items.length > 0 && <button type="button" className="icobtn embed-more" aria-haspopup="menu" aria-expanded={at !== null}
      aria-label={t("embed.more", "More for {name}", { name })} title={t("embed.moreShort", "More")}
      onClick={(event) => setAt(event.currentTarget.getBoundingClientRect())}><Icon name="dots" /></button>}
    {at && <PopMenu at={at} items={items} label={name} onClose={() => setAt(null)} />}
  </span>;
}

/** Link, embed or card: one choice of three, on every link to a file and on every embed. */
export function shapeItems(actions: EmbedActions): Exclude<PopItem, "-">[] {
  const all: Record<EmbedShape, { icon: IconName; label: string }> = {
    link: { icon: "link", label: t("embed.asLink", "Show as a link") },
    embed: { icon: "file", label: t("embed.asEmbed", "Show the content") },
    card: { icon: "panel", label: t("embed.asCard", "Show as a card") },
  };
  return actions.shapes.map((shape) => ({ id: shape, ...all[shape], checked: shape === actions.shape,
    run: () => { if (shape !== actions.shape) actions.become(shape); } }));
}

/** The menu entries every file has, and what went wrong with the last one. */
export function useFileItems(host: NoteHost, path: string, open: (path: string) => void): { items: PopItem[]; problem: string | null; external: () => void; run: (action: () => Promise<unknown>) => () => void } {
  const actions = useContext(EmbedActionsContext);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => () => {
    setProblem(null);
    action().catch((error) => setProblem(errorMessage(error)));
  };
  const external = run(() => host.openExternal(path));
  const items: PopItem[] = [
    { id: "open", icon: "file", label: t("embed.openFile", "Open file"), run: () => open(path) },
    { id: "external", icon: "external", label: host.openExternalLabel, run: external },
  ];
  if (host.revealInFolder) items.push({ id: "reveal", icon: "folder", label: t("embed.reveal", "Show in folder"), run: run(() => host.revealInFolder!(path)) });
  if (actions) items.push("-", ...shapeItems(actions));
  return { items, problem, external, run };
}

const baseName = (path: string) => path.split("/").pop() || path;

const SMALL = 240;
const MEDIUM = 480;
const clampWidth = (width: number) => Math.round(Math.max(48, Math.min(1400, width)));

/** An image or video in a note: the bar, the grip on the right edge, and the width while it changes. */
export function MediaFrame({ name, width, buttons, items, children }: {
  name: string;
  width?: number;
  buttons: BarButton[];
  items: PopItem[];
  children: ReactNode;
}) {
  const resize = useContext(EmbedActionsContext)?.resize;
  const box = useRef<HTMLSpanElement>(null);
  const [live, setLive] = useState<number | undefined>(width);
  const [busy, setBusy] = useState(false);
  const [small, setSmall] = useState(false);
  const drag = useRef<{ pointer: number; start: number; width: number; moved: boolean } | null>(null);
  useEffect(() => { setLive(width); }, [width]);
  useEffect(() => {
    if (!box.current) return;
    // Too small to carry the bar: it stands beside the picture then.
    const watch = new ResizeObserver(([entry]) => setSmall(entry.contentRect.width < 160));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const save = (next: number | null) => {
    setBusy(false);
    if (!resize || (next ?? undefined) === width) { setLive(width); return; }
    setLive(next ?? undefined);
    void resize(next).then((saved) => { if (!saved) setLive(width); });
  };
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!box.current) return;
    drag.current = { pointer: event.pointerId, start: event.clientX, width: box.current.getBoundingClientRect().width, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (state?.pointer !== event.pointerId) return;
    if (!state.moved && Math.abs(event.clientX - state.start) < 3) return;
    state.moved = true;
    setBusy(true);
    setLive(clampWidth(state.width + event.clientX - state.start));
  };
  const finish = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (state?.pointer !== event.pointerId) return;
    drag.current = null;
    if (state.moved && live !== undefined) save(live);
  };
  const cancel = () => { drag.current = null; setBusy(false); setLive(width); };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
    if (!step || !box.current) return;
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setLive(clampWidth((live ?? box.current.getBoundingClientRect().width) + step));
  };
  const full = () => {
    const room = box.current?.closest<HTMLElement>("td, th, .embed-line, .unit") ?? box.current?.parentElement;
    if (!room) return 720;
    const { paddingLeft, paddingRight } = getComputedStyle(room);
    return clampWidth(room.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
  };
  const sizes: PopItem[] = resize ? [
    { id: "small", icon: "minus", label: t("embed.small", "Small"), run: () => save(SMALL) },
    { id: "medium", icon: "square", label: t("embed.medium", "Medium"), run: () => save(MEDIUM) },
    { id: "full", icon: "resize", label: t("embed.full", "Full width"), run: () => save(full()) },
    { id: "original", icon: "image", label: t("embed.original", "Original size"), run: () => save(null) },
    "-",
  ] : [];
  return <span ref={box} className="media-resize" data-small={small ? "" : undefined} data-resizing={busy ? "" : undefined}
    style={live ? { width: live } : undefined}>
    {children}
    <EmbedBar name={name} buttons={buttons} items={[...sizes, ...items]} />
    {resize && <button type="button" className="media-handle" aria-label={t("media.resize", "Resize image")}
      title={t("embed.resizeHint", "Drag to resize; double-click for the original size")}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel}
      onDoubleClick={(event) => { event.stopPropagation(); save(null); }} onClick={(event) => event.stopPropagation()}
      onKeyDown={onKey} onKeyUp={(event) => { if (busy && event.key.startsWith("Arrow") && live !== undefined) save(live); }} />}
    {busy && live !== undefined && <output className="media-width">{live} px</output>}
  </span>;
}

/** An embed that draws no bar of its own (a note, a base, a drawing, an artifact), with the bar every embed has. */
export function FramedEmbed({ host, path, open, buttons, children }: {
  host: NoteHost; path: string; open: (path: string) => void;
  /** What is done most with this kind of file, before the dots: one row, so that nothing stands on anything else. */
  buttons?: BarButton[];
  children: ReactNode;
}) {
  const { items } = useFileItems(host, path, open);
  const writable = useContext(EmbedActionsContext) !== null;
  return <div className="embed-framed" data-barred={writable ? "" : undefined}>{children}{writable && <EmbedBar name={baseName(path)} buttons={buttons} items={items} />}</div>;
}

/** One line for a file: what it is, its name, its size, and what to do with it. */
export function FileRow({ host, path, open, inApp = false, note, title, children }: {
  host: NoteHost;
  path: string;
  open: (path: string) => void;
  /** The app shows this file itself, so the button opens it here. */
  inApp?: boolean;
  /** Why the file is not shown in the note itself. */
  note?: string;
  /** What stands for the file's name: a note's title, or the link's own words. */
  title?: string;
  children?: ReactNode;
}) {
  const name = baseName(path);
  const [size, setSize] = useState<number | null>(null);
  const { items, problem, external } = useFileItems(host, path, open);
  useEffect(() => {
    let live = true;
    setSize(null);
    host.fileInfo?.(path).then((info) => { if (live) setSize(info.size); }, () => undefined);
    return () => { live = false; };
  }, [host, path]);
  const detail = problem ?? note ?? (size === null ? "" : fileSize(size));
  return <span className="file-row" contentEditable={false} data-file-row={path}>
    <span className="file-tag" aria-hidden="true">{extensionOf(path)}</span>
    <span className="file-text">
      <button type="button" className="file-name" title={path} onClick={() => open(path)}>{title ?? name}</button>
      {children ?? <small role={problem ? "alert" : undefined}>{detail}</small>}
    </span>
    <button type="button" className="icobtn" aria-label={inApp ? t("embed.openNamed", "Open {name}", { name }) : `${host.openExternalLabel}: ${name}`}
      title={inApp ? t("embed.openFile", "Open file") : host.openExternalLabel}
      onClick={inApp ? () => open(path) : external}><Icon name={inApp ? "file" : "external"} /></button>
    <EmbedBar name={name} items={items} className="inline" />
  </span>;
}

const extensionOf = (path: string) => (/\.([^./]{1,4})[^./]*$/.exec(path)?.[1] ?? "?").toUpperCase();

/** An embed whose file is not there: said in words, with the way to fix it. */
export function MissingFile({ target }: { target: string }) {
  const actions = useContext(EmbedActionsContext);
  return <span className="file-row att-missing" contentEditable={false}>
    <span className="file-tag" aria-hidden="true">?</span>
    <span className="file-text"><b title={target}>{baseName(target)}</b>
      <small>{t("embed.missing", "This file is not in the vault")}</small></span>
    {actions && <button type="button" className="ghost" onClick={actions.editSource}>{t("embed.editLink", "Edit link")}</button>}
  </span>;
}

/** The room an embed will need, held while it loads so the text below does not jump. */
export function waitingStyle(target: string): CSSProperties | undefined {
  if (/\.pdf(?:#|$)/i.test(target)) return { minHeight: 468 };
  if (/\.(mp3|m4a|wav|ogg|flac|aac|opus|docx?|xlsx?|pptx?|zip)$/i.test(target)) return { minHeight: 58 };
  return undefined;
}

/** What `node` scrolls in; null is the page itself. A margin around the page does not reach into it. */
function scrollerOf(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at && at !== document.body; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** True once the element has come near the visible part of the page. */
export function useNear<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const box = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !box.current) return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { root: scrollerOf(box.current), rootMargin: "600px" });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [near]);
  return [box, near];
}
