import { useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "./base-popover";
import { addDays, dayLabel, shiftMonth } from "./daily-model.ts";
import { t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { monthDays, monthName, weekdayName } from "./tasks-model.ts";
import "./tasks.css";

// The month behind the strip of days: the days that have a note are marked,
// and a click goes to one. Looking at months creates nothing.

const monthOf = (day: string) => ({ year: +day.slice(0, 4), month: +day.slice(5, 7) });

export function DayCalendar({ anchor, day, middle, today, noted, onDay, onClose }: {
  anchor: Box; day: string; today: string;
  /** The day the strip shows in its middle: its month is the first one here. */
  middle: string;
  noted: ReadonlySet<string>;
  onDay: (day: string) => void;
  onClose: () => void;
}) {
  const phone = useIsMobile();
  /** The day the keys are on; its month is shown. */
  const [at, setAt] = useState(middle.slice(0, 7) === day.slice(0, 7) ? day : middle);
  const { year, month } = monthOf(at);
  const grid = useRef<HTMLDivElement>(null);
  const keyed = useRef(false);
  useEffect(() => {
    if (keyed.current) grid.current?.querySelector<HTMLElement>(`[data-day="${at}"]`)?.focus();
    keyed.current = false;
  }, [at]);
  const days = useMemo(() => monthDays(year, month), [year, month]);
  const inMonth = (each: string) => +each.slice(5, 7) === month;
  const weeks = inMonth(days[35]) ? 42 : 35;
  const name = monthName(year, month);
  const turn = (by: number, label: string) => <button type="button" className="icobtn" aria-label={label} title={label} onClick={() => setAt(shiftMonth(at, by))}>
    <Icon name={by < 0 ? "arrowLeft" : "arrowRight"} />{Math.abs(by) > 1 && <Icon name={by < 0 ? "arrowLeft" : "arrowRight"} />}</button>;
  return <Popover label={t("daily.calendar", "Go to a day")} title={phone ? t("daily.calendar", "Go to a day") : undefined} anchor={anchor} sheet={phone} onClose={onClose}>
    <div className="tdate day-calendar">
      <div className="tdate-month">
        {turn(-12, t("daily.previousYear", "Previous year"))}
        {turn(-1, t("tasks.previousMonth", "Previous month"))}
        <b aria-live="polite">{name}</b>
        {turn(1, t("tasks.nextMonth", "Next month"))}
        {turn(12, t("daily.nextYear", "Next year"))}
      </div>
      <div className="tdate-grid" role="group" aria-label={name} ref={grid}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const by = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
          const next = by ? addDays(at, by) : event.key === "PageUp" ? shiftMonth(at, event.shiftKey ? -12 : -1) : event.key === "PageDown" ? shiftMonth(at, event.shiftKey ? 12 : 1) : null;
          if (!next) return;
          event.preventDefault();
          keyed.current = true;
          setAt(next);
        }}>
        {days.slice(0, 7).map((each) => <span key={each} aria-hidden="true">{weekdayName(each).slice(0, 2)}</span>)}
        {days.slice(0, weeks).map((each) => <button key={each} type="button" data-day={each} data-out={!inMonth(each) || undefined} data-noted={noted.has(each) || undefined}
          data-autofocus={each === at || undefined} tabIndex={each === at ? 0 : -1}
          aria-current={each === today ? "date" : undefined} aria-pressed={each === day}
          aria-label={`${dayLabel(each)}${noted.has(each) ? `, ${t("daily.hasNote", "has a note")}` : ""}`}
          onClick={() => { onClose(); onDay(each); }}>{+each.slice(8)}</button>)}
      </div>
    </div>
  </Popover>;
}
