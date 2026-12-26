// Which files the vault has. A part of the app asks for what it shows: whether
// a file is there, the folders, or the names that fit what is typed. The list
// of a vault with a million files never comes to the window. No React: node
// --test covers it.

import type { NoteHost, PathAsk, PathsFound } from "./host";
import { knownTitles } from "./note-names.ts";

/** Paths in one answer when the question does not say how many, as in the core. */
export const SOME = 2_000;
/** Paths in one answer at most. */
export const MOST = 50_000;

/** Notes, without the drawings that end in `.md` too. */
export const NOTES: PathAsk = { endings: [".md"], without: [".excalidraw.md"] };

/** What a note can show inside it. */
export const EMBEDDED = [".md", ".canvas", ".excalidraw", ".base", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".pdf"];

type Host = Pick<NoteHost, "listPaths" | "findPaths" | "pathsThere">;

const ENDINGS = /(\.excalidraw\.md|\.artifact\.html|\.[^./]*)$/;
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
const below = (folder = "") => { const bare = folder.replace(/^\/+|\/+$/g, ""); return bare && `${bare}/`; };
const wordsOf = (text = "") => text.split(/\s+/).filter(Boolean).map(fold);

/** The core's answer (`pkm-vault-fs/src/paths.rs`) from paths that are here already, in order. */
export function findIn(paths: readonly string[], ask: PathAsk): PathsFound {
  const words = wordsOf(ask.words);
  const names = ask.names && new Set(ask.names.map(fold));
  const folder = below(ask.folder), outside = below(ask.outside);
  const ends = (path: string, all?: readonly string[]) => all?.some((end) => path.toLowerCase().endsWith(end.toLowerCase()));
  const named = (path: string) => [path, path.slice(path.lastIndexOf("/") + 1)].some((name) => names!.has(name)
    || [ENDINGS, /\.[^./]*$/].some((end) => names!.has(name.replace(end, ""))));
  let found = paths.filter((path) => path.startsWith(folder) && !(ask.direct && path.slice(folder.length).includes("/"))
    && !(outside && path.startsWith(outside)) && !(ask.endings?.length && !ends(path, ask.endings)) && !ends(path, ask.without)
    && !(ask.captured && !/(?:^|\/)\d{12}(?: \d+)?(?: \(\d+\))?\.md$/i.test(path))
    && words.every((word) => fold(path).includes(word)) && (!names || named(fold(path))));
  if (ask.folders) {
    const folders = new Set<string>();
    for (const path of found) for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) folders.add(path.slice(0, at));
    found = [...folders].sort();
  }
  const limit = Math.min(ask.limit ?? SOME, MOST);
  const total = found.length;
  if (ask.spread !== undefined && !ask.folders) {
    const step = Math.max(1, Math.floor(total / Math.max(1, limit)));
    found = found.filter((_, index) => index % step === ask.spread! % step);
  }
  return { paths: found.slice(0, limit), total };
}

const born = Date.now().toString(36);
let lists = 0;
/** A name for a list nobody has asked of yet: the vault is looked through for it. */
export const newList = (): string => `${born}-${lists += 1}`;

const shared = new WeakMap<object, { refresh: number; list: string }>();
/** One list for all who ask again when files changed. */
export function listAt(host: object, refresh: number): string {
  const kept = shared.get(host);
  if (kept?.refresh === refresh) return kept.list;
  const list = newList();
  shared.set(host, { refresh, list });
  return list;
}

/** Answers from one look through the vault; `list` says it may be one that was taken before. */
export async function findPaths(host: Host, asks: PathAsk[], list = newList()): Promise<PathsFound[]> {
  if (host.findPaths) return host.findPaths(list, asks);
  const paths = await host.listPaths();
  return asks.map((ask) => findIn(paths, ask));
}

/** The paths of one question: for who looks for names, and not for a list to show. */
export const pathsOf = async (host: Host, ask: PathAsk): Promise<string[]> => (await findPaths(host, [{ limit: MOST, ...ask }]))[0].paths;

