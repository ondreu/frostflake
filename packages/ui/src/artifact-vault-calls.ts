// The vault for a page the user allowed to read it, or to read and change it.
// It has the tools the app's AI has: the same reads, and changes planned by
// the same code and written through the same revision-checked host calls.
// Only the answers differ: data instead of text for a model.
import { list, needs, record, resolvePath, str, type ProposedChange } from "./ai-change.ts";
import { checkArguments, proposeWrite, runTool, toolSpec } from "./ai-tools.ts";
import { spliced, taskRows } from "./ai-vault-tools.ts";
import { TEMPLATE_CODE, vaultToolName } from "./artifact-vault-names.ts";
import type { DailySettings, Json, NoteHost, VaultTask } from "./host.ts";
import { addressesIn, codedIn, filledAddresses, hostOf, NO_CLEVER_TEMPLATE, NO_PAGE_TEMPLATE, NO_PLACE, pagesIn, pageWithCode, refusedWrite, withoutPages, wordsOf } from "./artifact-vault-guard.ts";
import { shownName } from "./note-names.ts";
import { allInline, inlineOf, partsOf, textStart, unitsOf } from "./note-parts.ts";
import { tagProperty } from "./note-tags.ts";
import { sliceBytes } from "./units.ts";

const hidden = (path: string) => path.split(/[\\/]/).some((part) => part.startsWith("."));
const page = (path: string) => /\.html?$/i.test(path);

