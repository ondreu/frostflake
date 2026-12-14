import { useEffect, useRef } from "react";
import { dayLabel } from "./daily-model.ts";
import { t } from "./i18n.ts";
import { buildDateStrip, stripTargetIndex } from "./daily-strip-model.ts";

// The Daily view's compass: a horizontally scrollable date strip with today
// centred and days that have a note marked. Swipe on touch, wheel or drag on
// desktop. Selecting a day is the only way to navigate; nothing is created here.

export function DateStrip({ day, today, notedDays, onDay }: {
  day: string; today: string; notedDays: string[]; onDay: (day: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const days = buildDateStrip(day, today, notedDays);
  const drag = useRef<{ x: number; left: number } | null>(null);

  useEffect(() => {
    const area = scroller.current;
    if (!area) return;
    const index = stripTargetIndex(day, days);
    const item = area.querySelectorAll<HTMLElement>("button")[index];
    if (item) {
      const relative = item.getBoundingClientRect().left - area.getBoundingClientRect().left;
      area.scrollLeft += relative - (area.clientWidth - item.clientWidth) / 2;
    }
    // The day and the set of noted days are the only reasons to recentre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, today, notedDays.join("|")]);

  return (
    <div className="date-strip-wrap">
      <div className="date-strip" role="group" aria-label={t("daily.dateStrip", "Dates")} ref={scroller}
        onWheel={(event) => {
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
        }}
        onPointerDown={(event) => {
          // No pointer capture: it retargets the following click to the strip
          // and a day button would never receive it with a real mouse.
          if (event.pointerType === "mouse") {
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft };
          }
        }}
        onPointerMove={(event) => {
          if (drag.current && event.buttons) {
            event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
          }
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}>
        {days.map((entry) => (
          <button key={entry.day} type="button" className="date-strip-day" data-date={entry.day}
            data-noted={entry.hasNote || undefined} aria-pressed={entry.isSelected}
            aria-current={entry.isToday ? "date" : undefined}
            aria-label={`${dayLabel(entry.day)}${entry.hasNote ? `, ${t("daily.hasNote", "has a note")}` : ""}`}
            title={dayLabel(entry.day)} onClick={() => onDay(entry.day)}>
            <span className="ds-weekday">{entry.weekday}</span>
            <span className="ds-day">{entry.label}</span>
            <span className="ds-mark" aria-hidden="true">{entry.hasNote ? "•" : ""}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
