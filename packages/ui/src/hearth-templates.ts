import type { IconName } from "./icons";
export type HearthTemplateId =
  | "tasks" | "notes" | "quick-capture" | "daily-note" | "selected-note"
  | "pinned-notes" | "habit" | "habit-csv" | "upcoming" | "resurface"
  | "month" | "list" | "timer" | "clock"
  | "snowflake" | "valley" | "constellation" | "snow-globe" | "breathe";

export type HearthLibraryTemplate = Readonly<{
  id: HearthTemplateId;
  title: string;
  description: string;
  source: string;
  icon?: IconName;
  profile?: "preact-htm";
}>;

import { habit, habitCsv, readHabitSetup } from "./hearth-habit-template.ts";
import { focusTimer, list, lookBack, month, pinnedNotes, selectedNote, thisWeek, worldClock } from "./hearth-card-sources.ts";

import tasks from "../../../crates/pkm-core/src/hearth_templates/tasks.html?raw";
import notes from "../../../crates/pkm-core/src/hearth_templates/notes.html?raw";
import capture from "../../../crates/pkm-core/src/hearth_templates/quick-capture.html?raw";
import daily from "../../../crates/pkm-core/src/hearth_templates/daily-note.html?raw";

/**
 * Marks of the untouched built-in cards the app shipped before: from before
 * December 22, 2026, and the ones with tasks from before January 2, 2027. A card
 * that still holds one of them shows the current version of the same card. The
 * mark is not a trust check: it only picks a source this app ships, in memory,
 * and the saved file is never rewritten.
 */
const EARLIER: Record<string, readonly number[]> = {
  tasks: [6862722329806372, 3006351729759382],
  notes: [2675571665235404, 209849021809601],
  "quick-capture": [2291785496618071, 8283320190655708],
  "daily-note": [7655342819776058],
  "selected-note": [247724658159498],
  "pinned-notes": [6396665696860667],
  habit: [5459452699424890],
  "habit-csv": [2843756983542887],
  upcoming: [2769184988645899, 7229949939323770],
  resurface: [1345987234347285],
  month: [2661482459412935],
  list: [2150185453294521],
};

