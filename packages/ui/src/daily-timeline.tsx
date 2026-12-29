import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref, type RefObject } from "react";
import { dailyErrorMessage, dayLabel, dayNear, firstBelow, readingLine, timelineDays, wordCount, type DailyInfo, type TimelineDay } from "./daily-model.ts";
import { longDate, monthYear } from "./date-format.ts";
import { errorMessage, type DailyNoteEntry, type NoteHost, type Snapshot } from "./host";
import { DetailsToggle } from "./daily-view";
import { t } from "./i18n";
import { useIsMobile } from "./mobile";
import { stillness } from "./motion.ts";
import { Preview, type Anchor, type PreviewProps } from "./preview";

// The Timeline: every daily note in one column, newest on top, read like a
// journal and written in place. All days are on the page as headings from the
// start; the text of one is an editor only while it is near the screen, or once
// somebody has worked in it. The column keeps what is being read where it is
// when text above it comes or changes its height, and it alone moves to a day
// that is asked for.

export type TimelineHandle = { go: (day: string) => void };

/** How near a day has to be to have its text on the page, and how far to lose it again, in screens. */
const NEAR = 1.5, FAR = 4;
/** The place kept for a text not read yet. */
const GUESS = 72;
/** A glide goes this far at most, in screens; a day further away is simply there. */
const GLIDE = 2.5, GLIDE_MS = 320;
const REST_MS = 200;

const WRITE = t("daily.writeHere", "Write about this day…");
const keyOf = (day: TimelineDay) => day.path ?? day.date;

type Shared = {
  host: NoteHost; canWrite: boolean; today: string; version: number;
  objects?: PreviewProps["objects"];
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  onOpenDay: (day: string) => void;
};

/** One day: its date, once, and the note's text under it. */
const DaySection = memo(function DaySection({ host, canWrite, date, path, month, again, today, version, near, height, toolbar, writes, onWrite, onWords, onEdited, objects, onStatus, onRecovery, openPath, onOpenDay }: Shared & {
  date: string; path: string | null;
  /** The month begins here, going back. */
  month: boolean;
  /** The day above is the same one: this is another note of it. */
  again: boolean;
  /** Near enough to have its text. */
  near: boolean;
  /** The height its text had, or is likely to have. */
  height: number;
  /** The column's one toolbar; null while it serves another day. A phone has it on the keyboard. */
  toolbar?: HTMLElement | null;
  /** The person asked to write here. */
  writes: boolean;
  onWrite: (day: string) => Promise<void>;
  onWords: (path: string, words: number) => void;
  onEdited: (path: string) => void;
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { if (!near) { setNote(null); setDrawn(false); } }, [near]);
  useEffect(() => {
    if (!near || path === null) return;
    let live = true;
    host.readNote(path).then((read) => {
      if (!live) return;
      setError("");
      setNote((now) => now?.path === read.path && now.revision === read.revision ? now : read);
    }, (problem) => live && setError(errorMessage(problem)));
    return () => { live = false; };
  }, [host, near, path, version]);
  const source = note?.source;
  useEffect(() => { if (path !== null && source !== undefined) onWords(path, wordCount(source)); }, [path, source, onWords]);
  const onDrawn = useCallback(() => setDrawn(true), []);
  const onNote = useCallback((saved: Snapshot) => { onEdited(saved.path); setNote(saved); }, [onEdited]);
  const nearness = dayNear(date, today);
  const write = () => {
    setBusy(true);
    setError("");
    onWrite(date).catch((problem) => setError(dailyErrorMessage(problem))).finally(() => setBusy(false));
  };
  return (
    <section className="daily-day day-block" data-date={date} data-path={path ?? undefined} data-again={again || undefined} aria-label={dayLabel(date)}
      style={{ "--write": JSON.stringify(WRITE) } as CSSProperties}>
      {month && <h2 className="daily-month">{monthYear(date)}</h2>}
      <header className="day-head">
        {again ? <p className="day-meta">{path}</p> : <>
          <h3 className="day-date"><button type="button" title={t("daily.openInEditor", "Open this day in the editor")} onClick={() => onOpenDay(date)}>{longDate(date, false)}</button></h3>
          {nearness && <span className="day-meta">{nearness}</span>}
        </>}
        {path !== null && <DetailsToggle open={details} onToggle={() => setDetails(!details)} />}
      </header>
      {error && <p className="instruction" role="alert">{error}</p>}
      {path === null
        ? canWrite ? <button type="button" className="daily-write" disabled={busy} onClick={write}>{WRITE}</button>
          : <p className="daily-write">{t("daily.cardNone", "No note yet")}</p>
        : <div className="day-body" style={drawn || error ? undefined : { minHeight: height }}>
          {near && note && <Preview key={note.path} host={host} note={note} canWrite={canWrite} objects={objects} day={date} toolbarTarget={toolbar}
            dayPage={{ details, own: false, startIn: writes ? "always" : "never", onDrawn }}
            onNote={onNote} onStatus={onStatus} onRecovery={onRecovery} openPath={openPath} />}
        </div>}
    </section>
  );
});

