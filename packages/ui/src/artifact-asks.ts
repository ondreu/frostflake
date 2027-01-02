// What an artifact's code asks for, read from the calls in it. The sandbox
// still checks every call when it is made; this list is for telling the user
// beforehand, and for noticing that a changed page asks for more than before.

import { VAULT_CHANGE, VAULT_CHANGE_CALLS, VAULT_READ } from "./artifact-vault-names.ts";
import { t } from "./i18n.ts";

const CALL = /frostflake\s*\??\.\s*(query|action|network)\s*\??\.\s*([a-zA-Z]+)/g;
/** Any other way to reach the functions (`frostflake.request("…")`, a copy, square brackets) is named, not hidden. */
const OTHER = /(?<![\w/-]|typeof )frostflake\b(?!\s*\??\.\s*(?:(?:query|action|network)\s*\??\.\s*[a-zA-Z]|state\b|host\b|vault\b))/;
/** `frostflake.vault.moveTask`, or the whole of it kept under another name. */
const VAULT = /frostflake\s*\??\.\s*vault\b(?:\s*\??\.\s*([a-zA-Z]+))?/g;
const ANY_CHANGE = new RegExp(`\\b(?:${VAULT_CHANGE_CALLS.join("|")})\\b`);
const UNKNOWN = "unknown";
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Such as "query.tasks", "action.open-note", "network:example.com", in the order of the code. */
export function artifactAsks(source: string): string[] {
  const asks = new Set<string>();
  let network = false;
  for (const [, type, name] of source.matchAll(CALL)) {
    if (type === "network") network = true; else asks.add(`${type}.${kebab(name)}`);
  }
  // One of the two: who may change the vault may read it. The page is asked about once, for all it needs.
  const vault = [...source.matchAll(VAULT)].map((match) => match[1] ?? "");
  if (vault.length) {
    const changes = vault.some((name) => (VAULT_CHANGE_CALLS as readonly string[]).includes(name)) || vault.some((name) => !name || !/^(?:on|[a-z]+[A-Z])/.test(name)) && ANY_CHANGE.test(source);
    asks.add(changes ? VAULT_CHANGE : VAULT_READ);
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
  if (other) {
    asks.add(UNKNOWN);
    // `const { vault } = frostflake`: what it does with the vault is still told by the names.
    if (!vault.length && /\bvault\b/.test(source)) asks.add(ANY_CHANGE.test(source) ? VAULT_CHANGE : VAULT_READ);
  }
  return [...asks];
}

export type AskIcon = "tasks" | "file" | "calendar" | "check" | "plus" | "link" | "search";
const WORDS: [names: string[], icon: AskIcon, text: string][] = [
  [[VAULT_CHANGE], "file", "Read and change your vault"],
  [[VAULT_READ], "file", "Read your vault"],
  [["query.tasks", "query.due-days", "query.done-days"], "tasks", "Read your tasks"],
  [["query.search"], "search", "Search your notes"],
  [["query.recent-notes", "query.frequent-notes", "query.pinned-notes", "query.selected-note"], "file", "See the names of recent, pinned or often used notes"],
  [["query.note-preview", "query.resurface-note", "query.frontmatter"], "file", "Read the first lines or properties of notes"],
  [["query.note-links"], "link", "See which of its notes link to each other"],
  [["query.checkboxes"], "check", "Read the checkboxes of a note you choose"],
  [["query.base"], "file", "Read one of your bases"],
  [["query.daily-note", "query.daily-notes", "query.daily-properties"], "calendar", "Read your daily notes"],
  [["query.csv-rows"], "file", "Read rows of a table file"],
  [["action.toggle-task"], "check", "Complete a task when you press it, with Undo"],
  [["action.append-daily", "action.append-note", "action.create-daily", "action.capture-inbox", "action.create-from-template", "action.set-daily-property", "action.upsert-csv-row"], "plus", "Add text or a note when you press a button"],
  [["action.open-note", "action.open-daily", "action.open-tasks"], "file", "Open notes when you press them"],
];

/** Said wherever a page may read the user's notes and also reach the internet; null when it may not do both. */
export function sendsNotes(asks: readonly string[], hosts: readonly string[] = []): string | null {
  if (!asks.some((ask) => ask === VAULT_READ || ask === VAULT_CHANGE || /^(?:vault:)?query[.:]/.test(ask))) return null;
  if (!hosts.length && !asks.includes("network")) return null;
  return t("artifact.sendsNotes", "This page could send your notes to {hosts}.", { hosts: hosts.length ? hosts.join(", ") : t("artifact.anyHost", "any address you allow it") });
}

/** The list in plain words, for the user. */
export function describeAsks(asks: readonly string[]): { icon: AskIcon; text: string }[] {
  const words = WORDS.filter(([names]) => names.some((name) => asks.includes(name))).map(([, icon, text]) => ({ icon, text }));
  const hosts = asks.filter((ask) => ask.startsWith("network:")).map((ask) => ask.slice("network:".length));
  if (hosts.length || asks.includes("network")) words.push({ icon: "link", text: hosts.length ? `Reach the internet: ${hosts.join(", ")}` : "Reach the internet" });
  const leak = sendsNotes(asks, hosts);
  if (leak) words.push({ icon: "link", text: leak });
  const known = new Set(WORDS.flatMap(([names]) => names));
  if (asks.some((ask) => !known.has(ask) && !ask.startsWith("network"))) words.push({ icon: "link", text: "Something this preview cannot name. Look at the code first." });
  return words;
}

/** What the page asks for now and the user has not allowed for it: neither with an earlier version nor on its own. */
export function newAsks(source: string, allowed: readonly string[]): string[] {
  return artifactAsks(source).filter((ask) => !allowed.includes(ask) && !(ask === VAULT_READ && allowed.includes(VAULT_CHANGE)));
}