function mark(text: string): number {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** Is this an untouched earlier version of the built-in card? */
export function isLegacyHearthSeed(id: string | undefined, source: string): boolean {
  if (!id || !Object.hasOwn(EARLIER, id)) return false;
  const actual = hearthSourceWithoutState(source);
  return actual !== null && EARLIER[id].includes(mark(actual));
}

/** The current source for an untouched earlier built-in card; every other source stays byte-identical. */
export function normalizeHearthTemplateSource(id: string | undefined, source: string): string {
  return isLegacyHearthSeed(id, source) ? getHearthTemplate(id)!.source : source;
}

export const HEARTH_TEMPLATES: readonly HearthLibraryTemplate[] = [
  { id: "tasks", title: "Tasks", icon: "tasks", description: "What is due, from every note. Tick it off here.", source: tasks },
  { id: "daily-note", title: "Daily note", icon: "calendar", description: "Today at a glance, with a line to add to it.", source: daily },
  { id: "quick-capture", title: "Quick capture", icon: "inbox", description: "Write a thought and send it to Inbox.", source: capture },
  { id: "notes", title: "Notes", icon: "history", description: "The notes you opened last or open most.", source: notes },
  { id: "upcoming", title: "This week", icon: "board", description: "Seven days with their tasks and daily notes.", source: thisWeek },
  { id: "month", title: "Month", icon: "calendar", description: "A calendar that marks daily notes and due tasks.", source: month },
  { id: "list", title: "List", icon: "list", description: "The checkboxes of one note you choose. Tick them off or add more.", source: list },
  { id: "habit", title: "Habits", icon: "check", description: "Tick a few habits each day and keep the streak.", source: habit },
  { id: "pinned-notes", title: "Pinned notes", icon: "pin", description: "Your pinned notes, in your order.", source: pinnedNotes },
  { id: "selected-note", title: "Note", icon: "file", description: "The first lines of one note you choose.", source: selectedNote },
  { id: "resurface", title: "Look back", icon: "refresh", description: "A note from a year, month or week ago, or an older one.", source: lookBack },
  { id: "timer", title: "Focus timer", icon: "hourglass", description: "25 minutes of work, 5 minutes of break. It makes no sound.", source: focusTimer },
  { id: "clock", title: "Clock", icon: "clock", description: "The time, the week and up to three other cities.", source: worldClock },
];

/** Cards that are pictures first. Their sources are a file of their own, loaded by `loadHearthTemplate`. */
export const SHOWCASE_TEMPLATES: readonly Omit<HearthLibraryTemplate, "source">[] = [
  { id: "snowflake", title: "Snowflake", icon: "spark", description: "Each day grows its own crystal from the tasks you finish." },
  { id: "valley", title: "Valley", icon: "image", description: "A winter village. Every lit window is a task for today." },
  { id: "constellation", title: "Constellation", icon: "graph", description: "Your recent and pinned notes as stars, joined by their links." },
  { id: "snow-globe", title: "Snow globe", icon: "refresh", description: "Shake it and an old note turns up in the snow." },
  { id: "breathe", title: "Breathe", icon: "clock", description: "One calm minute: a slow flower to breathe with." },
];
const showcase = new Map<string, HearthLibraryTemplate>();
/** Whether the card's source is another file that is not here yet. */
export const isLateTemplate = (id: string | undefined): boolean => !showcase.has(id ?? "") && SHOWCASE_TEMPLATES.some((template) => template.id === id);
/** Makes `getHearthTemplate` and the trust check know a showcase card. Other cards are always known. */
export async function loadHearthTemplate(id: string | undefined): Promise<HearthLibraryTemplate | undefined> {
  if (isLateTemplate(id)) {
    const { SHOWCASE_SOURCES } = await import("./hearth-showcase-sources.ts");
    for (const template of SHOWCASE_TEMPLATES) showcase.set(template.id, { ...template, source: SHOWCASE_SOURCES[template.id]! });
  }
  return getHearthTemplate(id);
}

/** The Habits card whose ticks live in a table file; the Habits setup offers it. */
const HABIT_FILE: HearthLibraryTemplate = { ...HEARTH_TEMPLATES.find(({ id }) => id === "habit")!, id: "habit-csv", source: habitCsv };

export function getHearthTemplate(id: string | undefined): HearthLibraryTemplate | undefined {
  return id === HABIT_FILE.id ? HABIT_FILE : HEARTH_TEMPLATES.find((template) => template.id === id) ?? showcase.get(id ?? "");
}

const STATE_OPEN = '<script type="application/json" data-frostflake-state="ndjson">';
const STATE_CLOSE = "</script>";

/** Remove only the canonical NDJSON body, preserving every other source byte. */
export function hearthSourceWithoutState(source: string): string | null {
  let offset = 0;
  let bodyStart: number | null = null;
  let bodyEnd: number | null = null;
  for (const line of source.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const tag = (offset === 0 ? line.replace(/^\uFEFF/, "") : line).trim();
    if (tag === STATE_OPEN) {
      if (bodyStart !== null) return null;
      bodyStart = offset + line.length;
    } else if (tag === STATE_CLOSE && bodyStart !== null) {
      if (bodyEnd !== null) return null;
      bodyEnd = offset;
    }
    offset += line.length;
  }
  if (bodyStart === null && bodyEnd === null) return source;
  if (bodyStart === null || bodyEnd === null || bodyEnd < bodyStart) return null;
  if (source.slice(bodyStart, bodyEnd).toLowerCase().includes("</script")) return null;
  return source.slice(0, bodyStart) + source.slice(bodyEnd);
}

/** Compare all code and markup, excluding only the host-managed state body. */
export function isTrustedHearthTemplate(id: string | undefined, source: string): boolean {
  const template = getHearthTemplate(id);
  if (!template) return false;
  if (id === "habit" || id === "habit-csv") {
    if (readHabitSetup(source)?.target === (id === "habit" ? "daily" : "csv")) return true;
  }
  const actual = hearthSourceWithoutState(source);
  const expected = hearthSourceWithoutState(template.source);
  return actual !== null && expected !== null
    && (actual === expected || isLegacyHearthSeed(id, source));
}