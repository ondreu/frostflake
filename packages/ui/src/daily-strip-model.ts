import { addDays, isDay } from "./daily-model.ts";
import { weekday } from "./date-format.ts";

// The horizontal date strip in the Daily view: a stretch of days around an
// anchor, with today and every day that has a note marked. The stretch stays
// put while the selection moves in it, so the strip can glide from day to
// day; it is laid anew only near its end. Pure, so the ordering, month and
// year crossings and steps are testable without a renderer.

/** Days on each side of the anchor, and how near the end the stretch is laid anew. */
export const STRIP_SPAN = 60;
export const STRIP_EDGE = 20;

export type StripDay = {
  day: string; label: string; weekday: string;
  isToday: boolean; isSelected: boolean; hasNote: boolean;
};

/** Days in ascending order, `span` on each side of the anchor. */
export function buildDateStrip(anchor: string, selected: string, today: string, notedDays: Iterable<string>, span = STRIP_SPAN): StripDay[] {
  const centre = isDay(anchor) ? anchor : (isDay(today) ? today : "");
  const noted = notedDays instanceof Set ? notedDays as Set<string> : new Set(notedDays);
  const days: StripDay[] = [];
  for (let offset = -span; offset <= span; offset++) {
    const day = centre && addDays(centre, offset);
    if (!day) continue;
    days.push({
      day,
      label: String(+day.slice(8)),
      weekday: weekday(day, "short"),
      isToday: day === today,
      isSelected: day === selected,
      hasNote: noted.has(day),
    });
  }
  return days;
}

/** The anchor to lay the strip around so that `day` is well inside it: the old one while it serves. */
export function stripAnchor(anchor: string, day: string, span = STRIP_SPAN, edge = STRIP_EDGE): string {
  if (!isDay(day)) return anchor;
  const from = addDays(anchor, edge - span), to = addDays(anchor, span - edge);
  return from && to && day >= from && day <= to ? anchor : day;
}

/** A wheel turned this far moves the strip by a day; one notch of a mouse is at least that, also on a dense screen, where a browser tells half of it. */
const NOTCH = 40;

/**
 * Whole days a wheel event moves the strip by, and what is left over. One
 * event is one day at most, however far a system says a notch goes; the
 * small steps of a touchpad add up.
 */
export function wheelDays(left: number, delta: number): { days: number; left: number } {
  const sum = Math.sign(left) === -Math.sign(delta) ? delta : left + delta;
  return Math.abs(sum) < NOTCH ? { days: 0, left: sum } : { days: Math.sign(sum), left: 0 };
}
