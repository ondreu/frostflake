import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { hearthText, TASKS_TEXT } from "./canvas-embed";
import { shownName } from "./note-names.ts";
import { useApart } from "./file-icon";
import { usePaths } from "./use-paths.ts";
import { NOTES } from "./vault-paths.ts";

// The canvas's floating controls: icon buttons with tooltips, the color
// swatches of the selection bar, and the pickers for note, file and link
// cards.

/** Stroke icons on a 24 px grid, local to the canvas. */
const PATHS = {
  text: "M5 6V4h14v2 M12 4v16 M9 20h6",
  note: "M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h4",
  media: "M4 5h16v14H4z M4 16l5-5 4 4 3-2 4 4 M15.5 9h.01",
  group: "M4 7V4h3 M17 4h3v3 M20 17v3h-3 M7 20H4v-3 M10 4h4 M10 20h4 M4 10v4 M20 10v4",
  live: "M4 5h7v7H4z M14 5h6v4h-6z M14 12h6v7h-6z M4 15h7v4H4z",
  link: "M10 13.5l4-4 M8.7 15l-1 1a3 3 0 0 1-4.2-4.2l3-3a3 3 0 0 1 4.2 0 M15.3 9l1-1a3 3 0 0 1 4.2 4.2l-3 3a3 3 0 0 1-4.2 0",
  zoomIn: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4 M8 11h6 M11 8v6",
  zoomOut: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4 M8 11h6",
  fit: "M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5",
  reset: "M5 5h14v14H5z M9.5 10l1.5-1v6 M14 10l1.5-1v6",
  undo: "M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5 M20 9H10a6 6 0 0 0 0 12h3",
  trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
  palette: "M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-3.5 3.5H16a2 2 0 0 0-1.5 3.3A1.4 1.4 0 0 1 12 21z M7.5 11h.01 M10 7.5h.01 M14 7.5h.01 M16.5 11h.01",
  edit: "M4 20l1-4L15 5l3 3L8 19z M13 7l3 3",
  all: "M4 4h4 M4 4v4 M20 4h-4 M20 4v4 M4 20h4 M4 20v-4 M20 20h-4 M20 20v-4 M9 9h6v6H9z",
  open: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
  copy: "M9 9h11v11H9z M5 15H4V4h11v1",
  paste: "M8 5H5v16h14V5h-3 M9 3h6v4H9z",
  cut: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M20 4 8.1 15.9 M14.5 14.5 20 20 M8.1 8.1 12 12",
  focus: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5",
} as const;

export type ToolIcon = keyof typeof PATHS;

export function CanvasIcon({ name }: { name: ToolIcon }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={PATHS[name]} /></svg>
  );
}

/** An icon button: the label is its accessible name and tooltip. */
export function ToolButton({ icon, label, title, onClick, disabled, pressed }: {
  icon: ToolIcon; label: string; title?: string; onClick: () => void; disabled?: boolean; pressed?: boolean;
}) {
  return (
    <button type="button" className="canvas-tool" aria-label={label} title={title ?? label} disabled={disabled}
      aria-pressed={pressed} onClick={onClick}>
      <CanvasIcon name={icon} />
    </button>
  );
}

/** The color presets "1" to "6", in order. */
export const PRESETS = ["Red", "Orange", "Yellow", "Green", "Cyan", "Purple"]
  .map((name, index) => ({ value: String(index + 1), label: t(`canvas.color.${name.toLowerCase()}`, name) }));

/** Color swatches: none, then the six presets; the current one is pressed. */
export function ColorSwatches({ color, onChange }: { color: string | undefined; onChange: (color: string | null) => void }) {
  return (
    <div className="canvas-swatches" role="group" aria-label={t("canvas.color", "Color")}>
      <button type="button" className="canvas-swatch none" aria-pressed={!color}
        aria-label={t("canvas.colorNone", "No color")} title={t("canvas.colorNone", "No color")} onClick={() => onChange(null)} />
      {PRESETS.map(({ value, label }) => (
        <button key={value} type="button" className={`canvas-swatch c${value}`} aria-pressed={color === value}
          aria-label={label} title={label} onClick={() => onChange(value)} />
      ))}
    </div>
  );
}

/** A small panel that closes on Escape or a click outside it. */
export function Popover({ onClose, className, children, label }: {
  onClose: () => void; className?: string; children: ReactNode; label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);
  return (
    <div ref={box} className={`canvas-popover ${className ?? ""}`} role="dialog" aria-label={label}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      {children}
    </div>
  );
}

/** Every file in the vault, folder by folder, up to `limit` entries. */
export async function vaultFiles(host: NoteHost, limit = 4000): Promise<string[]> {
  const files: string[] = [];
  const folders = [""];
  while (folders.length && files.length < limit) {
    const folder = folders.shift()!;
    let cursor: string | null | undefined = null;
    do {
      const page = await host.listFolder(folder, cursor);
      for (const entry of page.entries) {
        if (entry.kind === "folder") folders.push(entry.path);
        else files.push(entry.path);
      }
      cursor = page.next_cursor;
    } while (cursor && files.length < limit);
  }
  return files;
}

/**
 * A searchable list of vault paths: notes (`kind: "note"`) or any file
 * (`"file"`). Enter or a click picks the highlighted one.
 */