/** Host calls these tools read with, and which of their arguments are paths. */
const READS: Record<string, readonly number[]> = {
  readNote: [0], listFolder: [0], graph: [0], fileInfo: [0], readDrawing: [0], listNoteVersions: [0], listLocalVersions: [0], readNoteVersion: [0], readLocalVersion: [0], planDelete: [0],
  readAttachment: [0], dailyNote: [], listDailyNotes: [], listPaths: [], findPaths: [], pathsThere: [], search: [], tagTree: [], tagNotes: [], noteTimes: [], listTasks: [], findTasks: [], queryTasks: [],
  taskFilter: [], noteTasks: [], newTaskLine: [], planTaskEdit: [], planMoveTask: [], planMoveDone: [], properties: [], planPropertyEdit: [], objectTypes: [], notebookKind: [], vaultRules: [],
  askBase: [], basePage: [], blocks: [], csvBlock: [], sheet: [], sheetFormulas: [], workbookFormulas: [], checkCell: [], tableToCsvBlock: [], planTableEdit: [], planCellEdit: [], planBaseViewEdit: [], listComments: [], planCommentAdd: [],
  planCommentEdit: [], planCommentRemove: [], mermaidModel: [], planMermaidEdit: [], drawingElements: [], planDrawingSave: [], planCanvasChanges: [], listInbox: [], listTemplates: [], listTrash: [],
  listRecentlyDeleted: [], capabilities: [], planFolder: [], previewTypeChange: [0], previewBulkChange: [], planTagRename: [], csvBlockEdit: [], planCsvBlockEdit: [], planSheetEdit: [], planLinks: [],
};
/** Host calls these tools write with. Each checks the revision, or a plan made of them. */
const WRITES: Record<string, readonly number[]> = {
  editNote: [], createNote: [], createObject: [], deleteNote: [], moveNote: [0, 2], addTask: [1], convertTask: [], moveFolder: [], renameFolder: [], undoFolder: [], applyTagRename: [], applyTypeChange: [0], undoTypeChange: [], addTaskNote: [],
  applyBulkChange: [], undoBulkChange: [], createBaseFile: [], createDrawing: [0], importAttachment: [], insertTemplate: [], captureNote: [],
  // These two name a place in the Trash; where the file came from is looked up first.
  restoreFromTrash: [], restoreDeleted: [],
};
/** Writes that make a file, or a line, out of words the page gives. */
const FRESH = new Set(["createNote", "createObject", "addTask", "addTaskNote", "captureNote", "importAttachment", "createDrawing", "createBaseFile"]);
/** Arguments that name something. */
const NAMES = new Set(["new_path", "to", "from", "title", "name", "folder", "type", "map"]);
/** A name that ends so makes template code with what follows it in a link: [[{#heading]]. */
const HALF = /[{<]\s*(?:\.[^./]*)?(?:\/|$)/;
/** Writes named by a few words, which end up in paths, links and properties. */
const SMALL = new Set(["moveNote", "applyTypeChange", "applyBulkChange", "saveTaskFilter"]);
/** Every string in what is given, bytes that are text included. */
function wordsIn(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (value instanceof Uint8Array) return [new TextDecoder().decode(value)];
  return value && typeof value === "object" && depth < 12 ? Object.entries(value).flatMap(([key, item]) => [key, ...wordsIn(item, depth + 1)]) : [];
}
const PATH_KEY = /^(?:path|folder|target|from|to|newPath|new_path|templatePath|template_path|notePath|archivePath)$/;

const closed = (path: string) => Object.assign(new Error(`${path} is in a hidden folder: settings, keys and AI chats are not open to pages.`), { code: "not_found" });

/** The host as a page may use it: no hidden folder, no other page's code, and none of the app's own settings. */
/** The day's note is made from its template, which may be the user's own with a page in it; only one that could come apart is refused. */
async function noSpoiledDaily(host: NoteHost, daily: DailySettings | undefined) {
  if (!daily?.template) return;
  const named = daily.template, found = await host.readNote(named).catch(() => host.readNote(`${named}.md`)).then((note) => note.source, () => "");
  needs(!pageWithCode(found), "The template of the daily note holds a page and template code, so a page cannot make the day's note from it. The user can.");
}
/**
 * Looks at the templates a call may fill in: the named one, else those that may
 * be its type's. None may hold a page, and an address such a template puts
 * together ("https://host/?d={{title}}") would carry what the page gives it, so
 * it needs the user's word like one the page writes itself.
 */
async function checkTemplates(host: NoteHost, name: string, given: Record<string, unknown>, filled: PageRules["filled"]) {
  const named = [given.templatePath, given.template].filter((one): one is string => typeof one === "string" && !!one);
  const plain = name === "createNote" && !named.length;
  // Without a template a note is one of the type Note, and only where there are types.
  if (plain && await host.notebookKind?.().catch(() => null) !== "objects") return;
  const pairsOf = async (source: string) => (await host.properties(source)).properties ?? [];
  const listed = await host.listTemplates?.().catch(() => null);
  const type = name === "createObject" ? str(given.type).toLowerCase() : plain ? "note" : null;
  const kind = (await host.objectTypes?.().catch(() => null))?.types.find((one) => one.name.toLowerCase() === (type ?? "task"));
  const used = new Set(named.length ? [] : [kind?.template, kind?.template_path, kind?.default_template].filter((one): one is string => !!one));
  const paths = new Set([...named, ...used, ...listed?.templates.map((one) => one.path) ?? []]);
  // Two spellings of one name are both kept: "Title" is a property, "title" the note's own.
  const values = name === "createNote" || name === "createObject"
    ? Object.fromEntries([...Object.entries(record(given.properties)).map(([key, value]) => [key, str(value)]), ["title", str(given.title)], ["type", str(given.type)]]) : null;
  for (const path of paths) {
    const source = await host.readNote(path).then((note) => note.source, () => "");
    if (!source) continue;
    const pairs = await pairsOf(source);
    const own = used.has(path) || named.some((one) => path === one || shownName(path) === shownName(one));
    const typed = !named.length && (type === null || shownName(path).toLowerCase() === type || pairs.some(([key, value]) => key === "type" && String(value).toLowerCase().includes(type)));
    if (!own && !typed) continue;
    needs(!pagesIn(source).length, NO_PAGE_TEMPLATE);
    // A task becomes a note by the type Task alone.
    if (!own && type === null && !named.length && kind) continue;
    // What the page leaves out is the template's own value, and the page's words may touch it.
    const usual = [...kind?.properties.map((one) => [one.key, one.default ?? ""] as const) ?? [], ...pairs];
    // Two different values of one name are both kept, so the check refuses rather than picks.
    const all = values && [...Object.entries(values), ...usual.filter(([key]) => !Object.hasOwn(values, key))
      .map(([key, value]) => [key, typeof value === "string" ? value : value == null ? "" : JSON.stringify(value)] as const)];
    const made = filledAddresses(wordsOf(path, source, pairs), all);
    needs(made, NO_CLEVER_TEMPLATE);
    await filled?.(made);
  }
}
/** Asks the user whether the page may write addresses of these hosts. */
export type AllowHosts = (hosts: string[]) => Promise<boolean>;
type PageRules = {
  /** Taking back what a page did puts the user's own words back, whatever they are. */
  undoing?: () => boolean;
  /** Stops a write with a web address the vault does not have and the user does not allow. */
  addresses?: (now: readonly string[], was?: readonly string[]) => Promise<void>;
  /** The same for addresses a template puts together; that the template is the user's own says nothing about them. */
  filled?: (addresses: readonly string[]) => Promise<void>;
  /** Template code that stands in the user's notes. */
  code?: ReadonlySet<string>;
  /** A note was read: its addresses are the user's own. */
  read?: (path: string, source: string) => void;
};
export function pageHost(host: NoteHost, { undoing = () => false, addresses = async () => {}, filled, code, read }: PageRules = {}): NoteHost {
  const pairsOf = async (path: string, source: string) => /\.md$/i.test(path) ? (await host.properties(source)).properties ?? [] : [];
  const written = async (path: string, before: string, after: string) => {
    const why = refusedWrite(path, before, after, code);
    needs(!why, why ?? "");
    await addresses(wordsOf(path, after, await pairsOf(path, after)), wordsOf(path, before, await pairsOf(path, before)));
  };
  /** The words of a new file, before the app puts them into its template. */
  const fresh = async (args: unknown[]) => {
    const words = wordsIn(args);
    const file = words.find((word) => /^[^\n]*\.(?:canvas|base|excalidraw)$/i.test(word));
    for (const word of words) {
      const kind = file && word !== file && (/\.base$/i.test(file) || /^\uFEFF?\s*\{/.test(word)) ? file : "new.md";
      const why = refusedWrite(kind, "", word);
      needs(!why, why ?? "");
      await addresses(wordsOf(kind, word, word));
    }
  };
  const open = (value: unknown, writes: boolean) => {
    if (typeof value !== "string") return;
    if (hidden(value)) throw closed(value);
    needs(!writes || !page(value), `${value} is a page of its own. A page cannot change, move or delete pages; the user can, or the app's AI.`);
  };
  const plans = (value: unknown, writes: boolean, depth = 0): void => {
    if (Array.isArray(value)) { if (depth < 3) for (const item of value) plans(item, writes, depth + 1); return; }
    for (const [key, item] of Object.entries(record(value))) {
      if (PATH_KEY.test(key)) open(item, writes);
      else if (typeof item === "object" && depth < 3) plans(item, writes, depth + 1);
    }
  };
  return new Proxy(host, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof name !== "string") return value;
      const writes = Object.hasOwn(WRITES, name), paths = writes ? WRITES[name] : Object.hasOwn(READS, name) ? READS[name] : null;
      if (!paths) return undefined;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const page = writes && !undoing();
        for (const at of paths) open(args[at], page);
        if (page && (name === "restoreFromTrash" || name === "restoreDeleted")) {
          const from = name === "restoreDeleted" ? args[0] : (await target.listTrash!()).find((entry) => entry.trashPath === args[0])?.originalPath;
          needs(typeof from === "string", "That file is not in the Trash.");
          open(from, true);
        } else if (writes) {
          // A folder may hold pages: it moves whole, and no page inside changes.
          const folder = name === "moveFolder" || name === "renameFolder";
          plans(args, page && !folder);
          if (name === "importAttachment") open(record(args[0]).name, page);
          if (page) {
            if (name === "editNote") {
              const { path, patches } = args[0] as { path: string; patches: { startByte: number; endByte: number; replacement: string }[] };
              const before = (await target.readNote(path)).source;
              await written(path, before, [...patches].sort((a, b) => b.startByte - a.startByte).reduce((source, patch) => spliced(source, patch), before));
            } else if (FRESH.has(name)) await fresh(args);
            else if (SMALL.has(name)) await addresses(wordsIn(args));
            if (name === "insertTemplate") {
              const { path, templatePath } = args[0] as { path: string; templatePath: string };
              const [into, from] = await Promise.all([target.readNote(path), target.readNote(templatePath)]);
              needs(!pagesIn(into.source).length || !TEMPLATE_CODE.test(from.source), "There is a page in this note, so a template with code cannot be put into it by a page. The user can.");
            }
            if (name === "insertTemplate" || name === "createObject" || name === "addTaskNote" || name === "convertTask" || name === "createNote") await checkTemplates(target, name, record(args[0]), filled);
            if (name === "moveNote") {
              // Without a folder set in Obsidian, it is where the templates are.
              const listed = await target.listTemplates?.().catch(() => null), to = str(args[2]);
              const folders = ["Templates", listed?.templates_folder, ...listed?.templates.map((one) => one.path.slice(0, Math.max(0, one.path.lastIndexOf("/")))) ?? []];
              needs(!folders.some((folder) => folder && to.toLowerCase().startsWith(`${folder.toLowerCase()}/`)) || !pagesIn((await target.readNote(str(args[0]))).source).length, NO_PAGE_TEMPLATE);
            }
            if (name === "moveNote") needs(/\.[^./]*$/.exec(str(args[0]))?.[0].toLowerCase() === /\.[^./]*$/.exec(str(args[2]))?.[0].toLowerCase(), "A page cannot change what kind of file this is.");
          }
        }
        const answer = await (value as (...all: unknown[]) => unknown).apply(target, args);
        if (name === "listFolder") return { ...answer as object, entries: (answer as { entries: { path: string }[] }).entries.filter((entry) => !hidden(entry.path)) };
        if (name === "readNote") {
          read?.(str(args[0]), (answer as { source: string }).source);
        }
        if (name === "listTrash") return (answer as { originalPath: string }[]).filter((entry) => !hidden(entry.originalPath));
        if (name === "listRecentlyDeleted") return (answer as { path: string }[]).filter((entry) => !hidden(entry.path));
        if (name === "listPaths") return (answer as string[]).filter((path) => !hidden(path));
        return answer;
      };
    },
  });
}

