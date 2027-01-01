// The slash menu's model: items, their order, filtering, and the exact Markdown
// each one inserts. No React here, so `node --experimental-strip-types`
// runs the unit tests directly, like edit-map.ts.

import { t } from "./i18n.ts";
import { phoneNative } from "./phone-native.ts";
import { shownName } from "./note-names.ts";
import { VARIABLES, exampleOf, tokensFor, variablesFor, type Sample } from "./template-variables.ts";

export type SlashGroup = "Variables" | "Text" | "Lists" | "Blocks" | "Dates" | "Templates" | "Agents";

export type SlashItem = {
  id: string;
  label: string;
  group: SlashGroup;
  /** An icon token from icons.tsx; the model itself stays renderer-free. */
  icon: string;
  description: string;
  keywords: string[];
  /** The Markdown written when the item is chosen (code takes a language). */
  insert: string;
  /** Offered only once something of its name is typed. */
  named?: boolean;
  /** What a variable gives now, shown beside it. */
  example?: string;
};

export const SLASH_GROUPS: SlashGroup[] = ["Variables", "Text", "Lists", "Blocks", "Dates", "Templates", "Agents"];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Declaration order is the menu order: by group, then top to bottom in it.
export const SLASH_ITEMS: SlashItem[] = [
  { id: "h1", label: "Heading 1", group: "Text", icon: "type",
    description: "A top-level section heading", keywords: ["heading", "title", "h1"], insert: "# " },
  { id: "h2", label: "Heading 2", group: "Text", icon: "type",
    description: "A second-level section heading", keywords: ["heading", "h2"], insert: "## " },
  { id: "h3", label: "Heading 3", group: "Text", icon: "type",
    description: "A third-level section heading", keywords: ["heading", "h3"], insert: "### " },
  { id: "h4", label: "Heading 4", group: "Text", icon: "type",
    description: "A fourth-level section heading", keywords: ["heading", "h4"], insert: "#### " },
  { id: "quote", label: "Quote", group: "Text", icon: "panel",
    description: "Set a line apart as a quotation", keywords: ["blockquote", "cite"], insert: "> " },
  { id: "divider", label: "Divider", group: "Text", icon: "dots",
    description: "A rule between sections", keywords: ["rule", "separator", "hr"], insert: "---" },
  { id: "bulleted", label: "Bulleted list", group: "Lists", icon: "list",
    description: "An unordered list item", keywords: ["bullet", "ul", "unordered"], insert: "- " },
  { id: "numbered", label: "Numbered list", group: "Lists", icon: "list",
    description: "An ordered list item", keywords: ["ordered", "ol", "number"], insert: "1. " },
  { id: "task", label: "Task", group: "Lists", icon: "tasks",
    description: "A task with a date, a priority and a repeat", keywords: ["todo", "done", "new", "create"], insert: "" },
  { id: "task-list", label: "Task list", group: "Lists", icon: "tasks",
    description: "Open tasks from a note, a folder, a tag or everywhere", keywords: ["tasks", "todo", "project", "overview", "query", "due"], insert: "" },
  { id: "checkbox", label: "Checkbox", group: "Lists", icon: "checkbox",
    description: "A plain checkbox in this note", keywords: ["check", "tick", "todo"], insert: "- [ ] " },
  { id: "callout", label: "Callout", group: "Blocks", icon: "info",
    description: "A framed note, tip or warning", keywords: ["note", "tip", "warning", "info", "box"],
    insert: "> [!note]\n>" },
  { id: "code", label: "Code block", group: "Blocks", icon: "code",
    description: "Fenced code with a language", keywords: ["fence", "snippet", "programming"],
    insert: "```\n\n```" },
  { id: "table", label: "Table", group: "Blocks", icon: "table",
    description: "A three-column, two-row table", keywords: ["grid", "columns"],
    insert: "|  |  |  |\n| --- | --- | --- |\n|  |  |  |" },
  { id: "mermaid", label: "Mermaid block", group: "Blocks", icon: "graph",
    description: "A diagram drawn from Mermaid text", keywords: ["diagram", "flowchart"],
    insert: "```mermaid\nflowchart TD\n  A[Start] --> B[Finish]\n```" },
  { id: "math", label: "Math block", group: "Blocks", icon: "spark",
    description: "A display equation", keywords: ["formula", "latex", "equation"], insert: "$$\n$$" },
  { id: "symbol", label: "Symbol…", group: "Blocks", icon: "type",
    description: "An arrow, a unit, a Greek letter, found by its name", keywords: ["character", "sign", "arrow", "degree", "greek", "currency", "special"], insert: "" },
  { id: "drawing", label: "Excalidraw drawing", group: "Blocks", icon: "drawing",
    description: "A new drawing in the configured folder", keywords: ["excalidraw", "sketch", "diagram"], insert: "" },
  { id: "canvas", label: "Canvas", group: "Blocks", icon: "canvas",
    description: "A new JSON Canvas whiteboard", keywords: ["canvas", "whiteboard", "board"], insert: "" },
  { id: "base", label: "Base", group: "Blocks", icon: "table",
    description: "Embed a base, or create a new one", keywords: ["bases", "db", "view", "query", "embed"], insert: "" },
  { id: "upload", label: t("slash.upload", "Upload file"), group: "Blocks", icon: "upload",
    description: t("slash.uploadHint", "Choose files from this device"), keywords: ["file", "picture", "video", "audio", "pdf"], insert: "" },
  { id: "record", label: t("slash.record", "Record audio"), group: "Blocks", icon: "microphone",
    description: t("slash.recordHint", "Use the microphone; you can go on writing"), keywords: ["microphone", "voice", "memo", "sound", "speak"], insert: "" },
  { id: "today", label: "Today", group: "Dates", icon: "calendar",
    description: "A link to today's date", keywords: ["date", "now"], insert: "" },
  { id: "tomorrow", label: "Tomorrow", group: "Dates", icon: "calendar",
    description: "A link to tomorrow's date", keywords: ["date"], insert: "" },
  ...[1, 2, 3, 4, 5, 6, 0].map((day): SlashItem => ({ id: WEEKDAYS[day].toLowerCase(), label: WEEKDAYS[day], group: "Dates", icon: "calendar",
    description: `A link to the next ${WEEKDAYS[day]}`, keywords: ["weekday"], insert: "", named: true })),
  { id: "date", label: "Date…", group: "Dates", icon: "calendar",
    description: "A link to a date you choose", keywords: ["day", "calendar", "pick"], insert: "" },
  { id: "template", label: "Insert template", group: "Templates", icon: "file",
    description: "Choose a vault template to insert here", keywords: ["template", "snippet", "boilerplate"], insert: "" },
];

