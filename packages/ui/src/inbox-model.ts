// The inbox model: notes marked as captures by frontmatter, grouped by
// source, and the plan for processing one. Pure: the view gathers each
// note's path, properties, and source through the host, and every decision
// here is a function of those alone.
//
// A note is a capture while its `inbox` property names a source other than
// "processed" and it does not carry `processed: true`, or when the vault's own
// rule found it. What dealing with one does is in inbox-finish.ts.

import { todayString } from "./daily-model.ts";
import { clockTime, shortDate, weekday } from "./date-format.ts";
import { plainSnippet } from "./display-copy.ts";
import type { Json } from "./host";
import { hasCaptureName } from "./note-names.ts";

export { hasCaptureName };

export type ProcessingMode = "flag" | "replace" | "move" | "archive";

export type InboxSettings = {
  enabled: boolean;
  processing: ProcessingMode;
  folder: string;
};

/** On, flag processing, into Inbox/Processed: the settings defaults. */
export const DEFAULT_INBOX_SETTINGS: InboxSettings = {
  enabled: true,
  processing: "flag",
  folder: "Inbox/Processed",
};

/** One gathered note: its properties in source order, and its source text when read. */
export type InboxCandidate = {
  path: string; properties: [string, Json][]; source?: string;
  /** What the host's own list says of it: then it is a capture, whatever its properties. */
  listed?: { source: string; created: string };
};

/** A capture as the view shows it. */
export type InboxNote = {
  path: string;
  title: string;
  /** The inbox source: agent, mobile, webclip, or any other value. */
  source: string;
  /** The `created` property as text, or "" when the note has none. */
  created: string;
  /** The first body line, for a task made from it. */
  preview: string;
  /** The text under the title, for the list. */
  excerpt: string;
};

export type InboxGroup = { source: string; notes: InboxNote[] };

function property(properties: [string, Json][], name: string): Json | undefined {
  return properties.find(([key]) => key === name)?.[1];
}

function scalarText(value: Json | undefined): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/** The capture's source, or null when the note is not an unprocessed capture. */
export function inboxSourceOf(properties: [string, Json][]): string | null {
  // An object notebook's capture is an Inbox item: its origin is `source`.
  if (scalarText(property(properties, "type")) === "Inbox item") {
    return isProcessed(properties) ? null : scalarText(property(properties, "source")) || "capture";
  }
  const source = scalarText(property(properties, "inbox"));
  if (!source || source.toLowerCase() === "processed") return null;
  if (isProcessed(properties)) return null;
  return source;
}

export function isInboxNote(properties: [string, Json][]): boolean {
  return inboxSourceOf(properties) !== null;
}

function isProcessed(properties: [string, Json][]): boolean {
  const value = property(properties, "processed");
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

/** The note's title: its file name without the .md extension. */
export function inboxTitle(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.md$/i, "") || path;
}

/**
 * The preview line: the first non-empty body line that is not a heading,
 * with whitespace collapsed. A heading-only note previews its heading.
 */
export function previewLine(source: string): string {
  const text = source.replace(/^\uFEFF/, "");
  const lines = text.split(/\r\n|\n/);
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (close > 0) body = lines.slice(close + 1);
  }
  let heading = "";
  for (const line of body) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "---") continue;
    if (trimmed.startsWith("#")) {
      if (!heading) heading = trimmed.replace(/^#+\s*/, "");
      continue;
    }
    return trimmed.replace(/\s+/g, " ");
  }
  return heading.replace(/\s+/g, " ").trim();
}

/** The title as it was written, while the file is named by its time or still has the name made from the title. */
export function shownTitle(path: string, properties: [string, Json][]): string {
  const name = inboxTitle(path);
  const title = scalarText(property(properties, "title"));
  const own = title && (hasCaptureName(path) || [name, name.replace(/ \d+$/, "")].includes(titleFileName(title) ?? ""));
  return own ? title : name;
}

/** The candidate as a shown capture, or null when it is not one. */
export function toInboxNote(candidate: InboxCandidate): InboxNote | null {
  // Only items in the Inbox folder are captures; the type's template (and any
  // copy elsewhere) is not, as in the core's own listing.
  const { listed } = candidate;
  if (!listed && scalarText(property(candidate.properties, "type")) === "Inbox item" && !candidate.path.startsWith("Inbox/")) return null;
  const source = listed ? listed.source : inboxSourceOf(candidate.properties);
  if (source === null) return null;
  const title = shownTitle(candidate.path, candidate.properties);
  return {
    path: candidate.path,
    title,
    source,
    created: scalarText(property(candidate.properties, "created")) || (listed?.created ?? ""),
    preview: candidate.source === undefined ? "" : previewLine(candidate.source),
    excerpt: candidate.source === undefined ? "" : captureExcerpt(candidate.source, title),
  };
}

