import { useEffect, useMemo, useState } from "react";
import { PanelSection } from "./context-panel";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { unitsOf } from "./note-parts";
import { currentHeading, outlineOf, type OutlineItem } from "./outline";

/** How far below the top of the document pane a heading still counts as being read. */
const READING_LINE = 96;

/**
 * Tells the heading being read in the Preview: the last rendered one at or
 * above the reading line. It is asked in each frame of a scroll, so a long note
 * is not searched again while its headings are the same.
 */
function previewReader(count: number): () => number {
  let headings: HTMLElement[] = [];
  return () => {
    const pane = document.querySelector<HTMLElement>(".doc-scroll");
    if (!pane) return -1;
    if (headings.length !== count || !headings.every((heading) => heading.isConnected)) {
      headings = Array.from(pane.querySelectorAll<HTMLElement>(".preview .unit[data-unit='heading']"));
      if (headings.length !== count) return -1;
    }
    const line = pane.getBoundingClientRect().top + READING_LINE;
    // They stand one under another: half of what is left goes with each look.
    let above = 0, below = headings.length;
    while (above < below) {
      const middle = (above + below) >> 1;
      if (headings[middle]!.getBoundingClientRect().top <= line) above = middle + 1; else below = middle;
    }
    return headings.length ? Math.max(0, above - 1) : -1;
  };
}

const sourceField = () => document.querySelector<HTMLTextAreaElement>(".source-editor textarea[data-markdown-source]");

/** Puts the Source view's caret on the heading's line and brings it into view. */
export function jumpInSource(item: OutlineItem, source: string): boolean {
  const field = sourceField();
  if (!field) return false;
  field.focus({ preventScroll: true });
  field.setSelectionRange(item.offset, item.offset);
  const lines = source.split("\n").length || 1;
  const line = source.slice(0, item.offset).split("\n").length - 1;
  const ratio = line / lines;
  if (field.scrollHeight > field.clientHeight + 1) {
    field.scrollTop = Math.max(0, ratio * field.scrollHeight - 48);
  } else {
    const pane = field.closest<HTMLElement>(".doc-scroll");
    if (pane) {
      const top = field.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
      pane.scrollTop = Math.max(0, top + ratio * field.scrollHeight - READING_LINE);
    }
  }
  return true;
}

/**
 * The open note's headings. A click jumps to the heading (the editor decides
 * how, by view); the heading at the reading position is marked.
 */
export function OutlineSection({ host, source, view, onJump }: {
  host: NoteHost;
  source: string;
  view: "preview" | "source";
  onJump: (item: OutlineItem) => void;
}) {
  // The headings stay until the core has read the text that is there now.
  const [items, setItems] = useState<OutlineItem[]>([]);
  useEffect(() => {
    let live = true;
    unitsOf(host, source).then((units) => { if (live) setItems(outlineOf(units, source)); }, () => { if (live) setItems([]); });
    return () => { live = false; };
  }, [host, source]);
  const [current, setCurrent] = useState(-1);
  // A heading keeps its row whatever is typed above it: by its words, and which one of those with the same words it is.
  const names = useMemo(() => {
    const seen = new Map<string, number>();
    return items.map(({ text }) => { const nth = (seen.get(text) ?? 0) + 1; seen.set(text, nth); return `${nth}:${text}`; });
  }, [items]);
  const top = items.length ? Math.min(...items.map((item) => item.level)) : 1;

  useEffect(() => {
    let frame = 0;
    const reading = previewReader(items.length);
    const update = () => {
      frame = 0;
      if (view === "source") {
        const field = sourceField();
        if (field && document.activeElement === field) setCurrent(currentHeading(items, field.selectionStart));
      } else setCurrent(reading());
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    schedule();
    const pane = document.querySelector(".doc-scroll");
    pane?.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("selectionchange", schedule);
    return () => {
      cancelAnimationFrame(frame);
      pane?.removeEventListener("scroll", schedule);
      document.removeEventListener("selectionchange", schedule);
    };
  }, [items, view]);

  return (
    <PanelSection id="outline" title={t("panel.outline", "Outline")} count={items.length}>
      {items.length === 0 ? <p className="ctx-empty">{t("panel.noHeadings", "No headings.")}</p> : (
        <ol className="panel-outline">
          {items.map((item, index) => (
            <li key={names[index]} style={{ "--outline-depth": item.level - top } as React.CSSProperties}>
              <button type="button" className="ctx-row panel-outline-row" aria-current={index === current ? "location" : undefined}
                title={item.text} onClick={() => { setCurrent(index); onJump(item); }}>
                <span className="ctx-row-name">{item.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </PanelSection>
  );
}
