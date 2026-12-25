import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  dateChoices, dateIn, dateTime, lastTime, localeTag, longDate, monthYear, setDateFormats, setSystemLocale, shortDate, systemLocale, weekday,
} from "../src/date-format.ts";
import { dayKicker, dayLabel } from "../src/daily-model.ts";
import { dateLabel, dayWords, monthName } from "../src/tasks-model.ts";
import { dateLabel as baseDate, longDay } from "../src/base-model.ts";
import { relativeDate } from "../src/units.ts";
import { capturedWhen } from "../src/inbox-model.ts";
import { modifiedTime } from "../src/attachment-info.ts";

afterEach(() => { setDateFormats({}); setSystemLocale(undefined); });

test("dates follow the system's locale until a form is chosen", () => {
  assert.equal(shortDate("2026-12-10"), "Dec 10, 2026");
  assert.equal(longDate("2026-12-10"), "Thursday, December 10, 2026");
  setSystemLocale("cs_CZ.UTF-8");
  assert.equal(longDate("2026-12-10"), "čtvrtek 10. prosince 2026");
  assert.equal(shortDate("2026-12-10", false), "10. 12.");
  assert.equal(monthYear("2026-12-10"), "prosinec 2026");
  setSystemLocale("en_GB");
  assert.equal(shortDate("2026-12-10"), "10 Dec 2026");
});

test("a system locale is read as systems and browsers write it", () => {
  assert.equal(localeTag("cs_CZ.UTF-8"), "cs-CZ");
  assert.equal(localeTag("de_DE@euro"), "de-DE");
  for (const none of ["", "C", "C.UTF-8", "POSIX", "not a locale", null, undefined]) assert.equal(localeTag(none), undefined, String(none));
  setSystemLocale("C");
  assert.equal(systemLocale(), navigator.language, "without one from the system, the browser's");
});

test("each form writes the same day, with and without its year", () => {
  assert.deepEqual(dateChoices("short").slice(1).map((id) => [dateIn("short", id, "2026-02-01"), dateIn("short", id, "2026-02-01", false)]), [
    ["1 Feb 2026", "1 Feb"], ["Feb 1, 2026", "Feb 1"], ["1. 2. 2026", "1. 2."], ["01/02/2026", "01/02"], ["02/01/2026", "02/01"],
    ["2026-02-01", "2026-02-01"],
  ]);
  assert.deepEqual(dateChoices("long").slice(1).map((id) => dateIn("long", id, "2026-02-01")), [
    "Sunday 1 February 2026", "Sunday, February 1, 2026", "1 February 2026", "February 1, 2026", "Sunday 2026-02-01",
  ]);
  assert.equal(dateIn("short", "gone", "2026-02-01"), "Feb 1, 2026", "an unknown form is the system's");
  assert.equal(shortDate("someday"), "someday");
  assert.equal(shortDate("2026-02-31"), "2026-02-31", "not a real day");
});

test("every place that shows a date uses the chosen form", () => {
  setSystemLocale("cs-CZ");
  setDateFormats({ shortDate: "d.m.y", longDate: "w-d-month-y" });
  assert.equal(dayLabel("2026-12-10"), "Thursday 10 December 2026");
  assert.equal(dayKicker("2026-12-01", "2026-12-10"), "Tuesday, 1. 12.");
  assert.equal(dateLabel("2027-01-04", "2026-12-22"), "4. 1. 2027");
  assert.equal(dateLabel("2026-12-24", "2026-12-22"), "Thu 24");
  assert.equal(dayWords("2026-12-01", "2026-12-22"), "1. 12.");
  assert.equal(monthName(2026, 2), "February 2026");
  assert.equal(baseDate("2027-01-04", "2026-12-22"), "4. 1. 2027");
  assert.equal(longDay("2026-12-10"), "Thursday 10 December 2026");
  assert.equal(relativeDate("2025-12-05", new Date(2026, 11, 22)), "5. 12. 2025");
  assert.equal(capturedWhen("2026-12-15", "earlier"), "15. 12. 2026");
  assert.match(dateTime(Date.UTC(2026, 11, 14, 12), "UTC"), /^14\. 12\. 2026, 12:00$/);
  assert.match(modifiedTime(Date.UTC(2026, 11, 14, 12)), /^1[45]\. 12\. 2026, /);
  assert.equal(weekday("2026-12-10", "short"), "Thu");
  assert.equal(dateTime(Number.NaN), "");
});

test("the last time is today with its hour, yesterday, or its day", () => {
  setSystemLocale("en-US");
  const now = Date.UTC(2026, 11, 25, 9), at = (day: number, hour: number, year = 2026) => lastTime(Date.UTC(year, 11, day, hour), now, "UTC");
  assert.match(at(25, 7), /^Today, 7:00\sAM$/);
  assert.equal(at(24, 23), "Yesterday");
  assert.equal(at(23, 23), "Dec 23");
  assert.equal(at(23, 23, 2025), "Dec 23, 2025");
  // Days of the person's own clock, not of the world's.
  assert.equal(lastTime(Date.UTC(2026, 11, 24, 23, 30), now, "Europe/Prague").startsWith("Today, "), true);
});