const isTask = (value: unknown): value is { path: string; text: string; line?: number; revision?: string } => {
  const row = record(value);
  return typeof row.path === "string" && typeof row.text === "string" && "line" in row && "status" in row;
};
/** What a second value alone stands for. */
const SECOND: Record<string, string> = { move_task: "to", complete_task: "done", move_note: "new_path", append_to_note: "text", edit_task: "text", rename_tag: "to", rename_property: "to", move_folder: "to" };
/** Tools whose `path` is of a task, a note or a file that has a revision. */
const FIRST = ["path", "query", "folder", "tag", "type", "title", "text", "name", "from"];

/** The arguments as the tool has them: one object, or a task (a note, a word) and what to do with it. */
export function vaultArguments(name: string, given: unknown[], takes: readonly string[]): { args: Record<string, unknown>; revision?: string } {
  needs(given.length <= 2, `frostflake.vault calls take an object, or a task and an object.`);
  const [first, second] = given;
  const args: Record<string, unknown> = {};
  let revision: string | undefined;
  const task = (value: { path: string; text: string; line?: number; revision?: string }) => {
    Object.assign(args, { path: value.path, task: value.text, ...(typeof value.line === "number" && takes.includes("line") ? { line: value.line } : {}) });
    revision = value.revision;
  };
  const put = (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      const own = takes.includes(key) ? key : key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      if (key === "revision" && !takes.includes(key)) { if (typeof value === "string") revision = value; }
      else if (key === "task" && isTask(value)) task(value);
      else args[takes.includes(own) ? own : key] = value;
    }
  };
  const tasks = takes.includes("task") && takes.includes("path");
  if (tasks && isTask(first)) task(first);
  else if (first !== null && typeof first === "object" && !Array.isArray(first)) {
    const values = first as Record<string, unknown>;
    // A note from a list, with what is to be done to it beside it.
    if (second !== undefined && typeof values.path === "string") { args.path = values.path; if (typeof values.revision === "string") revision = values.revision; }
    else put(values);
  } else if (first !== undefined && first !== null) {
    const key = FIRST.find((one) => takes.includes(one));
    needs(key, `This call takes ${takes.length ? `an object with ${takes.join(", ")}` : "nothing"}.`);
    args[key] = first;
  }
  if (second !== null && typeof second === "object" && !Array.isArray(second)) {
    if (name === "set_properties" && !("set" in second) && !("remove" in second)) args.set = second;
    // One of the vault's projects, as listObjects gives it.
    else if (SECOND[name] === "to" && typeof (second as Record<string, unknown>).path === "string" && !("to" in second)) args.to = (second as { path: string }).path;
    else put(second as Record<string, unknown>);
  } else if (second !== undefined && second !== null) {
    needs(SECOND[name], "The second value has to be an object.");
    args[SECOND[name]] = second;
  }
  // `to` may be a note as it came from a list, too.
  if (record(args.to).path) args.to = record(args.to).path;
  return { args, revision };
}