/** Newest first: dated notes by `created`, then undated ones by path. */
function newestFirst(a: InboxNote, b: InboxNote): number {
  if (a.created || b.created) {
    if (a.created !== b.created) {
      if (!a.created) return 1;
      if (!b.created) return -1;
      return a.created < b.created ? 1 : -1;
    }
  } else if (a.path !== b.path) {
    return a.path < b.path ? 1 : -1;
  }
  if (a.path === b.path) return 0;
  return a.path < b.path ? 1 : -1;
}

/** All captures in one list, newest first. */
export function inboxNotes(groups: readonly InboxGroup[]): InboxNote[] {
  return groups.flatMap((group) => group.notes).sort(newestFirst);
}

/** The captures grouped by source; each group newest first, groups by their newest note. */
export function inboxGroups(candidates: InboxCandidate[]): InboxGroup[] {
  const bySource = new Map<string, InboxNote[]>();
  for (const candidate of candidates) {
    const note = toInboxNote(candidate);
    if (!note) continue;
    const group = bySource.get(note.source) ?? [];
    group.push(note);
    bySource.set(note.source, group);
  }
  const groups = [...bySource.entries()].map(([source, notes]) => ({
    source,
    notes: notes.sort(newestFirst),
  }));
  groups.sort((a, b) => {
    const order = newestFirst(a.notes[0], b.notes[0]);
    if (order !== 0) return order;
    return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
  });
  return groups;
}

/** Where processing by move puts the note: the folder (its default when empty) plus its file name. */
export function moveTarget(path: string, folder: string): string {
  const segments = folder
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  const target = segments.length ? segments.join("/") : DEFAULT_INBOX_SETTINGS.folder;
  return `${target}/${path.split("/").pop() ?? path}`;
}

/** The capture's body with its frontmatter block removed (leading blank lines dropped with it). */
export function captureBody(source: string): string {
  const text = source.replace(/^\uFEFF/, "");
  const lines = text.split(/\r\n|\n/);
  if (lines[0]?.trim() !== "---") return source;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (close < 0) return source;
  const rest = lines.slice(close + 1);
  while (rest.length && rest[0].trim() === "") rest.shift();
  return rest.join("\n");
}

/** The separator + appended text for moving a capture's body into a note's end. */
export function appendCaptureBody(target: string, captureSource: string): string {
  const body = captureBody(captureSource);
  let text = "";
  if (target) {
    if (target.endsWith("\r\n")) text = "\r\n";
    else if (target.endsWith("\n")) text = "\n";
    else text = "\n\n";
  }
  text += body;
  if (body && !body.endsWith("\n")) text += "\n";
  return text;
}

/** YAML scalar exactly as the Rust serializer writes it (plain when it reads back, JSON-quoted otherwise). */
export function yamlScalar(value: string): string {
  const lower = value.toLowerCase();
  const keyword = ["true", "false", "yes", "no", "on", "off", "null", "~", "y", "n"].includes(lower);
  const number = value.trim() !== "" && !Number.isNaN(Number(value)) && !/^\d{4}-\d{1,2}-\d{1,2}/.test(value);
  const plain = !keyword && !number && /^[A-Za-z0-9]/.test(value) && !value.endsWith(" ")
    && !value.includes(": ") && !value.includes(" #")
    && [...value].every((ch) => /[A-Za-z0-9]/.test(ch) || " _-./:,()'".includes(ch));
  return plain ? value : JSON.stringify(value);
}

