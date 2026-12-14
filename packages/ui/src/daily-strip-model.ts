import { addDays, isDay } from "./daily-model.ts";

// The horizontal date strip in the Daily view: a fixed window centred on the
// selected day, with today and every day that has a note marked. Pure so the
// ordering, month/year crossings and markers are testable without a renderer.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type StripDay = {
  day: string; label: string; weekday: string;
  isToday: boolean; isSelected: boolean; hasNote: boolean;
};

/** Days in ascending order, `span` on each side of the selected day. */
export function buildDateStrip(selected: string, today: string, notedDays: string[], span = 7): StripDay[] {
  const centre = isDay(selected) ? selected : (isDay(today) ? today : "");
  const noted = new Set(notedDays.filter(isDay));
  const days: StripDay[] = [];
  for (let offset = -span; offset <= span; offset++) {
    const day = centre && addDays(centre, offset);
    if (!day) continue;
    const parsed = new Date(`${day}T00:00:00Z`);
    days.push({
      day,
      label: String(parsed.getUTCDate()),
      weekday: WEEKDAYS[parsed.getUTCDay()].slice(0, 3),
      isToday: day === today,
      isSelected: day === centre,
      hasNote: noted.has(day),
    });
  }
  return days;
}

/** Where the strip should scroll to: the selected day, else today, else its middle. */
export function stripTargetIndex(selected: string, days: StripDay[]): number {
  let index = days.findIndex((day) => day.isSelected);
  if (index < 0) index = days.findIndex((day) => day.isToday);
  return index < 0 ? Math.floor(days.length / 2) : index;
}
