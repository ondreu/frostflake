// A base's cells as text for the clipboard and the fill, and text back as
// values of each property's own kind. Pure, so `node --test` runs it.
import { cellText, isBlank, kindOfValue, type ValueKind } from "./base-model.ts";
import type { Json, PropertyEdit } from "./host";

/**
 * A value as text that reads back as the same value: links keep their brackets, dates their digits.
 * A list is its entries between commas; one that would read back as another list is written as JSON.
 */
export function copyText(value: Json | undefined, kind: ValueKind = "list"): string {
  if (isBlank(value)) return "";
  // One text in a list property is one entry, also with a comma in it.
  if (kind === "list" && typeof value === "string" && value.includes(",")) return copyText([value], kind);
  if (!Array.isArray(value)) return typeof value === "string" ? value : cellText(value);
  const plain = value.map((item) => copyText(item, "text")).join(", ");
  const read = cellValue(kind === "link" || kind === "tags" ? kind : "list", plain);
  // A table cell keeps neither a line break nor the backslash of `\|`.
  if (!/[\r\n]|\\\|/.test(plain) && JSON.stringify(read) === JSON.stringify(value)) return plain;
  return JSON.stringify(value).replaceAll("|", "\\u007c").replace(/^\[\[/, "[ [");
}

/** The list that `copyText` wrote as JSON. `[[` starts a link. */
function listFrom(text: string): Json[] | null {
  if (!/^\[(?!\[)/.test(text)) return null;
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) ? list as Json[] : null;
  } catch { return null; }
}

/** Entries between commas; one inside `[[ ]]` belongs to the link. */
function entries(text: string): string[] {
  return (text.match(/(?:\[\[.*?\]\]|[^,\n])+/g) ?? []).map((item) => item.trim()).filter(Boolean);
}

const YES = /^(true|yes|y|x|1|✓)$/i;
const NO = /^(false|no|n|0)$/i;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayFrom(text: string): string | null {
  const dotted = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/.exec(text);
  const day = dotted ? `${dotted[3]}-${dotted[2].padStart(2, "0")}-${dotted[1].padStart(2, "0")}` : text;
  const time = DAY.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  return time && !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 10) === day ? day : null;
}

/** `text` as a value of this kind; undefined when it is none, and then nothing is written. */
export function cellValue(kind: ValueKind, text: string): Json | undefined {
  const plain = text.trim();
  if (!plain) return null;
  switch (kind) {
    case "number": {
      // Thousands to one person and a decimal to another: better not written than a thousand times off.
      if (/^[-+]?\d{1,3}(,\d{3})+$/.test(plain)) return undefined;
      const number = Number(plain.replace(/[\s\u00a0\u202f]/g, "").replace(",", "."));
      return Number.isFinite(number) ? number : undefined;
    }
    case "checkbox": return YES.test(plain) ? true : NO.test(plain) ? false : undefined;
    case "date": return dayFrom(plain) ?? undefined;
    case "datetime": {
      const at = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2})?(.*))?$/.exec(plain);
      const day = at ? dayFrom(at[1]) : dayFrom(plain);
      return day ? at?.[2] ? `${day}T${at[2]}${at[3] ?? ":00"}${at[4] ?? ""}` : day : undefined;
    }
    case "list": return listFrom(plain) ?? entries(plain);
    case "tags": return listFrom(plain) ?? entries(plain).map((item) => item.replace(/^#/, "")).filter(Boolean);
    case "link": return listFrom(plain) ?? (plain.includes("[[") ? entries(plain).length > 1 ? entries(plain) : plain : `[[${plain}]]`);
    case "file": return undefined;
    default: return text;
  }
}

export type CellEdit = { path: string; key: string; value: Json };

/** The cells of one change by their notes, so that each note is written once. */
export function noteEdits(cells: CellEdit[]): { path: string; edit: PropertyEdit }[] {
  const notes = new Map<string, Map<string, Json>>();
  for (const { path, key, value } of cells) {
    const note = notes.get(path) ?? new Map<string, Json>();
    note.set(key, value);
    notes.set(path, note);
  }
  return [...notes].map(([path, values]) => {
    const set = [...values].filter(([, value]) => !isBlank(value));
    const remove = [...values].filter(([, value]) => isBlank(value)).map(([key]) => key);
    return { path, edit: { ...(set.length ? { set: Object.fromEntries(set) } : {}), ...(remove.length ? { remove } : {}) } };
  });
}

/** Whether a value copied from one property, of the kind `from`, may go to another as it is: not read from its text again. */
export const keepsValue = (value: Json, kind: ValueKind, from?: ValueKind): boolean => {
  const own = kindOfValue(value);
  return own === kind || (own === "list" && (kind === "tags" || kind === "list" || kind === from));
};
