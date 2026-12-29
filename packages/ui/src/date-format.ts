// How dates are written, in one place: a short and a long form the person
// chooses in Settings, the system's locale when they choose none. Months and
// weekdays are in the system's language for the system's form and in the
// app's own (English) for the fixed ones. A file name is not a date shown to
// anyone: the core builds those, and they never pass through here.

import { t } from "./i18n.ts";

export type DateStyle = "short" | "long";
export type DateFormats = { shortDate: string; longDate: string };

export const SYSTEM_DATE = "system";
export const DEFAULT_DATE_FORMATS: DateFormats = { shortDate: SYSTEM_DATE, longDate: SYSTEM_DATE };

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];

type Parts = { year: string; month: number; day: number; weekday: string };
type Pattern = (parts: Parts, year: boolean) => string;
const two = (value: number) => String(value).padStart(2, "0");
const iso: Pattern = ({ year, month, day }) => `${year}-${two(month)}-${two(day)}`;

/** The fixed forms. Their ids are kept in the settings; a pattern without a year is for a day of this year. */
const PATTERNS: Record<DateStyle, Record<string, Pattern>> = {
  short: {
    "d-mon-y": ({ year, month, day }, full) => `${day} ${MONTHS[month - 1].slice(0, 3)}${full ? ` ${year}` : ""}`,
    "mon-d-y": ({ year, month, day }, full) => `${MONTHS[month - 1].slice(0, 3)} ${day}${full ? `, ${year}` : ""}`,
    "d.m.y": ({ year, month, day }, full) => `${day}. ${month}.${full ? ` ${year}` : ""}`,
    "d/m/y": ({ year, month, day }, full) => `${two(day)}/${two(month)}${full ? `/${year}` : ""}`,
    "m/d/y": ({ year, month, day }, full) => `${two(month)}/${two(day)}${full ? `/${year}` : ""}`,
    iso,
  },
  long: {
    "w-d-month-y": ({ year, month, day, weekday }, full) => `${weekday} ${day} ${MONTHS[month - 1]}${full ? ` ${year}` : ""}`,
    "w-month-d-y": ({ year, month, day, weekday }, full) => `${weekday}, ${MONTHS[month - 1]} ${day}${full ? `, ${year}` : ""}`,
    "d-month-y": ({ year, month, day }, full) => `${day} ${MONTHS[month - 1]}${full ? ` ${year}` : ""}`,
    "month-d-y": ({ year, month, day }, full) => `${MONTHS[month - 1]} ${day}${full ? `, ${year}` : ""}`,
    "w-iso": (parts, full) => `${parts.weekday} ${iso(parts, full)}`,
  },
};

let formats: DateFormats = DEFAULT_DATE_FORMATS;
let reported: string | undefined;

/** The form to write dates in from now on; the settings call it before anything is drawn. */
export function setDateFormats(next: Partial<DateFormats>): void {
  formats = { ...DEFAULT_DATE_FORMATS, ...next };
}

/** A locale as the system writes it (`cs_CZ.UTF-8`) or as the web does (`cs-CZ`), or undefined when it names none. */
export function localeTag(raw: string | null | undefined): string | undefined {
  const tag = raw?.split(/[.@]/)[0].replaceAll("_", "-").trim();
  if (!tag || /^(C|POSIX)$/i.test(tag)) return undefined;
  try { return Intl.getCanonicalLocales(tag)[0]; } catch { return undefined; }
}

/** The locale a system reports for its dates, where the app can ask it; the browser's is used otherwise. */
export function setSystemLocale(raw: string | null | undefined): void {
  reported = localeTag(raw);
}

export function systemLocale(): string | undefined {
  return reported ?? (typeof navigator === "undefined" ? undefined : localeTag(navigator.language));
}

const made = new Map<string, Intl.DateTimeFormat>();
function system(date: Date, options: Intl.DateTimeFormatOptions, zone: string | undefined = "UTC"): string {
  const locale = systemLocale();
  const key = `${locale}\t${zone}\t${JSON.stringify(options)}`;
  let format = made.get(key);
  if (!format) made.set(key, format = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }));
  return format.format(date);
}

/** The calendar day a text starts with, or null. The year is taken as written, also below 100. */
function dateOf(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return null;
  const date = new Date(Date.UTC(2000, 0, 1));
  date.setUTCFullYear(+match[1], +match[2] - 1, +match[3]);
  return date.getUTCMonth() === +match[2] - 1 && date.getUTCDate() === +match[3] ? date : null;
}

