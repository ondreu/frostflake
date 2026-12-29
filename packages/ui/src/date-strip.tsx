import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { boxOf } from "./base-popover";
import { addDays, dayLabel } from "./daily-model.ts";
import { monthYear } from "./date-format.ts";
import { t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { stillness } from "./motion.ts";
import { buildDateStrip, stripAnchor, wheelDays } from "./daily-strip-model.ts";
import { DayCalendar } from "./day-calendar.tsx";
import type { Box } from "./menu-anchor.ts";
import "./date-strip.css";

// The Daily view's compass: a strip of days with the month and year of the
// day in its middle. The arrows, and the arrow keys, open the day before or
// after and the strip glides along by that one day; a wheel, a drag or a
// swipe only looks. The month opens a calendar. Nothing is created here.

export function DateStrip({ day, today, notedDays, onDay }: {
  day: string; today: string; notedDays: string[]; onDay: (day: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState(day);
  /** The day in the middle of the strip, wherever it was scrolled to. */
  const [middle, setMiddle] = useState(day);
  const goal = useRef(day);
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const noted = useMemo(() => new Set(notedDays), [notedDays]);
  const [calendar, setCalendar] = useState<Box | null>(null);
  const days = buildDateStrip(anchor, day, today, noted);
  // One day of the strip takes the Tab key: the chosen one, or the one in the middle when that is far away.
  const tabStop = days.some((entry) => entry.isSelected) ? day : middle;

  const item = (which: string) => scroller.current?.querySelector<HTMLElement>(`[data-date="${which}"]`);
  function centre(which: string, glide: boolean) {
    const area = scroller.current, one = item(which);
    if (!area || !one) return;
    goal.current = which;
    const left = area.scrollLeft + one.getBoundingClientRect().left - area.getBoundingClientRect().left - (area.clientWidth - one.offsetWidth) / 2;
    area.scrollTo({ left, behavior: glide && !stillness() ? "smooth" : "instant" });
  }
  function inMiddle(): string | undefined {
    const area = scroller.current, first = area?.firstElementChild as HTMLElement | null, second = first?.nextElementSibling as HTMLElement | null;
    if (!area || !first || !second) return undefined;
    const start = first.getBoundingClientRect(), step = second.getBoundingClientRect().left - start.left;
    const box = area.getBoundingClientRect();
    const index = Math.round((box.left + box.width / 2 - start.left - start.width / 2) / step);
    return (area.children[index] as HTMLElement | undefined)?.dataset.date;
  }

  // The chosen day comes to the middle by gliding. When it is not within the
  // days at hand, they are laid anew: first with the strip where it was, if
  // that day is still among them, so that the glide goes on.
  const drawn = useRef(false);
  const middleNow = useRef(day);
  useLayoutEffect(() => {
    goal.current = day;
    const next = stripAnchor(anchor, day);
    if (next !== anchor) setAnchor(next);
    else centre(day, drawn.current);
    drawn.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);
  useLayoutEffect(() => {
    const to = goal.current, from = middleNow.current;
    if (from !== to && item(from)) { centre(from, false); centre(to, true); } else centre(to, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  // The strip gets its width after the first draw, and another with the window.
  useEffect(() => {
    const area = scroller.current;
    if (!area || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => centre(goal.current, false));
    watch.observe(area);
    return () => watch.disconnect();
  }, []);

  // A listener of its own: React's wheel listeners cannot keep the page from scrolling.
  useEffect(() => {
    const area = scroller.current;
    if (!area) return;
    let left = 0;
    const turn = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const moved = wheelDays(left, event.deltaMode === 0 ? event.deltaY : event.deltaY * 40);
      left = moved.left;
      if (moved.days) centre(addDays(goal.current, moved.days) ?? goal.current, true);
    };
    area.addEventListener("wheel", turn, { passive: false });
    return () => area.removeEventListener("wheel", turn);
  }, []);

  // Resting: what was swiped or dragged to is where the next step starts,
  // and near the end more days are laid out around it.
  const rest = useRef(0);
  useEffect(() => () => window.clearTimeout(rest.current), []);
  function scrolled() {
    const now = inMiddle();
    if (now) { middleNow.current = now; setMiddle(now); }
    window.clearTimeout(rest.current);
    rest.current = window.setTimeout(() => {
      const still = inMiddle();
      if (!still || drag.current) return;
      goal.current = still;
      setAnchor(stripAnchor(anchor, still));
    }, 140);
  }

  const step = (count: number) => { const next = addDays(day, count); if (next) onDay(next); };
  const before = t("daily.previousDay", "Previous day"), after = t("daily.nextDay", "Next day");
  return (
    <div className="date-strip-wrap">
      <button type="button" className="date-strip-month" aria-haspopup="dialog" aria-expanded={calendar !== null} title={t("daily.calendar", "Go to a day")}
        onClick={(event) => setCalendar(boxOf(event.currentTarget))}>{monthYear(middle)}</button>
      {calendar && <DayCalendar anchor={calendar} day={day} middle={middle} today={today} noted={noted} onDay={onDay} onClose={() => setCalendar(null)} />}
      <button type="button" className="icobtn date-strip-step" data-step="back" aria-label={before} title={before} onClick={() => step(-1)}><Icon name="chevron" /></button>
      <div className="date-strip" role="group" aria-label={t("daily.dateStrip", "Dates")} ref={scroller} onScroll={scrolled}
        onKeyDown={(event) => {
          const count = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          const next = count && addDays(day, count);
          if (!next || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          onDay(next);
          requestAnimationFrame(() => item(next)?.focus({ preventScroll: true }));
        }}
        onPointerDown={(event) => {
          // No pointer capture: it retargets the following click to the strip
          // and a day button would never receive it with a real mouse.
          if (event.pointerType === "mouse" && event.button === 0) {
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft, moved: false };
          }
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || !event.buttons || (!held.moved && Math.abs(event.clientX - held.x) < 4)) return;
          held.moved = true;
          event.currentTarget.dataset.dragging = "";
          event.currentTarget.scrollLeft = held.left - (event.clientX - held.x);
        }}
        onClickCapture={(event) => {
          // Letting go of a drag over a day does not open that day.
          if (dragged.current) { event.preventDefault(); event.stopPropagation(); }
        }}
        onPointerUp={(event) => { drop(event.currentTarget); }}
        onPointerLeave={(event) => { drop(event.currentTarget); }}
        onPointerCancel={(event) => { drop(event.currentTarget); }}>
        {days.map((entry) => (
          <button key={entry.day} type="button" className="date-strip-day" data-date={entry.day}
            data-noted={entry.hasNote || undefined} aria-pressed={entry.isSelected}
            tabIndex={entry.day === tabStop ? 0 : -1} aria-current={entry.isToday ? "date" : undefined}
            aria-label={`${dayLabel(entry.day)}${entry.hasNote ? `, ${t("daily.hasNote", "has a note")}` : ""}`}
            title={dayLabel(entry.day)} onClick={() => onDay(entry.day)}>
            <span className="ds-weekday">{entry.weekday}</span>
            <span className="ds-day">{entry.label}</span>
            <span className="ds-mark" aria-hidden="true">{entry.hasNote ? "•" : ""}</span>
          </button>
        ))}
      </div>
      <button type="button" className="icobtn date-strip-step" data-step="on" aria-label={after} title={after} onClick={() => step(1)}><Icon name="chevron" /></button>
    </div>
  );

  function drop(area: HTMLElement) {
    if (!drag.current) return;
    const moved = drag.current.moved;
    drag.current = null;
    delete area.dataset.dragging;
    dragged.current = moved;
    window.setTimeout(() => { dragged.current = false; });
    if (moved) centre(inMiddle() ?? goal.current, true);
  }
}