/** Common languages for the code picker, in a stable order. */
export const CODE_LANGUAGES: string[] = [
  "javascript", "typescript", "python", "rust", "go", "java", "c", "cpp", "csharp",
  "ruby", "php", "swift", "kotlin", "sql", "html", "css", "json", "yaml", "markdown",
  "bash", "shell", "powershell", "plaintext", "tex",
];

/** Insert commands that create a file or open a file-creating dialog. */
export const CARD_WRITE_ITEMS = new Set(["upload", "photo", "record", "base", "template", "drawing", "canvas", "task"]);

let agentItems: SlashItem[] = [];
export const ADD_AGENT = "agent-add";

/** The vault's agents, offered by name. Returns whether anything changed. Without any, the menu says nothing about them. */
export function setAgentItems(agents: readonly { name: string; label: string; place: string }[], own: readonly { handle: string; name: string }[] = []): boolean {
  const next: SlashItem[] = own.map(({ handle, name }) => ({ id: `agent:${handle}`, group: "Agents" as const, icon: "spark",
    label: handle, description: t("agents.inApp", "{name}, your AI in Frostflake", { name }), keywords: ["agent", "ai", name], insert: `/${handle} ` }));
  next.push(...agents.map(({ name, label, place }) => ({ id: `agent:${name}`, group: "Agents" as const, icon: "chat",
    label: name, description: [label, place].filter(Boolean).join(", ") || "Agent", keywords: ["agent", label], insert: `/${name} ` })));
  if (next.length) next.push({ id: ADD_AGENT, group: "Agents", icon: "plus", label: "Add an agent…",
    description: "A program that takes work from your notes", keywords: ["agent"], insert: "" });
  if (JSON.stringify(next) === JSON.stringify(agentItems)) return false;
  agentItems = next;
  return true;
}

