import { longDate, shortDate, weekday } from "./date-format.ts";
import type { CommandError, DailyNoteEntry, DailyNotePage, DailySettings } from "./host";

// The Daily view's logic, pure and tested: local calendar days as
// YYYY-MM-DD strings (never UTC), day arithmetic and labels, the mapping
// from the app's settings to the core's daily-notes settings, the merge of
// listing pages for the outliner, and readable messages for the host's
// error codes. The core decides the note's path and creates it; nothing here
// builds a path.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The app settings that configure daily notes (a subset of the app's Settings). */
export type DailyAppSettings = {
  dailyFolder: string;
  dailyFormat: string;
  /** A template note path; empty means none. */
  dailyTemplate: string;
  dailyOutliner: boolean;
  dailyCarryOver: boolean;
};

export const DEFAULT_DAILY_APP_SETTINGS: DailyAppSettings = {
  dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "", dailyOutliner: false, dailyCarryOver: false,
};

/** The local calendar day of `now` (the browser's time zone, not UTC). */
export function todayString(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The parts of a real calendar day, or null when `day` is not one. */
function parts(day: string): { year: number; month: number; date: number } | null {
  const match = ISO.exec(day);
  if (!match) return null;
  const [year, month, date] = [+match[1], +match[2], +match[3]];
  const check = new Date(Date.UTC(year, month - 1, date));
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear keeps the year as written.
  check.setUTCFullYear(year);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) return null;
  return { year, month, date };
}

/** Whether `day` is a real calendar day written YYYY-MM-DD. */
export function isDay(day: string): boolean {
  return parts(day) !== null;
}

/** The day `count` days after `day` (negative: before); null when `day` is not a real day. */
export function addDays(day: string, count: number): string | null {
  const found = parts(day);
  if (!found) return null;
  const moved = new Date(Date.UTC(2000, found.month - 1, found.date));
  moved.setUTCFullYear(found.year, found.month - 1, found.date + count);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  return `${pad(moved.getUTCFullYear(), 4)}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`;
}

/** The same day of the month `by` months on, or the last one where that month is shorter. */
export function shiftMonth(day: string, by: number): string {
  const total = +day.slice(0, 4) * 12 + +day.slice(5, 7) - 1 + by;
  if (total < 12) return day;
  const first = `${String(Math.floor(total / 12)).padStart(4, "0")}-${String(total % 12 + 1).padStart(2, "0")}-01`;
  const last = addDays(`${addDays(first, 31)!.slice(0, 8)}01`, -1)!;
  return `${first.slice(0, 8)}${String(Math.min(+day.slice(8), +last.slice(8))).padStart(2, "0")}`;
}

/** The full label of a day: "Thursday, December 10, 2026". Anything that is not a day comes back unchanged. */
export const dayLabel = (day: string): string => longDate(day);

/** The label above a day: "Today", "Yesterday", "Tomorrow", or its weekday and date. */
export function dayKicker(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  if (day === addDays(today, 1)) return "Tomorrow";
  return isDay(day) ? `${weekday(day)}, ${shortDate(day, false)}` : day;
}

/** The day by its nearness, "Today", "Yesterday" or "Tomorrow"; empty for any other, whose date says enough. */
export function dayNear(day: string, today: string): string {
  return day === today || day === addDays(today, -1) || day === addDays(today, 1) ? dayKicker(day, today) : "";
}

/** What the Daily view does with a day: open its note, create today's, or offer to create it. */
export type DailyDayState =
  | { kind: "exists"; path: string }
  | { kind: "create-today" }
  | { kind: "missing"; createLabel: string };

/**
 * Browsing must not mint notes: a day with no note under the vault's own
 * daily settings is "missing" until the person chooses to create it.
 * Today is the one exception — opening Daily creates today's note, as
 * the daily routine expects.
 */
export function dailyDayState(
  day: string,
  today: string,
  listed: readonly DailyNoteEntry[],
): DailyDayState {
  const found = listed.find((entry) => entry.date === day);
  if (found) return { kind: "exists", path: found.path };
  if (day === today) return { kind: "create-today" };
  return { kind: "missing", createLabel: `Create ${longDate(day, false)}'s note` };
}

/**
 * The core's daily-notes settings from the app's: surrounding spaces are
 * dropped, an empty folder means the vault root, and an empty template means
 * none. The core validates the rest (`invalid_settings`). A template may come
 * from when the settings were the device's and not each vault's: an object
 * vault offers no template of its own here, so that one is not used in it.
 */
export function dailySettings(settings: DailyAppSettings, objectVault = false): DailySettings {
  const template = objectVault ? "" : settings.dailyTemplate.trim();
  return {
    folder: settings.dailyFolder.trim(),
    format: settings.dailyFormat.trim(),
    template: template === "" ? null : template,
    carryOver: settings.dailyCarryOver,
  };
}

/** A stable text for a set of daily settings, to know when they changed. */
export function dailySettingsKey(settings: DailySettings): string {
  return JSON.stringify([settings.folder, settings.format, settings.template, settings.carryOver]);
}

/** A detected vault daily convention, as the Daily view offers it. */
export type DetectedDailyConvention = { folder: string; format: string; template: string | null };

