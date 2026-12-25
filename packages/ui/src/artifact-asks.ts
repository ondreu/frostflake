// What an artifact's code asks for, read from the calls in it. The sandbox
// still checks every call when it is made; this list is for telling the user
// beforehand, and for noticing that a changed page asks for more than before.

const CALL = /frostflake\s*\??\.\s*(query|action|network)\s*\??\.\s*([a-zA-Z]+)/g;
/** Any other way to reach the functions (`frostflake.request("…")`, a copy, square brackets) is named, not hidden. */
const OTHER = /(?<![\w/-]|typeof )frostflake\b(?!\s*\??\.\s*(?:(?:query|action|network)\s*\??\.\s*[a-zA-Z]|state\b|host\b))/;
const UNKNOWN = "unknown";
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Such as "query.tasks", "action.open-note", "network:example.com", in the order of the code. */
export function artifactAsks(source: string): string[] {
  const asks = new Set<string>();
  let network = false;
  for (const [, type, name] of source.matchAll(CALL)) {
    if (type === "network") network = true; else asks.add(`${type}.${kebab(name)}`);
  }
  if (/data-open-note|dataset\s*\.\s*openNote/.test(source)) asks.add("action.open-note");
  const other = OTHER.test(source);
  if (network || other) {
    const hosts = [...source.matchAll(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/gi)].map((match) => match[1].toLowerCase())
      // Drawings name their format with an address; nothing is loaded from it.
      .filter((host) => host !== "www.w3.org");
    for (const host of hosts) asks.add(`network:${host}`);
    if (network && !hosts.length) asks.add("network");
  }
  if (other) asks.add(UNKNOWN);
  return [...asks];
}

export type AskIcon = "tasks" | "file" | "calendar" | "check" | "plus" | "link" | "search";
const WORDS: [names: string[], icon: AskIcon, text: string][] = [
  [["query.tasks", "query.due-days"], "tasks", "Read your tasks"],
  [["query.search"], "search", "Search your notes"],
  [["query.recent-notes", "query.frequent-notes", "query.pinned-notes", "query.selected-note"], "file", "See the names of recent, pinned or often used notes"],
  [["query.note-preview", "query.resurface-note", "query.frontmatter"], "file", "Read the first lines or properties of notes"],
  [["query.checkboxes"], "check", "Read the checkboxes of a note you choose"],
  [["query.base"], "file", "Read one of your bases"],
  [["query.daily-note", "query.daily-notes", "query.daily-properties"], "calendar", "Read your daily notes"],
  [["query.csv-rows"], "file", "Read rows of a table file"],
  [["action.toggle-task"], "check", "Complete a task when you press it, with Undo"],
  [["action.append-daily", "action.append-note", "action.create-daily", "action.capture-inbox", "action.create-from-template", "action.set-daily-property", "action.upsert-csv-row"], "plus", "Add text or a note when you press a button"],
  [["action.open-note", "action.open-daily", "action.open-tasks"], "file", "Open notes when you press them"],
];

/** The list in plain words, for the user. */
export function describeAsks(asks: readonly string[]): { icon: AskIcon; text: string }[] {
  const words = WORDS.filter(([names]) => names.some((name) => asks.includes(name))).map(([, icon, text]) => ({ icon, text }));
  const hosts = asks.filter((ask) => ask.startsWith("network:")).map((ask) => ask.slice("network:".length));
  if (hosts.length || asks.includes("network")) words.push({ icon: "link", text: hosts.length ? `Reach the internet: ${hosts.join(", ")}` : "Reach the internet" });
  const known = new Set(WORDS.flatMap(([names]) => names));
  if (asks.some((ask) => !known.has(ask) && !ask.startsWith("network"))) words.push({ icon: "link", text: "Something this preview cannot name. Look at the code first." });
  return words;
}

/** What the page asks for now and the user has not allowed for it: neither with an earlier version nor on its own. */
export function newAsks(source: string, allowed: readonly string[]): string[] {
  return artifactAsks(source).filter((ask) => !allowed.includes(ask));
}