/** The variables a template can take, with an example of each. */
const variableItems = (sample: Sample): SlashItem[] => variablesFor("text").map((variable) => {
  const insert = tokensFor(variable, "text")[0];
  return { id: `variable:${variable.id}`, label: variable.label, group: "Variables", icon: variable.icon, insert, example: exampleOf(insert, sample),
    description: t("variables.hint", "Filled in when the template is used"), keywords: ["variable", ...variable.words] };
});

/** Items whose label, id or keywords contain the filter, in menu order. In a canvas card the file-creating entries are absent. */
export function filterItems(query: string, allowWrites = true, variables?: Sample): SlashItem[] {
  const q = query.trim().toLowerCase();
  const items = [...(variables ? variableItems(variables) : []), ...allowWrites ? [...SLASH_ITEMS, ...agentItems] : SLASH_ITEMS.filter((item) => !CARD_WRITE_ITEMS.has(item.id))];
  if (allowWrites && (phoneNative() || (typeof matchMedia === "function" && matchMedia("(max-width: 760px), (pointer: coarse)").matches))) {
    items.splice(items.findIndex((item) => item.id === "upload") + 1, 0, {
      id: "photo", label: t("slash.photo", "Take photo"), group: "Blocks", icon: "camera",
      description: t("slash.photoHint", "Use the camera"), keywords: ["camera"], insert: "",
    });
  }
  if (q === "") return items.filter((item) => !item.named);
  return items.filter((item) => [item.label, item.id, ...item.keywords]
    .some((value) => value.toLowerCase().includes(q)));
}

/** Languages containing the filter, in picker order. */
export function filterLanguages(query: string): string[] {
  const q = query.trim().toLowerCase();
  const own = languageName(query);
  const found = CODE_LANGUAGES.filter((language) => language.includes(q));
  return own && !found.includes(own.toLowerCase()) ? [...found, own] : found;
}

/** A name somebody typed, as the first line of a code block can hold it: one word, without what would end it. */
export function languageName(typed: string): string {
  return typed.trim().replace(/[`{}~]/g, "").trim().replace(/\s+/g, "-").slice(0, 60);
}

/** A code block's Markdown with another language on its first line; what else stands there stays. */
export function withLanguage(raw: string, language: string): string {
  return raw.replace(/^( {0,3}(?:`{3,}|~{3,}))([ \t]*)([^\s{]*)/, (_all, fence: string, gap: string) => fence + (language ? gap : "") + language);
}