/**
 * Whether the day may be opened (and created) under `settings` now. When the
 * vault detects a daily convention that differs from the device settings,
 * the answer is no until the user chooses: nothing is created under either
 * convention before that choice. The core's omitted-settings fallback is
 * the same defaults, so no path can create the note under the detected
 * convention behind the offer's back either.
 */
export function shouldOpenDailyNote(settings: { folder: string; format: string }, detected: DetectedDailyConvention | null): boolean {
  return detected === null || (detected.folder === settings.folder && detected.format === settings.format);
}

/** The app settings after "Use them": the detected convention adopted wholesale. */
export function adoptedDailySettings(current: DailyAppSettings, detected: DetectedDailyConvention): DailyAppSettings {
  return { ...current, dailyFolder: detected.folder, dailyFormat: detected.format, dailyTemplate: detected.template ?? "" };
}

/**
 * The outliner's list after a page arrives: newest day first, no day twice
 * (a page may repeat the note the list already has), and a note created
 * meanwhile for a day that is already listed keeps its place.
 */
export function mergeDailyPage(current: readonly DailyNoteEntry[], page: readonly DailyNoteEntry[]): DailyNoteEntry[] {
  const seen = new Set<string>();
  const merged: DailyNoteEntry[] = [];
  for (const entry of [...current, ...page]) {
    const key = `${entry.date}\t${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged.sort((a, b) => (a.date === b.date ? (a.path < b.path ? 1 : a.path > b.path ? -1 : 0) : a.date < b.date ? 1 : -1));
}

/** How many daily notes are asked for at once; the core gives no more. */
export const DAILY_LIST_PAGE = 100;

/**
 * The vault's daily notes from the newest on, page by page, until there are no
 * more or `enough` says so. `onPage` gets what is there after each page.
 */
export async function listDays(list: (cursor?: string) => Promise<DailyNotePage>, enough: (notes: DailyNoteEntry[]) => boolean = () => false,
  onPage?: (notes: DailyNoteEntry[], more: boolean) => void): Promise<DailyNoteEntry[]> {
  let notes: DailyNoteEntry[] = [], cursor: string | undefined;
  do {
    const page = await list(cursor);
    notes = mergeDailyPage(notes, page.notes);
    cursor = page.next;
    onPage?.(notes, cursor !== undefined);
  } while (cursor !== undefined && !enough(notes));
  return notes;
}

/** Whether the list has come as far back as `day`. */
export const reaches = (notes: readonly DailyNoteEntry[], day: string): boolean => notes.length > 0 && notes[notes.length - 1].date < day;

/** What the context panel says about the day in view; `path` is null for a day without a note. */
export type DailyInfo = { day: string; path: string | null; created: boolean; words: number; carried?: number };

/** A day of the Timeline: its note, or null for one that was only asked for. */
export type TimelineDay = { date: string; path: string | null };

/** The Timeline's days, newest first: every note, and `asked` days that have none. */
export function timelineDays(notes: readonly DailyNoteEntry[], asked: readonly string[]): TimelineDay[] {
  const have = new Set(notes.map((note) => note.date));
  const empty = [...new Set(asked)].filter((day) => isDay(day) && !have.has(day)).map((date) => ({ date, path: null }));
  return empty.length ? [...notes, ...empty].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)) : [...notes];
}

/**
 * How far below the top of the column the day being read is looked for. It
 * stands at the top, and in the last screens goes down with the scrolling, so
 * that the last days, which can never come to the top, have their turn too.
 */
export function readingLine(scrollTop: number, height: number, content: number): number {
  const most = content - height;
  if (most <= 0) return 0;
  const zone = Math.min(height, most / 2);
  return Math.max(0, 1 - (most - scrollTop) / zone) * height;
}

/** The index of the first item that ends below `line`; the last one when none does. `endOf` rises with the index. */
export function firstBelow(count: number, endOf: (index: number) => number, line: number): number {
  let low = 0, high = count - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (endOf(middle) > line) high = middle; else low = middle + 1;
  }
  return Math.max(0, low);
}

const ADVICE: Record<string, (message: string) => string> = {
  invalid_settings: (message) => `The daily notes settings are not valid. ${message} Change them in Settings → Daily notes.`,
  invalid_date: (message) => `That is not a day this vault can open. ${message}`,
  template_missing: (message) => `${message} Change the template in Settings → Daily notes, or leave it empty.`,
  template_folder_missing: (message) => `${message} Change the template in Settings → Daily notes, or leave it empty.`,
};

/**
 * A readable sentence for an error of the daily-notes host methods. The core's
 * errors arrive as `{kind: "failed", code, message}`, or, from the web core's
 * listing, as a bare `{code, message}`; both get the advice for their code.
 */
export function dailyErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || "Something went wrong. Try again.";
  const result = error as { kind?: string; code?: unknown; message?: unknown } | null;
  if (result && typeof result === "object" && typeof result.code === "string" && typeof result.message === "string"
    && (result.kind === undefined || result.kind === "failed")) {
    const advise = ADVICE[result.code];
    return advise ? advise(result.message) : result.message;
  }
  if (typeof error === "string" && error) return error;
  return "Something went wrong. Try again.";
}

/** The words of a note, for the context card; its properties are not text. */
export function wordCount(source: string): number {
  return source.replace(/^\uFEFF?---[ \t]*\r?\n(?:[^]*?\r?\n)??---[ \t]*(?:\r?\n|$)/, "").split(/\s+/).filter(Boolean).length;
}