export function Timeline({ ref, notes, whole, start, head, toolbar, isNew, make, onView, onRest, onInfo, ...shared }: Shared & {
  ref?: Ref<TimelineHandle>;
  /** Every daily note known so far, newest first, and whether that is all of them. */
  notes: DailyNoteEntry[]; whole: boolean;
  /** The day to begin at. */
  start: string;
  /** What stands above the column and stays in sight. */
  head: RefObject<HTMLElement | null>;
  toolbar: HTMLElement | null;
  isNew: (path: string) => boolean;
  make: (day: string) => Promise<string>;
  /** The day in view, while the column moves. */
  onView: (day: string) => void;
  /** The day in view once the column is at rest. */
  onRest: (day: string) => void;
  onInfo: (info: DailyInfo | null) => void;
}) {
  const { canWrite, today } = shared;
  const phone = useIsMobile();
  const [asked, setAsked] = useState<string[]>([start]);
  const days = useMemo(() => timelineDays(notes, canWrite ? [today, ...asked] : asked), [notes, asked, today, canWrite]);
  const [near, setNear] = useState<ReadonlySet<string>>(new Set());
  const [bar, setBar] = useState<string | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const words = useRef(new Map<string, number>());
  /** Days somebody worked in: their editor, with the caret, the unsaved text and Undo, stays. */
  const kept = useRef(new Set<string>());
  const now = useRef({ days, near, bar, make, isNew, onView, onRest, onInfo, today, canWrite });
  now.current = { days, near, bar, make, isNew, onView, onRest, onInfo, today, canWrite };
  const engine = useRef<ReturnType<typeof run> | null>(null);

  /** Everything that moves the column or follows its moving. */
  function run(column: HTMLElement, scroller: HTMLElement) {
    let cells: HTMLElement[] = [];
    let frame = 0, timer = 0, last = scroller.scrollTop, view = start;
    /** Where this code put the column; anywhere else, a person did. */
    let placed = scroller.scrollTop;
    /** The day that was asked for keeps its place at the top until the person scrolls. */
    let held: string | null = start;
    let glide: { from: number; since: number } | null = null;
    /** What is being read, and where it was in the column. */
    let anchor: { date: string; piece: Element; piecesAt: number; cellAt: number } | null = null;

    const box = () => scroller.getBoundingClientRect();
    /** The edge under which the days are read. */
    const line = () => Math.max(box().top, head.current?.getBoundingClientRect().bottom ?? 0);
    const inColumn = (element: Element) => element.getBoundingClientRect().top - box().top + scroller.scrollTop;
    const place = (top: number) => { scroller.scrollTop = top; placed = last = scroller.scrollTop; };
    const cellOf = (date: string) => { const at = now.current.days.findIndex((day) => day.date === date); return at < 0 ? undefined : cells[at]; };

    function align(cell: HTMLElement) {
      // The newest day has nothing above it but the room the page keeps free.
      if (cell === cells[0]) { if (scroller.scrollTop) place(0); return; }
      // The head may still be on its way to the top edge: once more with it there.
      for (let tries = 0; tries < 3; tries += 1) {
        const off = cell.getBoundingClientRect().top - line();
        if (Math.abs(off) < 1) return;
        const before = scroller.scrollTop;
        place(before + off);
        if (scroller.scrollTop === before) return;
      }
    }
    function look() {
      const at = firstBelow(cells.length, (index) => cells[index].getBoundingClientRect().bottom, line() + 1);
      const cell = cells[at];
      if (!cell) { anchor = null; return; }
      const edge = line();
      // The first thing that begins in sight: one that is cut by the edge may itself still grow. Only
      // where nothing else is in sight, or somebody writes in it, it is that one.
      const pieces = Array.from(cell.querySelectorAll(".ProseMirror > *:not(.day-title-said)")).filter((each) => each.getBoundingClientRect().bottom > edge);
      const foot = box().bottom, inSight = (each?: Element) => !!each && each.getBoundingClientRect().top >= edge - 1 && each.getBoundingClientRect().top < foot;
      const written = pieces[0]?.contains(getSelection()?.anchorNode ?? null) && cell.contains(document.activeElement) ? pieces[0] : undefined;
      const piece = written ?? (inSight(cell) ? cell : pieces.find(inSight)) ?? (inSight(cells[at + 1]) ? cells[at + 1] : pieces[0] ?? cell);
      const home = piece === cells[at + 1] ? cells[at + 1] : cell;
      anchor = { date: home.dataset.date!, piece, piecesAt: inColumn(piece), cellAt: inColumn(home) };
    }
    /** What is read goes back to where it was, when something above it changed its height. Before anything else is measured, or the change is taken for its place. */
    function correct() {
      // Moved by the person in this very frame: their scroll event is still to come.
      if (moved()) release();
      if (held && !glide) {
        const cell = cellOf(held);
        if (cell) align(cell);
      } else if (anchor) {
        const cell = anchor.piece.isConnected ? null : cellOf(anchor.date);
        const drift = anchor.piece.isConnected ? inColumn(anchor.piece) - anchor.piecesAt : cell ? inColumn(cell) - anchor.cellAt : 0;
        if (Math.abs(drift) >= .5) {
          if (glide) glide.from += drift;
          const mine = Math.abs(scroller.scrollTop - placed) <= 1, top = scroller.scrollTop + drift;
          if (mine) place(top); else { scroller.scrollTop = top; last = top; }
        }
      }
    }
    /** Something changed its height and is not painted yet. */
    function steady() {
      correct();
      look();
      wake();
    }
    const wake = () => { frame ||= requestAnimationFrame(tick); };
    /** A person scrolled. A column that grew shorter moves up by itself, to its end; that is nobody's wish. */
    const moved = () => {
      const top = scroller.scrollTop;
      return Math.abs(top - placed) > 1.5 && !(top < placed && top >= scroller.scrollHeight - scroller.clientHeight - 1);
    };
    function release() {
      held = null;
      glide = null;
    }
    const scrolled = () => {
      if (moved()) release();
      wake();
    };
    function go(date: string) {
      const cell = cellOf(date);
      if (!cell) return false;
      held = date;
      const far = Math.abs(cell.getBoundingClientRect().top - line());
      placed = scroller.scrollTop;
      if (far < 2 || far > GLIDE * scroller.clientHeight || stillness()) { glide = null; align(cell); look(); }
      else glide = { from: scroller.scrollTop, since: performance.now() };
      wake();
      return true;
    }
    function tick(at: number) {
      frame = 0;
      if (!cells.length) return;
      correct();
      const screen = scroller.clientHeight, passed = Math.abs(scroller.scrollTop - last);
      last = scroller.scrollTop;
      if (glide && held) {
        const cell = cellOf(held), part = Math.min(1, Math.max(0, (at - glide.since) / GLIDE_MS)), eased = 1 - (1 - part) ** 3;
        if (!cell || part === 1) { glide = null; if (cell) align(cell); }
        else {
          const goal = cell === cells[0] ? 0 : Math.max(0, Math.min(scroller.scrollHeight - screen, scroller.scrollTop + cell.getBoundingClientRect().top - line()));
          place(glide.from + (goal - glide.from) * eased);
        }
        wake();
      }
      look();
      const { days, near } = now.current;
      const edge = line(), foot = box().bottom;
      if (held) view = held;
      else {
        const depth = readingLine(scroller.scrollTop, foot - edge, scroller.scrollHeight - screen + foot - edge);
        view = days[firstBelow(cells.length, (index) => cells[index].getBoundingClientRect().bottom, edge + depth + 2)]?.date ?? view;
      }
      now.current.onView(view);

      // Texts come one in a frame, the nearest first, and none while the column flies by.
      const flying = passed > screen * .7 && !held;
      const from = edge - NEAR * screen, to = foot + NEAR * screen;
      let nearest: string | null = null, distance = Infinity, waiting = 0;
      for (let index = firstBelow(cells.length, (each) => cells[each].getBoundingClientRect().bottom, from); index < cells.length; index += 1) {
        const { top, bottom } = cells[index].getBoundingClientRect();
        if (top > to) break;
        const day = days[index];
        if (day.path === null || near.has(day.path)) continue;
        waiting += 1;
        const off = bottom < edge ? edge - bottom + screen : Math.max(0, top - edge);
        if (off < distance) { distance = off; nearest = day.path; }
      }
      const gone: string[] = [];
      for (const [index, day] of days.entries()) {
        if (day.path === null || !near.has(day.path) || kept.current.has(day.path) || day.path === now.current.bar) continue;
        const { top, bottom } = cells[index].getBoundingClientRect();
        if (bottom > edge - FAR * screen && top < foot + FAR * screen) continue;
        heights.current.set(day.path, cells[index].querySelector<HTMLElement>(".day-body")!.offsetHeight);
        gone.push(day.path);
      }
      if ((nearest && !flying) || gone.length) {
        const next = new Set(near);
        for (const path of gone) next.delete(path);
        if (nearest && !flying) next.add(nearest);
        now.current.near = next;
        setNear(next);
      }
      if (flying || waiting > 1) wake();
      window.clearTimeout(timer);
      timer = window.setTimeout(rested, REST_MS);
    }
    function rested() {
      if (glide || frame) { timer = window.setTimeout(rested, REST_MS); return; }
      now.current.onRest(view);
      inform();
      // Days that were only passed by asking go again; the last one asked for stays.
      setAsked((all) => all.length > 1 ? all.slice(-1) : all);
      const focus = document.activeElement;
      if (focus?.closest(".day-body, .daily-toolbar")) return;
      const { days, near } = now.current, at = days.findIndex((day) => day.date === view);
      const day = [days[at], ...days.slice(at + 1), ...days.slice(0, at).reverse()].find((each) => each?.path && near.has(each.path));
      if (day) setBar(day.path);
    }
    function inform() {
      const day = now.current.days.find((each) => each.date === view);
      if (!day || day.path === null) now.current.onInfo({ day: view, path: null, created: false, words: 0 });
      else if (words.current.has(day.path)) now.current.onInfo({ day: view, path: day.path, created: now.current.isNew(day.path), words: words.current.get(day.path)! });
    }
    const watch = new ResizeObserver(steady);
    watch.observe(column);
    watch.observe(scroller);
    if (head.current) watch.observe(head.current);
    const before = scroller.style.overflowAnchor;
    scroller.style.overflowAnchor = "none";
    scroller.addEventListener("scroll", scrolled, { passive: true });
    return {
      /** The days on the page are others now. */
      drawn: () => { cells = Array.from(column.querySelectorAll<HTMLElement>(":scope > .daily-day")); steady(); },
      go, inform,
      /** Somebody works at a place of their own choosing: the column no longer goes back to the day that was asked for. */
      release: () => { if (held) { release(); look(); } },
      seen: () => view,
      stop: () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        watch.disconnect();
        scroller.removeEventListener("scroll", scrolled);
        scroller.style.overflowAnchor = before;
      },
    };
  }

  useLayoutEffect(() => {
    const column = root.current, scroller = column?.closest<HTMLElement>(".doc-scroll, .phone-tab");
    if (!column || !scroller) return;
    const own = run(column, scroller);
    engine.current = own;
    return () => { own.stop(); engine.current = null; };
    // One engine for as long as the column stands; it reads what changes from `now`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** A day that is asked for and has to be put on the page first. */
  const pending = useRef<string | null>(null);
  useLayoutEffect(() => {
    engine.current?.drawn();
    if (pending.current && engine.current?.go(pending.current)) pending.current = null;
  }, [days]);

  const create = useCallback((day: string) => now.current.make(day).then((path) => { setProblem(""); return path; }), []);
  const go = useCallback((day: string) => {
    const has = now.current.days.some((each) => each.date === day && each.path !== null);
    if (!has) setAsked((all) => [...all.filter((each) => each !== day), day]);
    if (!engine.current?.go(day)) pending.current = day;
    // Opening Daily on today makes its note, here as in the editor.
    if (!has && day === now.current.today && now.current.canWrite) create(day).catch((error) => setProblem(dailyErrorMessage(error)));
  }, [create]);
  useImperativeHandle(ref, () => ({ go }), [go]);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (start === today) go(start);
  }, [go, start, today]);

  const write = useCallback(async (day: string) => {
    const path = await create(day);
    kept.current.add(path);
    setWriting(path);
    setBar(path);
    setNear((all) => new Set(all).add(path));
  }, [create]);
  const onWords = useCallback((path: string, count: number) => {
    words.current.set(path, count);
    const day = now.current.days.find((each) => each.path === path);
    if (day && day.date === engine.current?.seen()) engine.current.inform();
  }, []);
  const onEdited = useCallback((path: string) => { kept.current.add(path); }, []);
  const work = (target: EventTarget) => {
    const path = (target as Element).closest<HTMLElement>(".daily-day")?.dataset.path;
    if (!path || !(target as Element).closest(".day-body")) return;
    kept.current.add(path);
    setBar(path);
    engine.current?.release();
  };

  return (
    <div className="daily-outliner" role="group" aria-label={t("daily.title", "Daily notes")} ref={root}
      onFocusCapture={(event) => work(event.target)} onPointerDownCapture={(event) => work(event.target)}>
      {problem && <p className="instruction" role="alert">{problem}</p>}
      {days.map((day, index) => (
        <DaySection key={keyOf(day)} {...shared} date={day.date} path={day.path}
          month={index > 0 && days[index - 1].date.slice(0, 7) !== day.date.slice(0, 7)} again={index > 0 && days[index - 1].date === day.date}
          near={day.path !== null && near.has(day.path)} height={heights.current.get(day.path ?? "") ?? GUESS}
          toolbar={phone ? undefined : day.path !== null && day.path === bar ? toolbar : null} writes={day.path !== null && day.path === writing}
          onWrite={write} onWords={onWords} onEdited={onEdited} />
      ))}
      {whole && <p className="instruction daily-end">{t("daily.end", "That is every daily note.")}</p>}
    </div>
  );
}