/** The day a date item means, as `YYYY-MM-DD`; a weekday is always the next one after `today`. */
export function itemDay(id: string, today: Date): string | null {
  const weekday = WEEKDAYS.findIndex((name) => name.toLowerCase() === id);
  const ahead = id === "today" ? 0 : id === "tomorrow" ? 1 : weekday < 0 ? null : (weekday - today.getDay() + 6) % 7 + 1;
  if (ahead === null) return null;
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead);
  return `${String(day.getFullYear()).padStart(4, "0")}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/** What `@` can link to: a note, a drawing, a canvas or an artifact. */
export const isMentionable = (path: string): boolean => /\.(md|canvas|artifact\.html|excalidraw)$/i.test(path) && !/(^|\/)\./.test(path);

/** What `@` can link: templates are shapes for new notes, not notes. */
export const linkable = (paths: readonly string[], templates: ReadonlySet<string>): string[] =>
  paths.filter((path) => isMentionable(path) && !templates.has(path));

/** Notes and files whose name or folder contains every word typed after `@`. */
export function filterMentions(paths: readonly string[], query: string): string[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return paths.filter((path) => isMentionable(path) && words.every((word) => `${path} ${shownName(path)}`.toLowerCase().includes(word))).slice(0, 30);
}

/** What `@` offers: a new object first, with the typed name, then the notes. `@+` asks for the new object alone. */
export type MentionRow = { path: string } | { path: null; name: string };
export function mentionRows(paths: readonly string[], query: string, canCreate: boolean): MentionRow[] {
  const only = canCreate && query.startsWith("+");
  const fresh: MentionRow[] = canCreate ? [{ path: null, name: (only ? query.slice(1) : query).trim() }] : [];
  return only ? fresh : [...fresh, ...filterMentions(paths, query).map((path) => ({ path }))];
}

/** The row Enter takes at first: a note that was typed for, or else the new object. */
export function firstMention(rows: readonly MentionRow[], query: string): number {
  return query && rows[0]?.path === null && rows.length > 1 ? 1 : 0;
}

/**
 * The Markdown an item writes. A code block puts the chosen language after the
 * backticks; no language gives a plain fence.
 */
export function insertFor(item: SlashItem, language?: string): string {
  if (item.id === "template" || item.id === "base" || item.id === "task" || item.group === "Dates") return "";
  if (item.id !== "code") return item.insert;
  return `\`\`\`${language ?? ""}\n\n\`\`\``;
}

/**
 * The slash being typed in the text before the caret: start of a line or just
 * after whitespace, followed only by filter characters, or by the words of an
 * entry's name with their spaces ("/task list"). `from` is the slash's
 * position in that text, so the caller can replace exactly "/query".
 */
export function slashQuery(before: string): { from: number; query: string } | null {
  const match = /(^|\s)\/([^\s/]*)$/.exec(before);
  if (match) return { from: match.index + match[1].length, query: match[2] };
  const words = /(^|\s)\/([^\s/]+(?: [^\s/]*)+)$/.exec(before);
  const query = words?.[2].toLowerCase();
  return words && [...SLASH_ITEMS, ...VARIABLES].some(({ label }) => label.toLowerCase().startsWith(query!)) ? { from: words.index + words[1].length, query: words[2] } : null;
}

/**
 * The note being asked for just before the caret: `@name` at the start of a
 * word, or `[[name`, which may hold spaces. `closing` counts the `]]` that
 * already stands after the caret and belongs to the same link.
 */
export function linkQuery(before: string, after = ""): { from: number; query: string; closing: number } | null {
  const at = /(^|[\s(])@(\S*)$/.exec(before);
  if (at && !at[2].includes("@")) return { from: at.index + at[1].length, query: at[2], closing: 0 };
  // `![[` is an embed, `[[ -f x ]]` a shell test, and `|` or `#` starts what comes after the name.
  const link = /(^|[^![])\[\[((?!\s)[^[\]|#\n]*)$/.exec(before);
  if (!link) return null;
  const closing = after.startsWith("]]") ? 2 : 0;
  // The caret stands inside a link that is already written.
  if (!closing && /^[^[]*\]\]/.test(after)) return null;
  return { from: link.index + link[1].length, query: link[2], closing };
}

/** Up/Down movement with wrapping; zero length keeps the selection at zero. */
export function moveIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return ((current + delta) % length + length) % length;
}
/** A row of the Base picker: an existing `.base` file, or `null` for "New base". */
export type BaseChoice = { path: string | null; name: string };

/** "New base" first, then the vault's `.base` files whose path contains the filter. */
export function baseChoices(paths: readonly string[], query: string, allowNew = true): BaseChoice[] {
  const q = query.trim().toLowerCase();
  const existing = paths.filter((path) => /\.base$/i.test(path) && path.toLowerCase().includes(q))
    .sort((a, b) => a.localeCompare(b))
    .map((path) => ({ path, name: path.slice(path.lastIndexOf("/") + 1).replace(/\.base$/i, "") }));
  return allowNew ? [{ path: null, name: "New base" }, ...existing] : existing;
}

/** The embed a Base choice writes. */
export function baseEmbed(path: string): string {
  return `![[${path}]]`;
}
