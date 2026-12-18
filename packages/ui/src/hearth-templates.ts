
export type HearthTemplateId =
  | "tasks" | "notes" | "quick-capture" | "daily-note" | "selected-note"
  | "pinned-notes" | "habit" | "habit-csv" | "upcoming" | "resurface";

export type HearthLibraryTemplate = Readonly<{
  id: HearthTemplateId;
  title: string;
  description: string;
  source: string;
  profile?: "preact-htm";
}>;

const DATA_SECTION = `\n<script type="application/json" data-frostflake-state="ndjson">\n</script>\n`;
const SCRIPT_HEAD = String.raw`
const $ = id => document.getElementById(id);
const make = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (parent, text, handler, attrs = {}) => {
  const node = make("button", text, attrs);
  parent.appendChild(node);
  if (handler) node.addEventListener("click", handler);
  return node;
};
const line = (parent, text) => parent.appendChild(make("p", text));
const clear = node => { node.textContent = ""; };
const fail = (node, error) => { node.textContent = error && error.message ? error.message : "Unable to load this card."; };
`;

function artifact(markup: string, app: string, state = true): string {
  return `<!doctype html><meta charset="utf-8"><main>${markup}</main><script>${SCRIPT_HEAD}\n${app}</script>${state ? DATA_SECTION : ""}`;
}

import { habit, habitCsv } from "./hearth-habit-template.ts";

import tasksSource from "../../../crates/pkm-core/src/hearth_templates/tasks.html?raw";
import notesSource from "../../../crates/pkm-core/src/hearth_templates/notes.html?raw";
import captureSource from "../../../crates/pkm-core/src/hearth_templates/quick-capture.html?raw";
import dailySource from "../../../crates/pkm-core/src/hearth_templates/daily-note.html?raw";

const tasks = tasksSource;
const notes = notesSource.replace('<label for="source">Notes</label>', '<label for="source">Show</label>');
const capture = captureSource
  .replace('status.textContent = "Saving…";', 'status.textContent = "Waiting for you to allow this…";')
  .replace('catch (error) { fail(status, error); }',
    'catch (error) { if (error && error.message === "Permission denied.") status.textContent = "Not allowed — nothing was saved."; else fail(status, error); }');
const daily = dailySource;

// Vaults created on current main were seeded straight from the raw Rust
// includes, before the copy overrides above existed. Keep that spelling valid
// and upgrade it in memory to the current trusted source so existing vaults
// recover without a manual edit. The NDJSON state body is never rewritten.
const upgradeNotesSeed = (source: string) =>
  source.replace('<label for="source">Notes</label>', '<label for="source">Show</label>');
const upgradeCaptureSeed = (source: string) => source
  .replace('status.textContent = "Saving…";', 'status.textContent = "Waiting for you to allow this…";')
  .replace('catch (error) { fail(status, error); }',
    'catch (error) { if (error && error.message === "Permission denied.") status.textContent = "Not allowed — nothing was saved."; else fail(status, error); }');

const LEGACY_SEEDS: Partial<Record<HearthTemplateId, { raw: string; upgrade: (source: string) => string }>> = {
  notes: { raw: notesSource, upgrade: upgradeNotesSeed },
  "quick-capture": { raw: captureSource, upgrade: upgradeCaptureSeed },
};

function legacySeed(id: string | undefined) {
  return id && Object.hasOwn(LEGACY_SEEDS, id) ? LEGACY_SEEDS[id as HearthTemplateId] : undefined;
}

/** Is this source the raw Rust seed a brand-new vault wrote to disk? */
export function isLegacyHearthSeed(id: string | undefined, source: string): boolean {
  const seed = legacySeed(id);
  if (!seed) return false;
  const actual = hearthSourceWithoutState(source);
  const raw = hearthSourceWithoutState(seed.raw);
  return actual !== null && raw !== null && actual === raw;
}

/** Return the current trusted source for a stored raw seed; leave all other sources byte-identical. */
export function normalizeHearthTemplateSource(id: string | undefined, source: string): string {
  const seed = legacySeed(id);
  return seed && isLegacyHearthSeed(id, source) ? seed.upgrade(source) : source;
}

const selectedNote = artifact(
  `<h2>Selected note</h2><p id="status">Choose a note in the workspace.</p><div id="preview"></div><div id="actions"></div><button id="refresh" type="button">Refresh</button>`,
  String.raw`
const status = $("status"), preview = $("preview"), actions = $("actions");
async function load() {
  clear(preview); clear(actions);
  try {
    const note = await frostflake.query.selectedNote({});
    if (!note) { status.textContent = "Choose a note in the workspace."; return; }
    status.textContent = note.title;
    if (note.preview) line(preview, note.preview);
    button(actions, "Open note", () => frostflake.action.openNote({ token: note.token }));
  } catch (error) { fail(status, error); }
}
$("refresh").addEventListener("click", load);
`, false,
);

