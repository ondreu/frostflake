import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { findText, pieceAt } from "./find-text";
import { t } from "./i18n";
import { Icon } from "./icons";

// Finding text in the open note: what the note shows is searched, tables,
// callouts and embedded notes included, and the matches are painted over it.
// Nothing of the note is touched, so nothing can be saved by looking.

const ALL = "frostflake-find";
const CURRENT = "frostflake-find-current";
/** What a match cannot run across. */
const BLOCK = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, figcaption, summary, header, button.embed-open, .u-text, .unit";
/** Shown by the app, not written in the note. */
const TOOLS = ".block-controls, .embed-bar, .table-handle, .table-edge-add, [aria-hidden='true'], .sr-only, .note-file-name, script, style";

/** The text of the open note as it is drawn: its Markdown in Source, the page otherwise. */
export function findRoot(): HTMLElement | null {
  const pane = document.querySelector(".doc-scroll:not([hidden])");
  const shown = Array.from(pane?.querySelectorAll<HTMLElement>(".source-layer, .preview > div .ProseMirror, .preview > .ProseMirror") ?? [])
    .find((node) => node.getClientRects().length > 0);
  return shown ?? null;
}

type Page = { text: string; nodes: Text[]; starts: number[] };

function read(root: HTMLElement): Page {
  const source = root.classList.contains("source-layer");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Element && node !== root && node.matches(TOOLS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const out: Page = { text: "", nodes: [], starts: [] };
  let block: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) { if (node.nodeName === "BR") out.text += "\n"; continue; }
    const own = source ? root : node.parentElement!.closest(BLOCK);
    if (own !== block) { out.text += "\n"; block = own; }
    out.nodes.push(node);
    out.starts.push(out.text.length);
    out.text += node.data;
  }
  return out;
}

function matches(root: HTMLElement, query: string): Range[] {
  const { text, nodes, starts } = read(root);
  if (!nodes.length) return [];
  return findText(text, query).map(({ from, to }) => {
    const start = pieceAt(starts, from);
    const end = pieceAt(starts, to, true);
    const range = document.createRange();
    range.setStart(nodes[start.piece], Math.min(start.offset, nodes[start.piece].length));
    range.setEnd(nodes[end.piece], Math.min(end.offset, nodes[end.piece].length));
    return range;
  });
}

/** Brings a match into view, opening what is folded over it. */
function show(range: Range) {
  for (let at = range.startContainer.parentElement?.closest("details"); at; at = at.parentElement?.closest("details")) at.open = true;
  const pane = range.startContainer.parentElement?.closest<HTMLElement>(".doc-scroll");
  if (!pane) return;
  // A clamped embed or a wide table scrolls inside itself first.
  range.startContainer.parentElement!.scrollIntoView({ block: "nearest", inline: "nearest" });
  const box = range.getBoundingClientRect();
  const room = pane.getBoundingClientRect();
  if (box.top < room.top + 72 || box.bottom > room.bottom - 96) pane.scrollTop += box.top - room.top - room.height / 3;
}

const paint = (name: string, ranges: Range[]) => {
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  // The desktop's type library knows the registry, not that it is a map.
  const painted = CSS.highlights as unknown as Map<string, Highlight>;
  if (ranges.length) painted.set(name, new Highlight(...ranges)); else painted.delete(name);
};

