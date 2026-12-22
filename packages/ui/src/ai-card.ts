// "Create with AI" for Hearth: one request with the user's description and
// this app's card rules. No notes, no tools: the answer is only code, shown
// with made-up data first and run later under the same permissions as any
// card that comes from outside.
import { loadAiKey, noteAiStatus, readAiConfig, readAiKey } from "./ai-config.ts";
import { streamChat, type ChatTurn } from "./ai-providers.ts";

export const CARD_RULES = `You write one small card for Hearth, the start page of the notes app Frostflake. Answer with one complete HTML document in a single \`\`\`html block and nothing else.

Rules:
- Start with <!doctype html><meta charset="utf-8"><title>Short title</title><meta name="description" content="One line"> then <main id="card" aria-busy="true">…</main> then one <script>. No external files, no src, no import, no iframe, no <style>, no network unless the user asks for it.
- The script runs in a small sandbox with a minimal DOM: document.getElementById, document.createElement, setAttribute, removeAttribute, textContent, appendChild, addEventListener ("click", "input", "submit"). No innerHTML, no window, no timers longer than needed, no canvas, no SVG.
- Build rows with createElement and data-ui parts, which the app styles: list, row, stack, title, meta, lead, empty, actions, chips, chip (button, with aria-pressed), check (button, round tick), link (button), primary (button), field (input or textarea with an id), big, nav, week, day, habit, streak, entry, date, dot, tick, note (button), spacer. data-tone may be done, due, late, on or today.
- Inline style may use only: color, background-color, border-color, border-radius, border-style, border-width, display, font-size, font-weight, gap, grid-template-columns, height, line-height, margin, max-height, max-width, min-height, min-width, opacity, padding, text-align, vertical-align, white-space, width. Use currentColor, never fixed colors.
- Start with <h2>Title</h2>. When the first content is there set aria-busy to "false" on #card. Show a short friendly text in a data-ui="empty" element when there is nothing.
- Read data only with these functions; each returns a promise and the user is asked before the first use:
  frostflake.query.tasks({ query }) -> [{ token, text, status: "open"|"done"|…, due: "YYYY-MM-DD"|null, priority, note: { token, title } }]; query lines such as "not done", "due before 2026-01-31", "due on or before today", "due after today", "sort by due asc", joined with \\n
  frostflake.query.recentNotes() / pinnedNotes() / frequentNotes() -> [{ token, title }]
  frostflake.query.search({ text }) -> [{ token, title, excerpt }]
  frostflake.query.dailyNote() -> { exists, day, token, title, preview }
  frostflake.query.dailyNotes({ from, to }) -> [{ day, token }] with YYYY-MM-DD days
  frostflake.query.notePreview({ token }) -> { title, text }
  frostflake.query.base({ name, view }) -> { columns: [{ id, name }], rows: [{ name, cells }] }
- Change data only from a click or submit handler: frostflake.action.toggleTask({ token }), openNote({ token }), openDaily(), openTasks(), appendDaily({ line }), captureInbox({ text }).
- Keep the user's own small data of the card with frostflake.state.get() -> [records], frostflake.state.append(record). 
- Wrap calls in try/catch and show the error text in the card. Reload on document.addEventListener("refresh", load) and after an action.
- Text in the card is in the language of the user's description.`;

/** The HTML in the model's answer, or null. */
export function cardSource(answer: string): string | null {
  const fence = /```(?:html)?[^\n]*\n([\s\S]*?)```/i.exec(answer);
  const html = (fence?.[1] ?? answer).trim();
  if (!/<main\b|<body\b|<div\b/i.test(html) || !/<script\b/i.test(html)) return null;
  return `${html}\n`;
}

export async function makeCard(turns: ChatTurn[], signal: AbortSignal, onProgress?: (length: number) => void, run?: typeof fetch): Promise<{ source: string; answer: string }> {
  const config = readAiConfig();
  await loadAiKey();
  let answer = "";
  for await (const event of streamChat({ config, key: readAiKey(), system: CARD_RULES, turns, tools: [], signal, fetch: run })) {
    if (event.type === "text") { answer += event.delta; onProgress?.(answer.length); }
  }
  noteAiStatus({ answered: Date.now(), problem: undefined }, config);
  const source = cardSource(answer);
  if (!source) throw new Error("The model did not answer with a card. Try again, or describe it in other words.");
  return { source, answer };
}

const NOTES = ["Winter trip", "Greenhouse", "Reading list", "Garden plan", "Books"];

