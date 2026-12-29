import type { DailySettings, Json, ObjectType, Properties } from "./host";
import { isDay } from "./daily-model.ts";
import { dateNames } from "./date-format.ts";

// What a daily note says about itself where its file does not say it yet: the
// day from its name, and the dates the app keeps. Shown only; the core writes
// them with the next edit of that note.

const TOKEN = /\[([^\]]*)\]|YYYY|MMMM|MMM|MM|M|DDDD|DDD|DD|Do|D|dddd|ddd|dd|d|[A-Za-z]+|[^A-Za-z[]+/g;
const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The day a path is named after in a format like `YYYY/MM/YYYY-MM-DD dddd`; null when it is not one. */
function dayInName(name: string, format: string): string | null {
  const parts: ("y" | "m" | "d")[] = [];
  const digits = { YYYY: ["y", "(\\d{4})"], MM: ["m", "(\\d{2})"], M: ["m", "(\\d{1,2})"], DD: ["d", "(\\d{2})"], D: ["d", "(\\d{1,2})"] } as const;
  let pattern = "";
  for (const found of format.trim().matchAll(TOKEN)) {
    const known = digits[found[0] as keyof typeof digits];
    if (known) { parts.push(known[0]); pattern += known[1]; }
    else if (found[1] !== undefined) pattern += plain(found[1]);
    else pattern += /^[A-Za-z]/.test(found[0]) ? "[^/]+?" : plain(found[0]);
  }
  const match = new RegExp(`^${pattern}$`, "u").exec(name);
  if (!match) return null;
  const said: Record<string, string> = {};
  for (const [at, part] of parts.entries()) {
    const value = match[at + 1].padStart(2, "0");
    if (said[part] !== undefined && said[part] !== value) return null;
    said[part] = value;
  }
  const day = `${said.y}-${said.m}-${said.d}`;
  return isDay(day) ? day : null;
}

/** The day a note is about when it is a daily note: by this vault's place for them, or by its type. */
export function dayOfNote(path: string, type: string | null, settings: Pick<DailySettings, "folder" | "format">): string | null {
  if (!/\.md$/i.test(path)) return null;
  const whole = path.slice(0, -3);
  const folder = settings.folder.replace(/^\/+|\/+$/g, "");
  const inside = !folder ? whole : whole.startsWith(`${folder}/`) ? whole.slice(folder.length + 1) : null;
  const day = inside === null ? null : dayInName(inside, settings.format);
  if (day) return day;
  const name = whole.slice(whole.lastIndexOf("/") + 1);
  return type === "Daily" && isDay(name) ? name : null;
}

/** A moment as the app writes one, by this device's clock, to the minute. */
export function localMoment(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const blank = (value: Json | undefined) => value === undefined || value === null || value === "";

/**
 * The properties of a daily note with what is missing filled in: `date` after
 * the type, `created` on its day and `updated` when the file was last changed.
 */
export function withDay(properties: Properties, day: string | null, type: ObjectType | undefined, modified: string | null): Properties {
  const own = properties.properties;
  if (!day || !own) return properties;
  const auto = (key: string) => type?.properties.some((property) => property.key === key && property.auto);
  const wanted: [string, Json][] = [["date", day], ...(auto("created") ? [["created", day] as [string, Json]] : []),
    ...(auto("updated") ? [["updated", modified ?? day] as [string, Json]] : [])];
  const missing = wanted.filter(([key]) => blank(own.find(([name]) => name === key)?.[1]));
  if (!missing.length) return properties;
  const kept = own.filter(([key]) => !missing.some(([name]) => name === key));
  const after = kept.findIndex(([key]) => key === "type") + 1;
  return { ...properties, properties: [...kept.slice(0, after), ...missing, ...kept.slice(after)] };
}

/** A type of daily notes as its page shows it: `date` is one of its own properties even in a vault made before it was. */
export function dayType(type: ObjectType, day: string | null): ObjectType {
  if (!day || type.properties.some((property) => property.key === "date")) return type;
  return { ...type, properties: [{ key: "date", kind: "date" } as ObjectType["properties"][number], ...type.properties] };
}

/**
 * Whether a title is only the day's date, however it is written ("2026-12-29",
 * "29. 12. 2026", "Tuesday, December 29"): a view that says the day already
 * need not say it again. Any other word, or another day, is a title of its own.
 */
export function saysOnlyDay(title: string, day: string): boolean {
  if (!isDay(day)) return false;
  const [year, month, date] = day.split("-");
  const words = title.normalize("NFC").replace(/[*_`~=[\]#]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 1 && words[0] === year + month + date) return true;
  const names = dateNames(day);
  const said = { year: false, month: false, date: false };
  for (const word of words) {
    const number = /^(\d+)(?:st|nd|rd|th)?$/.exec(word)?.[1];
    if (number === undefined) {
      if (names.month.has(word)) said.month = true;
      else if (!names.weekday.has(word)) return false;
    } else if (number === year && !said.year) said.year = true;
    else if (number.length > 2) return false;
    else if (+number === +date && !said.date) said.date = true;
    else if (+number === +month && !said.month) said.month = true;
    else return false;
  }
  return said.date && said.month;
}

/** The properties the app keeps by itself, whatever the type of the note. */
const KEPT = new Set(["frostflake", "created", "updated"]);

/**
 * Whether a daily note's property says nothing of its own: it repeats the day,
 * or the app keeps it. A `date` that names another day is worth seeing, and so
 * is every property a person gave the note.
 */
export function plainOfDay(key: string, value: Json | undefined, day: string, auto = false): boolean {
  if (auto || KEPT.has(key.toLowerCase()) || (key === "type" && value === "Daily")) return true;
  return typeof value === "string" ? value === day : key === "date" && blank(value);
}
