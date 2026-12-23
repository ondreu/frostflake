// What every search surface shows of a page of notes. No React here, so
// node --test covers it.

import type { SearchCriteria, SearchHit, SearchPage } from "./host.ts";
import { fold } from "./switch.ts";

/** The name people know a file by: without its folder and its ending. */
export function noteLabel(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|base|canvas|excalidraw)$/i, "");
}
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

export type HitGroup = {
  /** `some`: no note has every word typed; these have some of them. */
  by: "words" | "meaning" | "some";
  hits: SearchHit[];
};

/**
 * The notes in the order every surface shows them: found by words, then those
 * only their meaning finds. When no note has every word, what is near in
 * meaning is the better answer and comes first.
 */
export function hitGroups(page: Pick<SearchPage, "hits" | "partial"> | null, meaning: readonly SearchHit[]): HitGroup[] {
  const groups: HitGroup[] = [];
  const words = page?.hits ?? [];
  if (page?.partial) {
    const near = new Set(meaning.map(({ path }) => path));
    groups.push({ by: "meaning", hits: [...meaning] }, { by: "some", hits: words.filter(({ path }) => !near.has(path)) });
  } else {
    const found = new Set(words.map(({ path }) => path));
    groups.push({ by: "words", hits: [...words] }, { by: "meaning", hits: meaning.filter(({ path }) => !found.has(path)) });
  }
  return groups.filter(({ hits }) => hits.length > 0);
}

/** Where a click on a note goes: the passage, or the note's beginning when its name or a property matched. */
export function hitPlace(hit: Pick<SearchHit, "place" | "start_byte">): { byte: number } | undefined {
  return hit.place === "text" || hit.place === "heading" ? { byte: hit.start_byte } : undefined;
}

export type TextPart = { text: string; hit: boolean };

/** A passage cut at its marks. `clean` takes out what a note's text holds for the app only; never a marked word. */
export function markedParts(text: string, marks: readonly (readonly [number, number])[], clean: (text: string) => string = (part) => part): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const [from, to] of marks) {
    if (from > at) parts.push({ text: clean(text.slice(at, from)), hit: false });
    parts.push({ text: text.slice(from, to), hit: true });
    at = to;
  }
  if (at < text.length) parts.push({ text: clean(text.slice(at)), hit: false });
  return parts.filter((part) => part.text !== "");
}

/** The typed words without filters such as `#tag` and `key:value`: what is marked in a note's name. */
export function typedWords(query: string): string {
  return query.replace(/(?:^|\s)(?:#\S+|[^\s:]+:(?:"[^"]*"|\S*))/gu, " ").replace(/\s+/g, " ").trim();
}

export type DateChoice = "" | "today" | "week" | "month" | "year" | "own";
export type Filters = {
  type: string; tag: string; folder: string;
  date: DateChoice; from: string; to: string;
  /** Which date is meant. */
  of: "updated" | "created";
};
export const NO_FILTERS: Filters = { type: "", tag: "", folder: "", date: "", from: "", to: "", of: "updated" };

/** The first day of a choice, counted from `today` (YYYY-MM-DD). */
export function dateFrom(choice: DateChoice, today: string): string {
  const day = new Date(`${today}T12:00:00Z`);
  if (choice === "week") day.setUTCDate(day.getUTCDate() - 6);
  if (choice === "month") day.setUTCDate(day.getUTCDate() - 29);
  if (choice === "year") return `${today.slice(0, 4)}-01-01`;
  return day.toISOString().slice(0, 10);
}

/** The filters as a search takes them; null when nothing narrows it. */
export function criteriaOf(filters: Filters, today: string): SearchCriteria | null {
  const criteria: SearchCriteria = {};
  if (filters.type) criteria.noteType = filters.type;
  if (filters.tag) criteria.tags = [filters.tag];
  if (filters.folder) criteria.folder = filters.folder;
  if (filters.date) {
    const from = filters.date === "own" ? filters.from : dateFrom(filters.date, today);
    const to = filters.date === "own" ? filters.to : "";
    if (filters.of === "created") { criteria.createdFrom = from || null; criteria.createdTo = to || null; }
    else { criteria.updatedFrom = from || null; criteria.updatedTo = to || null; }
  }
  return Object.values(criteria).some(Boolean) ? criteria : null;
}

/** "43 MB": sizes of downloads, in the units their servers use. */
export const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;

/** The text cut into parts, the ones that match a typed word marked; accents and case do not matter. */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = [...new Set(fold(query.trim()).split(/\s+/).filter(Boolean))];
  const chars = [...text];
  // Where each folded character came from: folding can drop or add characters.
  let folded = "";
  const from: number[] = [];
  chars.forEach((char, index) => { for (const unit of fold(char)) for (let i = 0; i < unit.length; i += 1) { folded += unit[i]; from.push(index); } });
  const marked = new Array<boolean>(chars.length).fill(false);
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      for (let i = at; i < at + word.length; i += 1) marked[from[i]] = true;
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((char, index) => {
    // A combining accent belongs to the letter before it.
    const hit = /\p{M}/u.test(char) && index > 0 ? marked[index - 1] : marked[index];
    marked[index] = hit;
    const part = parts[parts.length - 1];
    if (part && part.hit === hit) part.text += char;
    else parts.push({ text: char, hit });
  });
  return parts;
}
