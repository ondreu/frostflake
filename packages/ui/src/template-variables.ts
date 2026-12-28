// Template variables as a person sees them: a plain name, an example of the
// result, and other ways to write it. The files keep the core's `{{name}}`
// syntax (crates/pkm-template); this only shows it and picks from it. The
// examples are written here as the core writes them:
// crates/pkm-template/tests/variables.json holds both to the same answers.

import { t } from "./i18n.ts";

export type VariableId = "title" | "type" | "date" | "time" | "datetime" | "year" | "month" | "day" | "weekday" | "week"
  | "yesterday" | "tomorrow" | "platform" | "device" | "cursor";

export type Variable = {
  id: VariableId;
  label: string;
  icon: string;
  /** What finds it besides its name. */
  words: string[];
  /** Ways to write it, the first one is what the picker inserts. */
  tokens: string[];
};

const DAYS = ["YYYY-MM-DD", "D. M. YYYY", "DD.MM.YYYY", "D MMMM YYYY", "MMMM D, YYYY", "dddd, D MMMM", "DD/MM/YYYY", "MM/DD/YYYY", "YYYYMMDD"];
const day = (name: string) => DAYS.map((format, index) => index ? `{{${name}:${format}}}` : `{{${name}}}`);

/** Every variable, in the picker's order. */
export const VARIABLES: Variable[] = [
  { id: "title", label: t("variables.title", "Title"), icon: "type", words: ["name"], tokens: ["{{title}}"] },
  { id: "type", label: t("variables.type", "Type"), icon: "cube", words: ["object", "kind"], tokens: ["{{type}}"] },
  { id: "date", label: t("variables.date", "Date"), icon: "calendar", words: ["today", "now"], tokens: day("date") },
  { id: "time", label: t("variables.time", "Time"), icon: "clock", words: ["now", "hour"], tokens: ["{{time:HH:mm}}", "{{time:H:mm}}", "{{time:h:mm A}}", "{{time:HH.mm}}", "{{time}}"] },
  { id: "datetime", label: t("variables.datetime", "Date and time"), icon: "clock", words: ["now"], tokens: ["{{datetime:YYYY-MM-DD HH:mm}}", "{{datetime:D. M. YYYY H:mm}}", "{{datetime:DD/MM/YYYY HH:mm}}", "{{datetime}}"] },
  { id: "year", label: t("variables.year", "Year"), icon: "calendar", words: [], tokens: ["{{year}}", "{{date:YY}}"] },
  { id: "month", label: t("variables.month", "Month"), icon: "calendar", words: [], tokens: ["{{date:MMMM}}", "{{date:MMM}}", "{{month}}", "{{date:M}}", "{{date:MMMM YYYY}}", "{{date:YYYY-MM}}"] },
  { id: "day", label: t("variables.day", "Day"), icon: "calendar", words: [], tokens: ["{{date:D}}", "{{day}}"] },
  { id: "weekday", label: t("variables.weekday", "Weekday"), icon: "calendar", words: ["monday", "friday"], tokens: ["{{weekday}}", "{{date:ddd}}"] },
  { id: "week", label: t("variables.week", "Week number"), icon: "calendar", words: [], tokens: ["{{week}}"] },
  { id: "yesterday", label: t("variables.yesterday", "Yesterday"), icon: "calendar", words: ["date", "before"], tokens: day("yesterday") },
  { id: "tomorrow", label: t("variables.tomorrow", "Tomorrow"), icon: "calendar", words: ["date", "after"], tokens: day("tomorrow") },
  { id: "platform", label: t("variables.platform", "Platform"), icon: "phone", words: ["system", "web", "android", "linux"], tokens: ["{{platform}}"] },
  { id: "device", label: t("variables.device", "Device name"), icon: "phone", words: ["computer"], tokens: ["{{device}}"] },
  { id: "cursor", label: t("variables.cursor", "Cursor"), icon: "pencil", words: ["caret", "start writing"], tokens: ["{{cursor}}"] },
];

/** Where a variable is put; each place has some that make no sense there. */
export type VariablePlace = "text" | "name" | "date" | "value";
const NOT_IN: Record<VariablePlace, readonly VariableId[]> = {
  text: [], name: ["cursor"], value: ["cursor"],
  date: ["title", "type", "time", "datetime", "year", "month", "day", "weekday", "week", "platform", "device", "cursor"],
};

/** The variables of a place that fit what is typed. */
export function variablesFor(place: VariablePlace, query = ""): Variable[] {
  const typed = query.trim().toLowerCase();
  return VARIABLES.filter(({ id, label, words }) => !NOT_IN[place].includes(id)
    && (!typed || [label, id, ...words].some((word) => word.toLowerCase().includes(typed))));
}

/** The ways to write one in a place: a file name takes no colon or slash, a date property only a plain day. */
export function tokensFor(variable: Variable, place: VariablePlace): string[] {
  if (place === "date") return variable.tokens.slice(0, 1);
  if (place !== "name") return variable.tokens;
  return variable.tokens.map((token) => variable.id === "time" || variable.id === "datetime"
    ? token.replace(/(H+|h+):mm/, "$1.mm") : token).filter((token, index, all) => !/:.*[/:]/.test(token) && token !== "{{datetime}}" && all.indexOf(token) === index);
}

/** A variable in a text: its name, and what follows the colon or the pipe. */
export const VARIABLE_PATTERN = /\{\{\s*([\p{L}_][\p{L}\p{N}_-]*)(?::([^{}]*?))?\s*(\|[^{}]*)?\}\}/gu;