const SYSTEM_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  short: { month: "short", day: "numeric" }, long: { weekday: "long", month: "long", day: "numeric" },
};

/** A day in one form by its id, for the choices in Settings. An unknown id is the system's form. */
export function dateIn(style: DateStyle, id: string, day: string, year = true): string {
  const date = dateOf(day);
  if (!date) return day;
  const pattern = Object.hasOwn(PATTERNS[style], id) ? PATTERNS[style][id] : null;
  if (!pattern) return system(date, year ? { ...SYSTEM_OPTIONS[style], year: "numeric" } : SYSTEM_OPTIONS[style]);
  return pattern({
    year: day.slice(0, 4), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: WEEKDAYS[date.getUTCDay()],
  }, year);
}

/** Every form of a style, the system's first. */
export const dateChoices = (style: DateStyle): string[] => [SYSTEM_DATE, ...Object.keys(PATTERNS[style])];

/** "Dec 10, 2026"; without the year for a day of the year at hand. Text that is not a day comes back as it is. */
export const shortDate = (day: string, year = true): string => dateIn("short", formats.shortDate, day, year);
/** "Thursday, December 10, 2026". */
export const longDate = (day: string, year = true): string => dateIn("long", formats.longDate, day, year);

/** A fixed form writes names in the app's language, so what stands beside it does too. */
const named = (date: Date, options: Intl.DateTimeFormatOptions, english: string) =>
  formats.longDate === SYSTEM_DATE ? system(date, options) : english;

/** "December 2026". */
export function monthYear(day: string): string {
  const date = dateOf(day);
  return date ? named(date, { month: "long", year: "numeric" }, `${MONTHS[date.getUTCMonth()]} ${day.slice(0, 4)}`) : day;
}

/** "Thursday", or "Thu". */
export function weekday(day: string, width: "long" | "short" = "long"): string {
  const date = dateOf(day);
  if (!date) return "";
  const name = WEEKDAYS[date.getUTCDay()];
  return named(date, { weekday: width }, width === "long" ? name : name.slice(0, 3));
}

/** The names a day's weekday and month may be written with, in the system's language and in English, long and short. */
export function dateNames(day: string): { weekday: Set<string>; month: Set<string> } {
  const date = dateOf(day);
  const names = { weekday: new Set<string>(), month: new Set<string>() };
  if (!date) return names;
  const add = (to: Set<string>, text: string) => { for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (word && !/^\d+$/.test(word)) to.add(word); };
  const weekdayName = WEEKDAYS[date.getUTCDay()], monthName = MONTHS[date.getUTCMonth()];
  for (const width of ["long", "short"] as const) {
    add(names.weekday, system(date, { weekday: width }));
    add(names.month, system(date, { month: width }));
    // With the day beside it a month may have another ending.
    add(names.month, system(date, { day: "numeric", month: width }));
  }
  add(names.weekday, `${weekdayName} ${weekdayName.slice(0, 3)}`);
  add(names.month, `${monthName} ${monthName.slice(0, 3)}`);
  return names;
}

/** The time of day of a moment, on this device's clock. */
export function clockTime(at: Date | number, zone?: string): string {
  return system(new Date(at), { hour: "numeric", minute: "2-digit" }, zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** A moment as its short date and time: "Dec 14, 2026, 3:04 PM". */
export function dateTime(at: number, zone?: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(zone ? { timeZone: zone } : {}) }).format(date);
  return `${shortDate(local)}, ${clockTime(date, zone)}`;
}

/** When something was last done, in the shortest words: "Today, 9:30 AM", "Yesterday", "Dec 22". */
export function lastTime(at: number, now = Date.now(), zone?: string): string {
  const day = (time: number) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(zone ? { timeZone: zone } : {}) }).format(time);
  if (!Number.isFinite(at)) return "";
  const then = day(at), today = day(now);
  if (then === today) return t("date.todayAt", "Today, {time}", { time: clockTime(at, zone) });
  // Noon keeps clear of a day that is an hour shorter or longer.
  if (then === new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)) return t("date.yesterday", "Yesterday");
  return shortDate(then, then.slice(0, 4) !== today.slice(0, 4));
}