const pinned = artifact(
  `<h2>Pinned notes</h2><p id="status">Choose refresh to load pinned notes.</p><div id="rows"></div><button id="refresh" type="button">Load pinned notes</button>`,
  String.raw`
const status = $("status"), rows = $("rows");
async function load() {
  clear(rows); status.textContent = "Loading pins…";
  try {
    const notes = await frostflake.query.pinnedNotes({});
    status.textContent = notes.length ? "" : "No pinned notes.";
    for (const note of notes) button(rows, note.title, () => frostflake.action.openNote({ token: note.token }), { style: "display:block;width:100%;text-align:left;padding:8px" });
  } catch (error) { fail(status, error); }
}
$("refresh").addEventListener("click", load);
`,
);

const upcoming = artifact(
  `<h2>Upcoming dates</h2><p id="status">Choose refresh to scan recent note properties.</p><div id="rows"></div><button id="refresh" type="button">Check dates</button>`,
  String.raw`
const status = $("status"), rows = $("rows");
async function load() {
  clear(rows); status.textContent = "Checking recent notes…";
  try {
    const notes = await frostflake.query.recentNotes({});
    let found = 0;
    for (const note of notes.slice(0, 12)) {
      const properties = await frostflake.query.frontmatter({ token: note.token });
      for (const [key, value] of Object.entries(properties)) {
        if (typeof value === "string" && /date|birthday|due|review/i.test(key)) {
          line(rows, note.title + " · " + key + ": " + value); found++;
        }
      }
    }
    status.textContent = found ? "From recent note properties" : "No upcoming dates found in recent notes.";
  } catch (error) { fail(status, error); }
}
$("refresh").addEventListener("click", load);
`,
);

const resurface = artifact(
  `<h2>Resurface a note</h2><p id="status">Find something to revisit.</p><div id="preview"></div><div id="actions"></div><button id="another" type="button">Show another</button>`,
  String.raw`
const status = $("status"), preview = $("preview"), actions = $("actions");
let lastToken = "";
async function load() {
  clear(preview); clear(actions); status.textContent = "Looking for a note…";
  try {
    const notes = await frostflake.query.recentNotes({});
    const candidates = notes.filter(note => note.token !== lastToken);
    if (!candidates.length) { status.textContent = "No other recent notes to resurface."; return; }
    const note = candidates[Math.floor(Math.random() * candidates.length)];
    lastToken = note.token; status.textContent = note.title;
    const properties = await frostflake.query.frontmatter({ token: note.token });
    const previewText = Object.keys(properties).length ? Object.entries(properties).map(([key, value]) => key + ": " + value).join(" · ") : "A note from your recent notes.";
    line(preview, previewText);
    button(actions, "Open note", () => frostflake.action.openNote({ token: note.token }));
  } catch (error) { fail(status, error); }
}
$("another").addEventListener("click", load);
`,
);

export const HEARTH_TEMPLATES: readonly HearthLibraryTemplate[] = [
  { id: "tasks", title: "Tasks", description: "Open tasks across your vault.", source: tasks },
  { id: "notes", title: "Notes", description: "Open recent notes.", source: notes },
  { id: "quick-capture", title: "Quick capture", description: "Add a thought to Inbox.", source: capture },
  { id: "daily-note", title: "Daily note", description: "Preview and open today’s note.", source: daily },
  { id: "selected-note", title: "Selected note", description: "Preview the note selected in the workspace.", source: selectedNote },
  { id: "pinned-notes", title: "Pinned notes", description: "Open pinned notes.", source: pinned },
  { id: "habit", title: "Habit tracker · Daily notes", description: "Setup choice: keep ticks in daily-note frontmatter, portable to Obsidian and Bases.", source: habit },
  { id: "habit-csv", title: "Habit tracker · CSV file", description: "Setup choice: keep ticks in Attachments/habits.csv (create the file with a date,run:read header first).", source: habitCsv },
  { id: "upcoming", title: "Upcoming dates", description: "Find dates in recent note properties.", source: upcoming },
  { id: "resurface", title: "Resurface a note", description: "Pick a note from your recent activity.", source: resurface },
];

export function getHearthTemplate(id: string | undefined): HearthLibraryTemplate | undefined {
  return HEARTH_TEMPLATES.find((template) => template.id === id);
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
  const actual = hearthSourceWithoutState(source);
  const expected = hearthSourceWithoutState(template.source);
  return actual !== null && expected !== null
    && (actual === expected || isLegacyHearthSeed(id, source));
}