function day(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Made-up answers for the preview: it reads nothing of the user's and writes nothing. */
export function previewData() {
  const tasks = [["Book the hut", 1, 0], ["Wax the skis", 2, 0], ["Order larch beams", 4, 1], ["Water the seedlings", 0, 1], ["Return the library books", -1, 2]]
    .map(([text, due, note], index) => ({ token: `t${index}`, text: String(text), status: "open", due: day(Number(due)), priority: null, note: { token: `n${note}`, title: NOTES[Number(note)] } }));
  const notes = NOTES.map((title, index) => ({ token: `n${index}`, title }));
  let records: Record<string, unknown>[] = [];
  return async ({ method, args }: { method: string; args: unknown[] }): Promise<unknown> => {
    const input = (args[0] ?? {}) as Record<string, any>;
    switch (method) {
      case "host.can-write": return true;
      case "state.get": return { records, revision: "preview" };
      case "state.append": { const record = { id: `r${records.length}`, ts: new Date().toISOString(), ...input }; records = [...records, record]; return { ...record, revision: "preview" }; }
      case "state.replace": records = Array.isArray(args[0]) ? args[0] as typeof records : []; return { records, revision: "preview" };
      case "query.tasks": return tasks.filter((task) => /(^|\n)done/.test(String(input.query ?? "")) ? task.status === "done" : !/not done/.test(String(input.query ?? "")) || task.status !== "done");
      case "query.search": return notes.slice(0, 3).map((note) => ({ ...note, excerpt: "A made-up line of the note." }));
      case "query.recent-notes": case "query.pinned-notes": case "query.frequent-notes": return notes;
      case "query.selected-note": return notes[0];
      case "query.daily-note": return { exists: true, day: day(0), token: "n0", title: day(0), preview: "A made-up daily note." };
      case "query.daily-notes": return [-2, -1, 0].map((offset) => ({ day: day(offset), token: `d${offset}`, title: day(offset) }));
      case "query.note-preview": return { title: NOTES[0], text: "The first lines of a made-up note." };
      case "query.resurface-note": return { token: "n2", title: NOTES[2], reason: null, total: 1 };
      case "query.frontmatter": return { status: "active" };
      case "query.base": return { columns: [{ id: "name", name: "Name" }, { id: "status", name: "Status" }], rows: NOTES.slice(0, 3).map((name) => ({ name, cells: [name, "active"] })) };
      case "query.daily-properties": case "query.csv-rows": return [];
      case "action.toggle-task": { const task = tasks.find((item) => item.token === input.token); if (task) task.status = task.status === "done" ? "open" : "done"; return { changed: true }; }
      case "network.get": throw new Error("The preview has no internet access.");
      default: if (method.startsWith("action.")) return { opened: true, added: true, captured: true, created: true }; throw new Error("Not available in the preview.");
    }
  };
}

/** What the card's code will ask for, in plain words, from the calls found in it. */
export function cardAsks(source: string): { icon: "tasks" | "file" | "calendar" | "check" | "plus" | "link" | "search"; text: string }[] {
  const calls = new Set([...source.matchAll(/frostflake\s*\.\s*(query|action|network)\s*\.\s*([a-zA-Z]+)/g)].map((match) => match[2]));
  const asks: ReturnType<typeof cardAsks> = [];
  const add = (names: string[], icon: ReturnType<typeof cardAsks>[number]["icon"], text: string) => { if (names.some((name) => calls.has(name))) asks.push({ icon, text }); };
  add(["tasks"], "tasks", "Read your tasks");
  add(["search"], "search", "Search your notes");
  add(["recentNotes", "frequentNotes", "pinnedNotes", "selectedNote"], "file", "See the names of recent, pinned or often used notes");
  add(["notePreview", "resurfaceNote", "frontmatter"], "file", "Read the first lines or properties of notes");
  add(["base"], "file", "Read one of your bases");
  add(["dailyNote", "dailyNotes", "dailyProperties"], "calendar", "Read your daily notes");
  add(["csvRows"], "file", "Read rows of a table file");
  add(["toggleTask"], "check", "Complete a task when you press it, with Undo");
  add(["appendDaily", "createDaily", "captureInbox", "createFromTemplate", "setDailyProperty", "upsertCsvRow"], "plus", "Add text or a note when you press a button");
  add(["openNote", "openDaily", "openTasks"], "file", "Open notes when you press them");
  const hosts = [...new Set([...source.matchAll(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/gi)].map((match) => match[1].toLowerCase()))];
  if (calls.has("get") || hosts.length) asks.push({ icon: "link", text: hosts.length ? `Reach the internet: ${hosts.join(", ")}` : "Reach the internet" });
  // `frostflake.request("…")` or an unusual spelling: named, not hidden.
  if (/frostflake\s*(\[|\.\s*request)/.test(source)) asks.push({ icon: "link", text: "Something this preview cannot name. Look at the code first." });
  return asks;
}