function yamlKey(key: string): string {
  return key && /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

// The names below are the core's (`pkm_inbox`); crates/pkm-inbox/tests/names.json
// holds both to the same answers.

/** The file name of a new capture: `YYYYMMDDHHmm` of the local time `created` spells. */
export function captureFileName(created: string): string | null {
  const at = /^(\d{4})-(\d\d)-(\d\d)[Tt ](\d\d):(\d\d)/.exec(created);
  return at && at.slice(1).join("");
}

// Rust's idea of white space: JavaScript's also has the byte order mark.
const SPACES = /[^\S\uFEFF]+/;

/** The file name a finished capture gets from its title; null when the title has nothing a name can use. */
export function titleFileName(title: string): string | null {
  let name = title
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/[#^\[\]]/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .split(SPACES).filter(Boolean).join(" ");
  name = name.replace(/^[. ]+/, "").replace(/[. ]+$/, "");
  name = firstBytes(name, 120).replace(/[. ]+$/, "");
  const stem = (name.split(".")[0] ?? "").toUpperCase();
  if (["CON", "PRN", "AUX", "NUL"].includes(stem) || /^COM[0-9]$/.test(stem) || /^LPT[0-9]$/.test(stem)) {
    name = `_${name}`;
  }
  return /[\p{Alphabetic}\p{N}]/u.test(name) ? name : null;
}

/** As much of the start as fits into `limit` UTF-8 bytes, never half a character. */
function firstBytes(text: string, limit: number): string {
  let kept = "";
  let size = 0;
  for (const character of text) {
    size += new TextEncoder().encode(character).length;
    if (size > limit) break;
    kept += character;
  }
  return kept;
}

/** The title at `number` (1 is the plain one), short enough that the number stays in the file name. */
export const numberedTitle = (title: string, number: number): string =>
  number <= 1 ? title : `${firstBytes(titleFileName(title) ?? title, 114).trimEnd()} ${number}`;

/** The title as it was typed, on one line: only line breaks and blank edges are taken out. */
export const captureTitle = (title: string): string => title.trim().replace(/\r\n|\r|\n/g, " ");

/** Two names one link could mean: they differ only in capitals, accents or spaces. */
export const sameName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
  .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/\s+/).join(" ");

/**
 * Where a finished capture goes: `folder`, or where it is, under its title when
 * it still has the name it was saved under and the title gives one; numbered
 * while another note anywhere in the vault has that name. As the core does it.
 */
export function finishedPath(path: string, title: string, folder: string | null, paths: readonly string[]): string {
  const kept = folder === null ? path : moveTarget(path, folder);
  const name = hasCaptureName(path) ? titleFileName(title) : null;
  if (name === null) return kept;
  const taken = new Set(paths.filter((other) => other !== path && /\.md$/i.test(other)).map(sameName));
  for (let number = 1; ; number += 1) {
    const target = capturePath(kept.slice(0, Math.max(0, kept.lastIndexOf("/"))), name, number);
    if (!taken.has(sameName(target))) return target;
  }
}

/** The exact capture bytes every surface writes (see `pkm_inbox::render_capture`). */
export function renderCapture(
  title: string,
  body: string,
  source: string,
  created: string,
  tags: string[],
): string {
  const lines = [
    "---",
    `${yamlKey("title")}: ${yamlScalar(captureTitle(title))}`,
    `${yamlKey("inbox")}: ${yamlScalar(source)}`,
    `${yamlKey("created")}: ${yamlScalar(created)}`,
  ];
  if (tags.length) {
    lines.push(`${yamlKey("tags")}:`);
    for (const tag of tags) lines.push(`  - ${yamlScalar(tag)}`);
  }
  lines.push("---");
  let text = `${lines.join("\n")}\n`;
  if (body) {
    text += `\n${body}`;
    if (!body.endsWith("\n")) text += "\n";
  }
  return text;
}

/** The vault path of a capture at collision `number` (1 is the plain name). */
export function capturePath(folder: string, name: string, number: number): string {
  const file = number <= 1 ? `${name}.md` : `${name} ${number}.md`;
  const clean = folder.trim().replace(/^\/+|\/+$/g, "");
  return clean ? `${clean}/${file}` : file;
}

/** The text of a capture under its title, as plain words for the list. */
export function captureExcerpt(source: string, title: string): string {
  const same = (line: string) => line.replace(/^#+\s*/, "").trim().toLowerCase() === title.trim().toLowerCase();
  const lines = captureBody(source).split(/\r\n|\n/);
  const first = lines.findIndex((line) => line.trim());
  if (first >= 0 && same(lines[first])) lines.splice(0, first + 1);
  return plainSnippet(lines.join("\n"), 180);
}

export type DayGroup<T> = { day: "today" | "yesterday" | "week" | "earlier" | "undated"; items: T[] };

/** The local day of a `created` value: a date as it stands, a time in this time zone. */
function localDay(created: string): Date | null {
  const date = created.match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
  if (!date) return null;
  const day = date[4] ? new Date(created.replace(" ", "T")) : new Date(+date[1], +date[2] - 1, +date[3]);
  return Number.isNaN(day.getTime()) ? null : new Date(day.getFullYear(), day.getMonth(), day.getDate());
}

/** Items by when they were captured, in the order given; empty groups are left out. */
export function byDay<T extends { created: string }>(items: readonly T[], now: Date): DayGroup<T>[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const groups: DayGroup<T>[] = (["today", "yesterday", "week", "earlier", "undated"] as const).map((day) => ({ day, items: [] }));
  for (const item of items) {
    const day = localDay(item.created);
    const age = day ? Math.round((today.getTime() - day.getTime()) / 86_400_000) : null;
    groups[age === null ? 4 : age <= 0 ? 0 : age === 1 ? 1 : age < 7 ? 2 : 3].items.push(item);
  }
  return groups.filter((group) => group.items.length > 0);
}

/** A time of day for today's and yesterday's captures, else the date; "" when there is nothing to say. */
export function capturedWhen(created: string, group: DayGroup<unknown>["day"]): string {
  const day = localDay(created);
  if (!day) return "";
  if (group === "today" || group === "yesterday") {
    return /^\d{4}-\d{2}-\d{2}[T ]\d/.test(created)
      ? clockTime(new Date(created.replace(" ", "T"))) : "";
  }
  const date = todayString(day);
  return group === "week" ? weekday(date) : shortDate(date);
}
