// "Create with AI" for Hearth: one request with the user's description and
// this app's card rules. No notes, no tools: the answer is only code, shown
// with made-up data first and run later under the same permissions as any
// card that comes from outside.
import { loadAiKey, noteAiStatus, readAiConfig, readAiKey } from "./ai-config.ts";
import { ARTIFACT_RULES, checkArtifact, DATA_RULES, reportText } from "./ai-artifact-rules.ts";
import { streamChat, type ChatTurn } from "./ai-providers.ts";

export const CARD_RULES = `You write one small card for Hearth, the start page of the notes app Frostflake. Answer with one complete HTML document in a single \`\`\`html block and nothing else.

Rules:
${ARTIFACT_RULES}
${DATA_RULES}
- After <title> add <meta name="description" content="One line">. Use <main id="card" aria-busy="true"> and set aria-busy to "false" when the first content is there. Start with <h2>Title</h2>. Show a short friendly text in a data-ui="empty" element when there is nothing.
- No network unless the user asks for it.
- Reload on document.addEventListener("refresh", load) and after an action.
- Text in the card is in the language of the user's description.`;

/** The HTML in the model's answer, or null. */
export function cardSource(answer: string): string | null {
  const fence = /```(?:html)?[^\n]*\n([\s\S]*?)```/i.exec(answer);
  const html = (fence?.[1] ?? answer).trim();
  if (!/<main\b|<body\b|<div\b/i.test(html) || !/<script\b/i.test(html)) return null;
  return `${html}\n`;
}

/** One card from the description. It is test-run with made-up data, and the model repairs what failed, up to twice, before the user sees it. */
export async function makeCard(turns: ChatTurn[], signal: AbortSignal, onProgress?: (length: number) => void, run?: typeof fetch): Promise<{ source: string; answer: string }> {
  const config = readAiConfig();
  await loadAiKey();
  const history = [...turns];
  for (let attempt = 0; ; attempt++) {
    let answer = "";
    for await (const event of streamChat({ config, key: readAiKey(), system: CARD_RULES, turns: history, tools: [], signal, fetch: run })) {
      if (event.type === "text") { answer += event.delta; onProgress?.(answer.length); }
    }
    noteAiStatus({ answered: Date.now(), problem: undefined }, config);
    const source = cardSource(answer);
    if (!source) throw new Error("The model did not answer with a card. Try again, or describe it in other words.");
    const report = attempt < 2 ? await checkArtifact(source, signal) : null;
    if (!report?.problems.length) return { source, answer };
    history.push({ role: "assistant", text: answer }, { role: "user", text: `A test run of this card found problems. Answer with the whole corrected card.\n${reportText(report)}` });
  }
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
