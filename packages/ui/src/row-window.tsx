import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { t } from "./i18n";

// Long lists draw only the rows near the screen; empty space stands for the
// rest. A list scrolls with whatever holds it: the page, a pane or a column.

/** Up to this many rows are simply drawn. */
export const ALL = 200;
/** Lines that come and go together. */
const LINES = 20;
/** Drawn above and below what is seen. */
const BESIDE = 700;
/** Browsers draw no element that is taller than about 17 million pixels. */
const TALLEST = 10_000_000;

const scrollerOf = (element: Element): Element | null => {
  for (let up = element.parentElement; up; up = up.parentElement) {
    if (/auto|scroll|overlay/.test(getComputedStyle(up).overflowY) && up.scrollHeight > up.clientHeight + 1) return up;
  }
  return null;
};
/** The browser keeps the place itself when something above changes its height; WebKit does not. */
const anchors = () => typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto");

type Shown = { from: number; to: number; before: number; after: number };

/**
 * Which of `count` rows to draw. `box` holds them, between a space of
 * `before` and one of `after` pixels, each marked `data-space`. `guess` is the
 * height of a line until one was measured.
 */
export function useRowWindow(count: number, guess: number, { off = count <= ALL, grid = false }: { off?: boolean; grid?: boolean } = {}): Shown & { box: RefObject<never>; reveal: (at: number) => void } {
  const box = useRef<HTMLElement>(null);
  const plain = off;
  // Nothing until the place on the screen is known, which is before anything is painted.
  const [shown, setShown] = useState<Shown>({ from: 0, to: 0, before: 0, after: count * guess });
  const known = useRef({ heights: new Map<number, number>(), line: 0, columns: 1, width: 0 });
  const look = useRef<() => void>(() => {});
  const latest = useRef({ count, shown });
  latest.current = { count, shown };

  const chunk = () => LINES * known.current.columns;
  const heightOf = (index: number) => known.current.heights.get(index)
    ?? Math.ceil(Math.min(chunk(), latest.current.count - index * chunk()) / known.current.columns) * (known.current.line || guess);

  useLayoutEffect(() => {
    if (plain) return;
    let frame = 0;
    const measure = () => {
      const element = box.current;
      if (!element) return;
      const place = element.getBoundingClientRect();
      if (!place.width) return;
      const now = known.current;
      const columns = grid ? getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length || 1 : 1;
      if (columns !== now.columns || Math.abs(place.width - now.width) > 1) known.current = { heights: new Map(), line: 0, columns, width: place.width };
      const gap = grid ? parseFloat(getComputedStyle(element).rowGap) || 0 : 0;
      const { count: all, shown: drawn } = latest.current;
      const size = chunk();
      // The heights of what is drawn now, from the top of one part to that of the next.
      const rows = [...element.children].filter((child) => !["data-space", "data-head", "data-tail"].some((mark) => child.hasAttribute(mark)));
      const head = element.firstElementChild?.hasAttribute("data-head") ? element.firstElementChild : null;
      const start = head ? head.getBoundingClientRect().bottom : place.top;
      let moved = 0;
      if (drawn.from % size === 0 && rows.length === drawn.to - drawn.from) {
        const seen = scrollerOf(element)?.getBoundingClientRect().top ?? 0;
        for (let at = 0; at < rows.length; at += size) {
          const end = rows[at + size] ? null : rows[rows.length - 1];
          const next = rows[at + size] ?? end!.nextElementSibling;
          const top = rows[at].getBoundingClientRect().top;
          const height = next ? next.getBoundingClientRect().top - top : end!.getBoundingClientRect().bottom - top + gap;
          const index = (drawn.from + at) / size;
          if (at + size > rows.length && drawn.to < all) break;
          const before = heightOf(index);
          known.current.heights.set(index, height);
          if (!known.current.line) known.current.line = height / Math.ceil(Math.min(size, rows.length - at) / known.current.columns);
          if (top + height < seen) moved += height - before;
        }
      }
      if (Math.abs(moved) > 1 && !anchors()) (scrollerOf(element) ?? document.scrollingElement)?.scrollBy({ top: moved });

      const holder = scrollerOf(element)?.getBoundingClientRect();
      // Beside the screen, like the far columns of a board, nothing is drawn either.
      const aside = place.left > innerWidth + BESIDE || place.right < -BESIDE;
      const top = Math.max(0, holder?.top ?? 0) - BESIDE - start;
      const bottom = aside ? -Infinity : Math.min(innerHeight, holder?.bottom ?? innerHeight) + BESIDE - start;
      const parts = Math.ceil(all / size);
      let [index, before] = [0, 0];
      for (; index < parts && before + heightOf(index) < top; index += 1) before += heightOf(index);
      const from = index;
      let end = before;
      for (; index < parts && end < bottom; index += 1) end += heightOf(index);
      let after = 0;
      for (let rest = index; rest < parts; rest += 1) after += heightOf(rest);
      const next: Shown = { from: from * size, to: Math.min(all, index * size), before: Math.max(0, before - (before ? gap : 0)), after: Math.max(0, after - (after ? gap : 0)) };
      setShown((old) => old.from === next.from && old.to === next.to && Math.abs(old.before - next.before) < 1 && Math.abs(old.after - next.after) < 1 ? old : next);
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    look.current = soon;
    measure();
    document.addEventListener("scroll", soon, { capture: true, passive: true });
    const sizes = new ResizeObserver(soon);
    if (box.current) sizes.observe(box.current);
    addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      document.removeEventListener("scroll", soon, { capture: true });
      removeEventListener("resize", soon);
    };
  }, [plain, count, grid]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Brings a row that is not drawn onto the screen. */
  const reveal = (at: number) => {
    const element = box.current;
    if (!element || plain) return;
    const head = element.firstElementChild?.hasAttribute("data-head") ? element.firstElementChild : null;
    let top = head ? head.getBoundingClientRect().bottom : element.getBoundingClientRect().top;
    const part = Math.floor(at / chunk());
    for (let index = 0; index < part; index += 1) top += heightOf(index);
    const holder = scrollerOf(element);
    const middle = holder ? holder.getBoundingClientRect().top + holder.clientHeight / 2 : innerHeight / 2;
    top += (at % chunk()) / known.current.columns * (known.current.line || guess);
    (holder ?? document.scrollingElement)?.scrollBy({ top: top - middle });
    look.current();
  };
  if (plain) return { from: 0, to: count, before: 0, after: 0, box: box as RefObject<never>, reveal };
  // Fewer rows than a moment ago.
  const to = Math.min(count, shown.to);
  return { ...shown, from: Math.min(shown.from, to), to, box: box as RefObject<never>, reveal };
}

/** How many of `all` rows of about `height` pixels each of `lists` lists may show under each other. */
export const stretchOf = (height: number, lists: number, all: number): number =>
  all * height <= TALLEST ? Infinity : Math.max(ALL, Math.floor(TALLEST / height / Math.max(1, lists) / 100) * 100);

/** A list too long for one page is shown in stretches; this is the one that is open. */
export function useStretch(count: number, size: number, off = false) {
  const [start, setStart] = useState(0);
  const from = off || start >= count ? 0 : start;
  useEffect(() => { if (start >= count) setStart(0); }, [start, count]);
  if (off || count <= size) return { from: 0, to: count, show: () => {}, split: false, size: count };
  const to = Math.min(count, from + size);
  return { from, to, show: (at: number) => setStart(Math.max(0, Math.min(Math.floor(at / size), Math.ceil(count / size) - 1) * size)), split: true, size };
}

/** Which stretch of a very long list is open, and the way to the others. */
export function StretchBar({ from, to, count, size, show }: { from: number; to: number; count: number; size: number; show: (at: number) => void }) {
  const number = (value: number) => value.toLocaleString("en").replace(/,/g, "\u202f");
  return <span className="bv-stretch"><span role="status">{t("bases.stretch", "{from}–{to} of {count}", { from: number(from + 1), to: number(to), count: number(count) })}</span>
    <button type="button" className="ghost" disabled={from === 0} onClick={() => show(from - size)}>{t("bases.stretchBefore", "Earlier")}</button>
    <button type="button" className="ghost" disabled={to >= count} onClick={() => show(from + size)}>{t("bases.stretchAfter", "Later")}</button></span>;
}