/** What stands under a note's properties, and the tags written in it. */
async function textOf(host: NoteHost, path: string, source: string): Promise<{ body: string; tags: string[] }> {
  if (!/\.md$/i.test(path)) return { body: source, tags: [] };
  const parts = await partsOf(host, source);
  return { body: sliceBytes(source, textStart(await unitsOf(host, source)), Infinity),
    tags: parts.flatMap(({ unit }) => allInline(inlineOf(unit))).flatMap((node) => node.t === "tag" ? [node.tag] : []) };
}

async function readNote(host: NoteHost, named: unknown) {
  const path = await resolvePath(host, str(named));
  needs(path, `No note matches “${str(named)}”.`);
  const note = await host.readNote(path);
  const pairs = /\.md$/i.test(path) ? (await host.properties(note.source)).properties ?? [] : [];
  const { body, tags } = await textOf(host, path, note.source);
  const filter = await host.taskFilter?.() ?? "#task", marks = filter.replace(/^#/, "").toLowerCase();
  const found = host.noteTasks && /\.md$/i.test(path) ? await host.noteTasks(note.source, path, filter) : [];
  return { path, title: shownName(path), text: body, properties: Object.fromEntries(pairs), tags: [...new Set([...tagProperty(pairs).tags, ...tags])].filter((tag) => tag.toLowerCase() !== marks),
    tasks: await taskRows(host, found.map((task) => ({ ...task, revision: note.revision }) as VaultTask), true), revision: note.revision };
}

export type VaultCalls = {
  read(method: string, args: unknown[]): Promise<unknown>;
  /** Plans the change against the notes as they are now, writes it, and gives what takes it back. */
  change(method: string, args: unknown[]): Promise<{ title: string; paths: string[]; undo: () => Promise<void>; data: { changed: true; path: string } } | { undo: null; data: { changed: false; path: string } }>;
  /** What holds for the narrow calls of a page that reads the vault, too: web addresses, and templates with a page in them. */
  narrow(name: string, args: unknown): Promise<void>;
  /** Refuses a page that stands in a note a template could take apart. Looked at each time: the note changes. */
  place(path: string | undefined): Promise<void>;
  /** The note a page means by this path or name. */
  find(named: string): Promise<string | null>;
};

export function createVaultCalls(real: NoteHost, daily?: () => DailySettings, allow?: AllowHosts): VaultCalls {
  let undoing = false;
  /** Addresses that stand in the vault already. What pages keep in their own files is not the user's word. */
  const known = new Set<string>();
  const code = new Set<string>();
  const learn = (text: string) => { for (const address of addressesIn(text)) known.add(address); };
  const addresses = async (now: readonly string[], was: readonly string[] = []) => {
    const old = new Set(was.flatMap((text) => [...addressesIn(text)]));
    const next = [...new Set(now.flatMap((text) => [...addressesIn(text)]))].filter((address) => !old.has(address) && !known.has(address));
    if (next.length) await filled(next);
  };
  const filled = async (next: readonly string[]) => {
    if (!next.length) return;
    const hosts = [...new Set(next.map(hostOf))];
    needs(hosts.every(Boolean), "This holds a web address that cannot be read, so nothing was written.");
    needs(await allow?.(hosts as string[]), `The user did not allow this page to write web addresses of ${hosts.join(", ")}.`);
  };
  const host = pageHost(real, { undoing: () => undoing, addresses, filled, code,
    read: (path, source) => {
      if (/\.html?$/i.test(path)) return;
      const words = withoutPages(source);
      learn(words);
      for (const one of codedIn(words)) code.add(one);
    } });
  /** Tasks a note says twice, at the revision the page read: only the line tells them apart, and lines move. */
  const twins = new Set<string>();
  const twin = (task: { path?: unknown; text?: unknown }, revision: unknown) => `${task.path}\0${revision}\0${str(task.text).trim()}`;
  const remember = (rows: readonly { path: string; text: string; revision?: string }[]) => {
    const once = new Set<string>();
    if (twins.size > 5_000) twins.clear();
    for (const row of rows) { const key = twin(row, row.revision); if (once.has(key)) twins.add(key); once.add(key); }
  };
  const prepare = (method: string, given: unknown[]) => {
    const name = vaultToolName(method), spec = toolSpec(name);
    needs(spec, "There is no such call.");
    const { args, revision } = vaultArguments(name, given, Object.keys(record(spec.parameters.properties)));
    const missing = list<string>(spec.parameters.required).filter((key) => args[key] === undefined);
    const own = `frostflake.${method.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}()`;
    needs(!missing.length || name === "create_note" && missing.join() === "body", `${own} needs ${missing.join(" and ")}. It takes: ${Object.keys(record(spec.parameters.properties)).join(", ")}.`);
    checkArguments({ id: "", name: own, args }, spec);
    return { name, args, revision };
  };
  return {
    async read(method, given) {
      const { name, args } = prepare(method, given);
      if (name === "read_note") { const note = await readNote(host, args.path); remember(note.tasks as never); return note; }
      const said = await runTool({ id: "", name, args }, { host, mode: "read", approve: async () => ({ applied: false, reason: "" }), daily: daily?.(), whole: true });
      if (said.startsWith("Failed: ")) throw new Error(said.slice("Failed: ".length));
      let data: unknown;
      try { data = JSON.parse(said); } catch { data = said; }
      // Where the model is told that there is nothing, a page gets an empty list.
      if (typeof data === "string" && NOTHING.has(name)) return [];
      if (typeof data === "string" && name === "read_daily_note") {
        const at = data.indexOf("\n\n");
        return at < 0 ? null : readNote(host, data.slice(0, at));
      }
      if (typeof data === "string" && name === "read_version") return { text: data.slice(data.indexOf("\n\n") + 2) };
      if (typeof data === "string") throw new Error(data);
      if (name === "list_versions") return record(data).versions;
      if (name === "query_tasks" || name === "list_tasks" || name === "list_objects") for (const word of wordsIn(data)) learn(word);
      if (name === "query_tasks") { remember(record(data).tasks as never); return record(data).tasks; }
      if (name === "list_tasks") remember(data as never);
      if (name === "list_objects") return list<{ path: string; properties: Json }>(record(data).objects).map((item) => ({ path: item.path, title: shownName(item.path), properties: item.properties }));
      if (name === "list_folder") return list<{ kind: string; path: string }>(data).map((entry) => ({ ...entry, title: entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.md$/i, "") }));
      return data;
    },
    async change(method, given) {
      const { name, args, revision } = prepare(method, given);
      if (revision !== undefined && typeof args.path === "string") {
        const path = await resolvePath(host, args.path), now = path ? await host.readNote(path) : null;
        // A task is found by its words. Only where a note says them twice does the line decide, and lines move.
        const moved = now && now.revision !== revision;
        const twice = moved && typeof args.task === "string" && host.noteTasks
          ? twins.has(twin({ path, text: args.task }, revision)) || (await host.noteTasks(now.source, path!, await host.taskFilter?.() ?? "#task")).filter((task) => task.text.trim() === str(args.task).trim()).length > 1 : false;
        needs(!moved || (typeof args.task === "string" && !twice), `${path} changed since this page read it, so nothing was changed. Read it again.`);
      }
      // A name goes into links all over the vault, and a link may stand beside a page.
      for (const [key, value] of Object.entries(args)) if (NAMES.has(key) || key === "set") needs(!wordsIn(key === "set" ? Object.keys(record(value)) : value).some((word) => TEMPLATE_CODE.test(word) || HALF.test(word)), "A name cannot hold template code such as {{, {%, {# or <%, or end in { or <.");
      if (name === "create_daily_note" || name === "add_task" && !args.to && !args.path) await noSpoiledDaily(host, daily?.());
      // Asked before anything is written; what the app makes of it is looked at again below.
      const { task: _task, find: _find, path: _path, ...words } = args;
      const own = typeof args.path === "string" && await resolvePath(host, args.path).catch(() => null);
      // What the note says already is no new address.
      if (own) await host.readNote(own).catch(() => null);
      await addresses(wordsIn(words));
      const change: ProposedChange | null = await proposeWrite({ id: "", name, args: name === "create_note" ? { body: "", ...args } : args }, { host, mode: "auto", approve: async () => ({ applied: false, reason: "" }), daily: daily?.() })
        .catch((error: { code?: string }) => { if (error.code === "already_there") return null; throw error; });
      if (!change) return { undo: null, data: { changed: false, path: str(args.path) } };
      needs(change.reversible, "This cannot be undone, so a page may not do it. The user can, or the app's AI.");
      const back = await change.apply();
      needs(back, "It was done, but it cannot be undone here.");
      const undo = async () => { undoing = true; try { await back(); } finally { undoing = false; } };
      const path = change.move ? change.preview.after : change.preview.path;
      return { title: change.title, undo, paths: [...new Set([path, change.preview.path, ...change.also ?? []])], data: { changed: true, path } };
    },
    async place(path) {
      if (path && !/\.html?$/i.test(path)) needs(!pageWithCode((await real.readNote(path)).source), NO_PLACE);
    },
    async narrow(name, value) {
      await addresses(wordsIn(value));
      for (const word of wordsIn(value)) { const why = refusedWrite("new.md", "", word); needs(!why, why ?? ""); }
      if (name.includes("daily")) await noSpoiledDaily(real, daily?.());
      if (name === "create-from-template") await checkTemplates(real, "addTaskNote", {}, filled);
    },
    find: (named) => resolvePath(host, named).then((path) => path && !hidden(path) ? path : null, () => null),
  };
}
const NOTHING = new Set(["search_notes", "list_inbox", "list_templates", "list_comments", "list_versions", "list_trash", "notes_with_tag"]);