export default function FindBar({ again, phone, onClose }: {
  /** Counts the calls for the bar: another one selects what is in the field. */
  again: number;
  phone: boolean;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => {
    const chosen = window.getSelection()?.toString() ?? "";
    return chosen.length <= 200 && !chosen.includes("\n") ? chosen.trim() : "";
  });
  const [found, setFound] = useState<Range[]>([]);
  const [current, setCurrent] = useState(0);
  const [place, setPlace] = useState<{ top: number; right: number; width: number } | null>(null);
  const asked = useRef("");

  useLayoutEffect(() => {
    const pane = document.querySelector(".doc-scroll:not([hidden])");
    if (!pane) { onClose(); return; }
    const measure = () => {
      const box = pane.getBoundingClientRect();
      setPlace({ top: box.top, right: window.innerWidth - box.right, width: box.width });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(pane);
    window.addEventListener("resize", measure);
    return () => { watch.disconnect(); window.removeEventListener("resize", measure); };
  }, [onClose]);
  const ready = place !== null;
  useEffect(() => { field.current?.focus(); field.current?.select(); }, [again, ready]);

  const look = useCallback(() => {
    const root = findRoot();
    const ranges = root ? matches(root, query) : [];
    setFound(ranges);
    if (asked.current === query) { setCurrent((at) => Math.min(at, Math.max(0, ranges.length - 1))); return; }
    // A new query starts at what is in view.
    asked.current = query;
    const top = document.querySelector(".doc-scroll:not([hidden])")?.getBoundingClientRect().top ?? 0;
    const next = ranges.findIndex((range) => range.getBoundingClientRect().top >= top);
    const at = Math.max(0, next);
    setCurrent(at);
    if (ranges[at]) show(ranges[at]);
  }, [query]);
  useEffect(() => {
    look();
    const pane = document.querySelector(".doc-scroll:not([hidden])");
    if (!pane) return;
    // The note was edited, or its blocks were drawn again: the matches are looked for anew.
    let timer: number | undefined;
    const watch = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(look, 150); });
    watch.observe(pane, { subtree: true, childList: true, characterData: true });
    return () => { window.clearTimeout(timer); watch.disconnect(); };
  }, [look]);
  useEffect(() => {
    paint(ALL, found);
    paint(CURRENT, found[current] ? [found[current]] : []);
  }, [found, current]);
  useEffect(() => () => { paint(ALL, []); paint(CURRENT, []); }, []);

  const step = (by: number) => {
    if (!found.length) return;
    const next = (current + by + found.length) % found.length;
    setCurrent(next);
    show(found[next]);
  };

  /** Leaves the match selected in the note, so writing goes on there. */
  function close() {
    const range = found[current];
    onClose();
    if (phone) return;
    const layer = range?.startContainer.parentElement?.closest(".source-layer");
    const area = (layer ?? document.querySelector(".source-layer"))?.parentElement?.querySelector("textarea");
    if (area) {
      if (range && layer) {
        const before = document.createRange();
        before.selectNodeContents(layer);
        before.setEnd(range.startContainer, range.startOffset);
        const from = before.toString().length;
        area.setSelectionRange(from, from + range.toString().length);
      }
      area.focus({ preventScroll: true });
      return;
    }
    const page = findRoot();
    page?.focus({ preventScroll: true });
    if (!range || !page || range.startContainer.parentElement?.closest("[contenteditable='false']") || !page.contains(range.startContainer)) return;
    window.getSelection()?.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
  }

  function onKey(event: KeyboardEvent) {
    event.stopPropagation();
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if ((event.key === "Enter" && event.target === field.current) || event.key === "F3" || (mod && event.key.toLowerCase() === "g")) { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
    else if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") { event.preventDefault(); field.current?.select(); }
  }

  if (!place) return null;
  const count = !query.trim() ? "" : found.length ? t("find.count", "{current} of {count}", { current: current + 1, count: found.length }) : t("find.none", "No matches");
  return createPortal(<div className="find-bar" role="search" aria-label={t("find.title", "Find in note")} onKeyDown={onKey}
    style={phone ? { top: place.top } : { top: place.top + 8, right: place.right + 20 }}>
    <Icon name="search" />
    <input ref={field} type="text" value={query} enterKeyHint="search" autoComplete="off" spellCheck={false} placeholder={t("find.placeholder", "Find")}
      aria-label={t("find.title", "Find in note")} onChange={(event) => setQuery(event.currentTarget.value)} />
    <span className="find-count" role="status">{count}</span>
    <button type="button" className="icobtn" disabled={!found.length} aria-label={t("find.previous", "Previous match")} title={t("find.previous", "Previous match")} onClick={() => step(-1)}><Icon name="arrowUp" /></button>
    <button type="button" className="icobtn" disabled={!found.length} aria-label={t("find.next", "Next match")} title={t("find.next", "Next match")} onClick={() => step(1)}><Icon name="arrowDown" /></button>
    <button type="button" className="icobtn" aria-label={t("common.close", "Close")} title={t("common.close", "Close")} onClick={close}><Icon name="x" /></button>
  </div>, document.body);
}