/** The files named `name`, `name 2` and so on, for who looks for the first that is free. */
export async function numbered(host: Host, name: string): Promise<string[]> {
  for (let count = 100; ; count *= 10) {
    const paths = await pathsOf(host, { names: Array.from({ length: count }, (_, at) => at ? `${name} ${at + 1}` : name) });
    // While one is not taken, no higher one is needed.
    if (new Set(paths.map((path) => fold(path.slice(path.lastIndexOf("/") + 1)).replace(ENDINGS, ""))).size < count || count >= 10_000) return paths;
  }
}

/** A link to a note by its name; by its whole path when two notes share the name, or nobody can say. */
export async function noteLink(host: Host, path: string): Promise<string> {
  const leaf = (of: string) => of.slice(of.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const named = await pathsOf(host, { endings: [".md"], names: [leaf(path)] }).catch(() => null);
  const only = named && named.filter((other) => leaf(other).toLowerCase() === leaf(path).toLowerCase()).length <= 1;
  return only ? `[[${leaf(path)}]]` : `[[${path.replace(/\.md$/i, "")}|${leaf(path)}]]`;
}

/** Which of these files the vault has. */
export async function pathsThere(host: Host, paths: readonly string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  if (host.pathsThere) return new Set(await host.pathsThere([...new Set(paths)]));
  const all = new Set(await host.listPaths());
  return new Set(paths.filter((path) => all.has(path)));
}
export const isThere = async (host: Host, path: string): Promise<boolean> => (await pathsThere(host, [path])).has(path);

/** The folders that files are in, with the ones above them. */
export const foldersOfVault = (host: Host, ask: PathAsk = {}): Promise<string[]> => pathsOf(host, { ...ask, folders: true });

/** The notes that fit with their title, whose path may not: a capture's file is named by its time. */
export function titled(ask: PathAsk): string[] {
  const words = wordsOf(ask.words);
  if (!words.length) return [];
  const { words: _, ...rest } = ask;
  return findIn(knownTitles().filter(([path, title]) => words.every((word) => fold(`${path} ${title}`).includes(word))).map(([path]) => path), rest).paths;
}

/**
 * The paths a picker offers. A small vault gives all of them at once. In a
 * large one the core looks for the words as they are typed. The caller filters
 * what it gets as it shows it, so what is here may be more than what fits.
 */
export class PathFinder {
  /** Null until the first answer. */
  paths: string[] | null = null;
  /** These are all there are, whatever is typed. */
  all = false;
  /** How many the core found, for what is typed now. */
  total = 0;
  private first: Promise<void> | null = null;
  private typed = "";
  private turn = 0;
  private readonly host: Host;
  private readonly ask: PathAsk;
  private readonly list: string;
  private readonly keep: readonly string[];
  constructor(host: Host, ask: PathAsk, list = newList(), keep: readonly string[] = []) {
    this.host = host;
    this.ask = ask;
    this.list = list;
    this.keep = keep;
  }

  /** True when `paths` are other ones now; false when nothing changed or something else was typed meanwhile. */
  async find(words = ""): Promise<boolean> {
    const typed = words.trim();
    const turn = this.turn += 1;
    const before = this.paths;
    await (this.first ??= this.look("").catch((problem) => { this.first = null; throw problem; }));
    if (turn !== this.turn) return before === null;
    if (!this.all && typed !== this.typed) await this.look(typed, turn);
    return this.paths !== before;
  }

  private async look(typed: string, turn?: number): Promise<void> {
    const ask = typed ? { ...this.ask, words: typed } : this.ask;
    const [[{ paths, total }], there] = await Promise.all([findPaths(this.host, [ask], this.list), pathsThere(this.host, typed ? [] : this.keep)]);
    if (turn !== undefined && turn !== this.turn) return;
    this.typed = typed;
    this.total = total;
    this.all = !typed && total <= paths.length;
    const more = this.all ? [] : typed ? titled(ask) : [...there];
    this.paths = more.length ? [...new Set([...more, ...paths])] : paths;
  }
}