/** Which of the known ones a token is; a date that says only the month is the month. */
export function variableOf(name: string, format?: string): VariableId | null {
  if (name === "date" && format) {
    const kinds = [[/^M+(?: ?YYYY)?$|^YYYY-MM$/, "month"], [/^Y+$/, "year"], [/^d+$/, "weekday"], [/^D+$/, "day"], [/^W+$/, "week"]] as const;
    return kinds.find(([test]) => test.test(format))?.[1] ?? "date";
  }
  return VARIABLES.find(({ id }) => id === name)?.id ?? null;
}

/** A plain name for a token; a property's variable is called as the property. */
export function variableLabel(name: string, format?: string): string {
  const id = variableOf(name, format);
  if (id) return VARIABLES.find((variable) => variable.id === id)!.label;
  const words = name.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type Sample = { title: string; type: string; now: Date; platform?: string; device?: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (value: number) => String(value).padStart(2, "0");

/** The ISO week: weeks start on Monday, the first one has the year's first Thursday. */
export function isoWeek(day: Date): number {
  const thursday = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 3 - (thursday.getUTCDay() + 6) % 7);
  return Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 604_800_000) + 1;
}

/** Replaces the tokens; null when a letter is left that the core refuses. */
function written(format: string, tokens: Record<string, string>): string | null {
  const names = Object.keys(tokens).sort((a, b) => b.length - a.length);
  let out = "";
  for (let at = 0; at < format.length;) {
    const token = names.find((name) => format.startsWith(name, at));
    if (!token && /[a-z[\]]/i.test(format[at])) return null;
    out += token ? tokens[token] : format[at];
    at += token?.length ?? 1;
  }
  return out;
}
const dayAs = (day: Date, format: string) => written(format, {
  YYYY: String(day.getFullYear()).padStart(4, "0"), YY: two(day.getFullYear() % 100), MMMM: MONTHS[day.getMonth()], MMM: MONTHS[day.getMonth()].slice(0, 3),
  MM: two(day.getMonth() + 1), M: String(day.getMonth() + 1), DD: two(day.getDate()), D: String(day.getDate()),
  dddd: WEEKDAYS[day.getDay()], ddd: WEEKDAYS[day.getDay()].slice(0, 3), WW: two(isoWeek(day)),
});
const timeAs = (now: Date, format: string) => written(format, {
  HH: two(now.getHours()), H: String(now.getHours()), hh: two(now.getHours() % 12 || 12), h: String(now.getHours() % 12 || 12),
  mm: two(now.getMinutes()), A: now.getHours() < 12 ? "AM" : "PM",
});

/** What a variable gives; null for one that is not known here. */
export function variableResult(name: string, format: string | undefined, sample: Sample): string | null {
  const { now } = sample;
  const beside = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  switch (name) {
    case "title": return sample.title;
    case "type": return sample.type;
    case "date": return dayAs(now, format ?? "YYYY-MM-DD");
    case "yesterday": return dayAs(beside(-1), format ?? "YYYY-MM-DD");
    case "tomorrow": return dayAs(beside(1), format ?? "YYYY-MM-DD");
    case "time": return timeAs(now, format ?? "HH.mm");
    case "datetime": {
      if (!format) return `${dayAs(now, "YYYY-MM-DD")}T${timeAs(now, "HH:mm")}`;
      const parts = format.split(" ").map((part) => dayAs(now, part) ?? timeAs(now, part));
      return parts.includes(null) ? null : parts.join(" ");
    }
    case "year": return dayAs(now, "YYYY");
    case "month": return dayAs(now, "MM");
    case "day": return dayAs(now, "DD");
    case "weekday": return dayAs(now, "dddd");
    case "week": return dayAs(now, "WW");
    case "platform": return sample.platform ?? null;
    case "device": return sample.device ?? null;
    case "cursor": return "";
    default: return null;
  }
}

/** A pattern filled in; null when it holds something only the core can answer. */
export function filledPattern(pattern: string, sample: Sample): string | null {
  let known = true;
  const text = pattern.replace(VARIABLE_PATTERN, (_, name: string, format: string | undefined, filter: string | undefined) => {
    const result = filter ? null : variableResult(name, format, sample);
    if (result === null) known = false;
    return result ?? "";
  });
  return known && !/\{\{|\{%/.test(text) ? text : null;
}

/** The example the picker and the format list show beside an entry. */
export function exampleOf(token: string, sample: Sample): string {
  if (token === "{{cursor}}") return t("variables.cursorExample", "you start writing here");
  return filledPattern(token, sample) || "…";
}

/** The place the examples are written for: this app, now. */
export function sampleNow(type: string, title: string, place?: { platform: string; device: string }): Sample {
  const agent = globalThis.navigator?.userAgent ?? "";
  const platform = place?.platform ?? (/Android/.test(agent) ? "Android" : /Windows/.test(agent) ? "Windows" : /Mac OS/.test(agent) ? "macOS" : "Linux");
  return { type, title, now: new Date(), platform, device: place?.device ?? t("variables.thisDevice", "this device") };
}

export type Piece = { text: string } | { token: string; name: string; format?: string };

/** A text cut into what is written and its variables. */
export function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of text.matchAll(VARIABLE_PATTERN)) {
    if (match.index > at) pieces.push({ text: text.slice(at, match.index) });
    pieces.push({ token: match[0], name: match[1], ...(match[2] ? { format: match[2] } : {}) });
    at = match.index + match[0].length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}
export const hasVariables = (text: unknown): boolean => typeof text === "string" && piecesOf(text).some((piece) => "token" in piece);

/** The name a pattern makes as a file system takes it, as the core's `file_name_part`. */
export function nameFrom(pattern: string, sample: Sample): string | null {
  const text = filledPattern(pattern, sample);
  if (text === null) return null;
  const name = text.replace(/[/\\:*?"<>|]/g, "-").replace(/[#^[\]\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  return /[\p{L}\p{N}]/u.test(name) ? name : null;
}
