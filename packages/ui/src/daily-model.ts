import type { CommandError, DailyNoteEntry, DailySettings } from "./host";

// The Daily view's logic, pure and tested: local calendar days as
// YYYY-MM-DD strings (never UTC), day arithmetic and labels, the mapping
// from the app's settings to the core's daily-notes settings, the merge of
// listing pages for the outliner, and readable messages for the host's
// error codes. The core decides the note's path and creates it; nothing here
// builds a path.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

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

/** How many daily notes the outliner loads per page. */
export const OUTLINER_PAGE = 10;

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

function utcDate(day: string): Date | null {
  const found = parts(day);
  if (!found) return null;
  const date = new Date(Date.UTC(2000, found.month - 1, found.date));
  date.setUTCFullYear(found.year, found.month - 1, found.date);
  return date;
}

/** The full label of a day: "Thursday, December 10, 2026". Anything that is not a day comes back unchanged. */
export function dayLabel(day: string): string {
  const date = utcDate(day);
  if (!date) return day;
  return `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** The short label of a day for the sidebar: "Dec 10". */
export function shortDayLabel(day: string): string {
  const date = utcDate(day);
  return date ? `${MONTHS[date.getUTCMonth()].slice(0, 3)} ${date.getUTCDate()}` : day;
}

/** The label above a day: "Today", "Yesterday", "Tomorrow", or its weekday and date. */
export function dayKicker(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  if (day === addDays(today, 1)) return "Tomorrow";
  const date = utcDate(day);
  return date ? `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()].slice(0, 3)} ${date.getUTCDate()}` : day;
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
 * the daily routine expects. `settings` is unused beyond documenting
 * which convention the listing came from; the core decides paths.
 */
export function dailyDayState(
  day: string,
  today: string,
  listed: readonly DailyNoteEntry[],
  _settings: DailySettings,
): DailyDayState {
  const found = listed.find((entry) => entry.date === day);
  if (found) return { kind: "exists", path: found.path };
  if (day === today) return { kind: "create-today" };
  const date = utcDate(day);
  const label = date
    ? `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`
    : day;
  return { kind: "missing", createLabel: `Create ${label}'s note` };
}

/**
 * The core's daily-notes settings from the app's: surrounding spaces are
 * dropped, an empty folder means the vault root, and an empty template means
 * none. The core validates the rest (`invalid_settings`).
 */
export function dailySettings(settings: DailyAppSettings): DailySettings {
  const template = settings.dailyTemplate.trim();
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

/** The words of a note, for the context card. */
export function wordCount(source: string): number {
  return source.split(/\s+/).filter(Boolean).length;
}