export function PathPicker({ host, kind, onPick, onClose }: {
  host: NoteHost; kind: "note" | "file"; onPick: (path: string) => void; onClose: () => void;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const notes = usePaths(host, kind === "note" ? NOTES : null, query);
  useEffect(() => {
    if (kind === "note") return;
    let live = true;
    vaultFiles(host).then((all) => all.filter((path) => !/\.md$/i.test(path) || /\.excalidraw\.md$/i.test(path)))
      .then((list) => { if (live) setFiles(list); }, () => { if (live) setFiles([]); });
    return () => { live = false; };
  }, [host, kind]);
  const read = kind === "note" ? notes.paths : files;
  const paths = useMemo(() => read && [...read].sort((a, b) => a.localeCompare(b)), [read]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (paths ?? []).filter((path) => words.every((word) => `${path} ${shownName(path)}`.toLowerCase().includes(word))).slice(0, 60);
  }, [paths, query]);
  const apart = useApart(shown);
  const label = kind === "note" ? t("canvas.pickNote", "Add note card") : t("canvas.pickFile", "Add media or file card");
  return (
    <Popover onClose={onClose} className="canvas-picker" label={label}>
      <input autoFocus type="search" aria-label={label} placeholder={kind === "note" ? t("canvas.findNote", "Find a note") : t("canvas.findFile", "Find a file")}
        value={query} onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(shown.length - 1, index + 1)); }
          if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
          if (event.key === "Enter" && shown[active]) { event.preventDefault(); onPick(shown[active]); }
        }} />
      <ul role="listbox" aria-label={label}>
        {paths === null && <li className="canvas-picker-empty" role="status">…</li>}
        {paths !== null && shown.length === 0 && <li className="canvas-picker-empty">{t("canvas.noMatch", "No match")}</li>}
        {shown.map((path, index) => (
          <li key={path} role="option" aria-selected={index === active}
            onPointerEnter={() => setActive(index)} onClick={() => onPick(path)}>
            <span>{/\.md$/i.test(path) ? shownName(path) : path.split("/").pop()}</span>
            <small>{apart(path) ?? (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")}</small>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

/** What a card can show of the app itself: the vault's tasks, or a card of the user's Hearth. */
export function LivePicker({ host, onPick, onClose }: { host: NoteHost; onPick: (text: string) => void; onClose: () => void }) {
  const [cards, setCards] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    let live = true;
    void host.hearthRead?.().then((found) => { if (live) setCards(found?.layout.cards ?? []); }, () => {});
    return () => { live = false; };
  }, [host]);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector("button")?.focus(); }, []);
  const step = (event: KeyboardEvent) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const buttons = Array.from(list.current!.querySelectorAll("button"));
    buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + by + buttons.length) % buttons.length].focus();
  };
  const label = t("canvas.addLive", "Add tasks or a Hearth card");
  return <Popover onClose={onClose} className="canvas-picker" label={label}>
    <ul ref={list} className="canvas-live-list" onKeyDown={step}>
      <li><button type="button" onClick={() => onPick(TASKS_TEXT)}>{t("canvas.openTasks", "Open tasks")}</button></li>
      {cards.map((card) => <li key={card.id}><button type="button" onClick={() => onPick(hearthText(card))}>
        <span>{card.title}</span><small>{t("hearth.title", "Hearth")}</small></button></li>)}
    </ul>
  </Popover>;
}

/** A web address field for a link card; Enter adds it when it is an http(s) address. */
export function LinkPicker({ onPick, onClose }: { onPick: (url: string) => void; onClose: () => void }) {
  const [url, setUrl] = useState("https://");
  const valid = /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url.trim());
  const label = t("canvas.addLink", "Add link card");
  return (
    <Popover onClose={onClose} className="canvas-picker" label={label}>
      <form onSubmit={(event) => { event.preventDefault(); if (valid) onPick(url.trim()); }}>
        <input autoFocus type="url" aria-label={t("canvas.linkAddress", "Web address")} value={url}
          onChange={(event) => setUrl(event.currentTarget.value)} />
        <button type="submit" className="canvas-tool" aria-label={label} title={label} disabled={!valid}>
          <CanvasIcon name="link" />
        </button>
      </form>
    </Popover>
  );
}

/**
 * An edge label field that saves on Enter or when it loses focus, and only
 * when it changed. While the user types, the file's label does not replace
 * the text (a save in flight lands later), and a label is never saved twice.
 */
export function EdgeLabelField({ label, onSave }: { label: string; onSave: (label: string) => Promise<boolean> }) {
  const [text, setText] = useState(label);
  /** The file refused the last label: it stays in the field, and leaving the field tries again. */
  const [refused, setRefused] = useState(false);
  /** Typed and not saved yet. */
  const typing = useRef(false);
  /** The label last saved, or the file's label last shown. */
  const shown = useRef(label);
  useEffect(() => {
    shown.current = label;
    if (!typing.current) setText(label);
  }, [label]);
  return (
    <input className="canvas-label-field" aria-label={t("canvas.edgeLabel", "Label")} value={text} aria-invalid={refused || undefined} data-unsaved={refused ? "" : undefined}
      placeholder={t("canvas.edgeLabel", "Label")}
      onChange={(event) => { typing.current = true; setText(event.currentTarget.value); }}
      onBlur={() => {
        typing.current = false;
        const before = shown.current;
        if (text === before) { setRefused(false); return; }
        shown.current = text;
        void onSave(text).then((saved) => {
          if (!saved && shown.current === text) shown.current = before;
          setRefused(!saved);
        });
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          typing.current = false;
          // Leaving the field finds nothing to save.
          setRefused(false);
          setText(shown.current);
          event.currentTarget.blur();
        }
      }} />
  );
}
