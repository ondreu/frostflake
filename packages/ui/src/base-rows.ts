// The rows of one answer that this window holds. The core has them all; here
// are the blocks around what is on the screen, and what was shown last goes
// first when there are too many. Nothing here draws, so it is tested alone.

import { t } from "./i18n.ts";
import type { BaseAsk, BaseOptions, BasePage, BasePageAsk, BaseResult, BaseRow, BaseWindow, Json, NoteHost } from "./host";

/** Rows that are asked for together. */
export const BLOCK = 100;
/** Blocks held besides those on the screen: scrolling back a little asks for nothing. */
const HELD = 60;
/** Rows one page of an answer carries at most, and paths; the core's own limits. */
const PAGE = 2_000;
const PATHS = 50_000;
/** Rows that are loaded for one copy, fill or paste of cells. */
export const MOST_CELL_ROWS = 20_000;

/** A question that was withdrawn is not a failure. */
export const isStopped = (problem: unknown): boolean => (problem as { code?: unknown } | null)?.code === "stopped"
  || (problem as { name?: unknown } | null)?.name === "AbortError";

/** The answer is not kept any more: the notes changed too often since. */
export class Gone extends Error {
  readonly code = "stopped";
}

/** A list of rows in an answer: a group by its number, or the rows with or without a date. */
export type RowList = number | "dated" | "undated";
type Range = { from: number; to: number };
type Days = NonNullable<BasePage["days"]>;

type Answers = Pick<NoteHost, "basePage">;

export class BaseRows {
  readonly result: BaseResult;
  /** The groups that are known, in the view's order. */
  readonly groups: { key: Json; count: number }[];
  /** The first rows of each group, which came with the answer and stay. */
  private readonly first: BaseRow[][];
  /** By list and block, the one used last at the end. */
  private readonly blocks = new Map<string, BaseRow[]>();
  private readonly wanted = new Map<RowList, Range>();
  private pinned = new Map<string, BaseRow>();
  private asking = false;
  private ended = false;
  /** By period and number of rows; null while it is asked for. */
  private readonly calendar = new Map<string, Days | null>();
  private readonly calendarBefore: ReadonlyMap<string, Days | null>;
  private readonly host: Answers;
  private readonly changed: () => void;
  private readonly lost: (problem: unknown) => void;

  /** `changed` when more rows are here; `lost` when no more can come and the view has to be asked again. */
  constructor(host: Answers, result: BaseResult, changed: () => void = () => {}, lost: (problem: unknown) => void = () => {}, before?: BaseRows | null) {
    this.host = host;
    this.result = result;
    this.changed = changed;
    this.lost = lost;
    this.groups = result.groups.map(({ key, count }) => ({ key, count }));
    this.first = result.groups.map((group) => group.rows);
    for (const { group, from, rows } of result.windows ?? []) {
      for (let at = 0; at < rows.length; at += BLOCK) this.keep(group, (from + at) / BLOCK, rows.slice(at, at + BLOCK));
    }
    // The days stay on the screen until those of this answer are here.
    this.calendarBefore = before?.calendar ?? new Map();
  }

  end() { this.ended = true; }

  count(list: RowList): number {
    if (typeof list === "number") return this.groups[list]?.count ?? 0;
    return this.result.dates?.[list] ?? 0;
  }

  row(list: RowList, at: number): BaseRow | undefined {
    return (typeof list === "number" ? this.first[list]?.[at] : undefined)
      ?? this.blocks.get(`${list}:${Math.floor(at / BLOCK)}`)?.[at % BLOCK] ?? this.pinned.get(`${list}:${at}`);
  }

  /** Every row of the view, in its order, when they are all here. */
  everyRow(): BaseRow[] | null {
    const rows = this.first.flat();
    return rows.length === this.result.shown ? rows : null;
  }
  /** The rows of a group that came with the answer. */
  given(list: RowList): number { return typeof list === "number" ? this.first[list]?.length ?? 0 : Math.min(this.count(list), PAGE); }
  /** Each row of the groups that is here. */
  *here(): Generator<[group: number, at: number, row: BaseRow]> {
    for (const [group, rows] of this.first.entries()) for (const [at, row] of rows.entries()) yield [group, at, row];
    for (const [key, rows] of this.blocks) {
      const [group, block] = key.split(":").map(Number);
      if (group >= 0) for (const [at, row] of rows.entries()) yield [group, block * BLOCK + at, row];
    }
    for (const [key, row] of this.pinned) {
      const [group, at] = key.split(":").map(Number);
      if (group >= 0) yield [group, at, row];
    }
  }

  /** A row that is here, by its file, with the group it was seen in; not a number where only its date is known. */
  find(path: string): { group: number; row: BaseRow } | null {
    for (const [group, rows] of this.first.entries()) {
      const row = rows.find((item) => item.path === path);
      if (row) return { group, row };
    }
    for (const [key, rows] of this.blocks) {
      const row = rows.find((item) => item.path === path);
      if (row) return { group: Number(key.split(":")[0]), row };
    }
    for (const day of [...this.calendar.values()].flatMap((days) => days ?? [])) {
      const row = day.rows.find((item) => item.path === path);
      if (row) return { group: NaN, row };
    }
    return null;
  }

  /** The row of a file, wherever it is in the view; null when the view does not have it. */
  async fetch(path: string): Promise<{ group: number; row: BaseRow } | null> {
    return (await this.page({ row: path })).row ?? null;
  }

  /** These rows are on the screen, or soon will be. */
  need(list: RowList, from: number, to: number) {
    this.wanted.set(list, { from: Math.max(0, from), to: Math.min(to, this.count(list)) });
    void this.ask();
  }
  /** The list is not on the screen any more. */
  leave(list: RowList) { this.wanted.delete(list); }

  /** The rows of a calendar's days, once they are here. */
  days(from: string, to: string, each: number): Days {
    const key = `${from} ${to} ${each}`;
    const here = this.calendar.get(key);
    if (here) return here;
    if (here === undefined && !this.ended && this.count("dated")) {
      this.calendar.set(key, null);
      this.page({ days: { from, to, each } }).then(({ days }) => {
        // The periods looked at last; a year of months is plenty.
        if (this.calendar.size > 24) this.calendar.delete(this.calendar.keys().next().value!);
        this.calendar.set(key, days ?? []);
        if (!this.ended) this.changed();
      }, (problem) => { this.calendar.delete(key); this.fail(problem); });
    }
    return this.calendarBefore.get(key) ?? [];
  }

  /** What is on the screen, for the question that takes this one's place. */
  windows(): BaseWindow[] {
    return [...this.wanted].flatMap(([list, { from, to }]) => {
      if (typeof list !== "number" || to <= (this.first[list]?.length ?? 0)) return [];
      const start = Math.floor(from / BLOCK) * BLOCK;
      return [{ group: list, from: start, count: Math.ceil(to / BLOCK) * BLOCK - start }];
    });
  }

  /** The next groups. */
  async more(count: number): Promise<void> {
    const { groups } = await this.page({ groups: { from: this.groups.length, count } });
    for (const { key, count: rows } of groups ?? []) { this.groups.push({ key, count: rows }); this.first.push([]); }
    this.changed();
  }

  /** Rows for a copy or a change of cells: all of them, held until the next such call. */
  async load(ranges: readonly { list: RowList; from: number; to: number }[]): Promise<void> {
    const held = new Map<string, BaseRow>();
    for (const { list, from, to } of ranges) {
      for (let at = from; at < to;) {
        const here = this.row(list, at);
        if (here) { held.set(`${list}:${at}`, here); at += 1; continue; }
        let end = at + 1;
        while (end < to && end - at < PAGE && !this.row(list, end)) end += 1;
        const rows = rowsIn(await this.page(rowsAsk(list, at, end - at)), list);
        if (!rows.length) throw new Gone();
        rows.forEach((row, index) => held.set(`${list}:${at + index}`, row));
        at += rows.length;
      }
    }
    this.pinned = held;
  }

  /** Every row in the view's order, a page at a time, with the key of its group. */
  async *pages(most = Infinity): AsyncGenerator<{ key: Json; rows: BaseRow[] }[]> {
    const wanted = Math.min(this.result.shown, most);
    for (let from = 0; from < wanted;) {
      const { rows } = await this.page({ rows: { from, count: Math.min(PAGE, wanted - from) } });
      const got = (rows ?? []).reduce((sum, part) => sum + part.rows.length, 0);
      if (!got) throw new Gone();
      yield rows!;
      from += got;
    }
  }

  /** The path of every row, on the screen or not. */
  async paths(): Promise<string[]> {
    const all: string[] = [];
    while (all.length < this.result.shown) {
      const { paths } = await this.page({ paths: { from: all.length, count: PATHS } });
      if (!paths?.length) throw new Gone();
      for (const path of paths) all.push(path);
    }
    return all;
  }

  async folders(): Promise<string[]> { return (await this.page({ folders: true })).folders ?? []; }

  private async page(ask: BasePageAsk): Promise<BasePage> {
    const page = this.result.id === null ? null : await this.host.basePage(this.result.id, ask);
    if (!page) throw new Gone();
    return page;
  }

  private fail(problem: unknown) { if (!this.ended) this.lost(problem); }

  private keep(list: RowList, block: number, rows: BaseRow[]) {
    const key = `${list}:${block}`;
    this.blocks.delete(key);
    this.blocks.set(key, rows);
  }

  private missing(): { list: RowList; block: number }[] {
    const missing: { list: RowList; block: number }[] = [];
    for (const [list, { from, to }] of this.wanted) {
      const have = typeof list === "number" ? this.first[list]?.length ?? 0 : 0;
      for (let block = Math.floor(from / BLOCK); block * BLOCK < to; block += 1) {
        const key = `${list}:${block}`;
        const known = this.blocks.get(key);
        // Used again, so it goes last.
        if (known) { this.blocks.delete(key); this.blocks.set(key, known); }
        else if (Math.min((block + 1) * BLOCK, this.count(list)) > have) missing.push({ list, block });
      }
    }
    return missing;
  }

  /** One question at a time; what was scrolled past meanwhile is not asked for. */
  private async ask() {
    if (this.asking || this.ended) return;
    this.asking = true;
    try {
      // What was called in this turn is asked for together.
      await Promise.resolve();
      for (let missing = this.missing(); missing.length && !this.ended; missing = this.missing()) {
        const now = missing.slice(0, PAGE / BLOCK);
        const ask: BasePageAsk = { windows: now.flatMap(({ list, block }) => typeof list === "number" ? [{ group: list, from: block * BLOCK, count: BLOCK }] : []) };
        for (const list of ["dated", "undated"] as const) {
          const blocks = now.filter((item) => item.list === list).map((item) => item.block);
          if (blocks.length) ask[list] = { from: Math.min(...blocks) * BLOCK, count: (Math.max(...blocks) - Math.min(...blocks) + 1) * BLOCK };
        }
        const page = await this.page(ask);
        for (const { group, from, rows } of page.windows ?? []) this.keep(group, from / BLOCK, rows);
        for (const list of ["dated", "undated"] as const) {
          const from = ask[list]?.from ?? 0;
          for (let at = 0; at < (page[list]?.length ?? 0); at += BLOCK) this.keep(list, (from + at) / BLOCK, page[list]!.slice(at, at + BLOCK));
        }
        // An answer without them would be asked for ever.
        if (now.some(({ list, block }) => !this.blocks.has(`${list}:${block}`))) throw new Gone();
        const most = HELD + this.onScreen();
        for (const key of this.blocks.keys()) { if (this.blocks.size <= most) break; this.blocks.delete(key); }
        if (!this.ended) this.changed();
      }
    } catch (problem) {
      this.fail(problem);
    } finally {
      this.asking = false;
    }
  }

  private onScreen(): number {
    return [...this.wanted.values()].reduce((sum, { from, to }) => sum + Math.ceil((to - from) / BLOCK) + 1, 0);
  }
}

const rowsAsk = (list: RowList, from: number, count: number): BasePageAsk =>
  typeof list === "number" ? { windows: [{ group: list, from, count }] } : { [list]: { from, count } };
const rowsIn = (page: BasePage, list: RowList): BaseRow[] => (typeof list === "number" ? page.windows?.[0]?.rows : page[list]) ?? [];

// ---------- For who draws no view ----------

/** What a base says of itself: its views, columns and settings. No note is read for a file or a text. */
export const baseViews = (host: NoteHost, base: string | null, options?: BaseOptions): Promise<BaseResult> =>
  host.askBase(base, { only: "views" }, options);

/** The first rows a base gives, and how many there are. */
export const someRows = (host: NoteHost, base: string | null, rows: number, ask: BaseAsk = {}, options?: BaseOptions): Promise<BaseResult> =>
  host.askBase(base, { rows, ...ask }, options);

/** The rows of an answer, without their groups. */
export const rowsOf = (result: BaseResult): BaseRow[] => result.groups.flatMap((group) => group.rows);

/** Everything an answer depends on. */
export type Question = {
  opened: string | null;
  view: number;
  at: number;
  search: string;
  source: string | null;
  thisPath?: string;
  /** Another number when files changed elsewhere, and when they did here. */
  refresh: number;
  version: number;
};
/** Whether the user asks for the same: files may have changed since. */
const sameWish = (one: Question, other: Question): boolean => one.opened === other.opened && one.view === other.view && one.at === other.at
  && one.search === other.search && one.source === other.source && one.thisPath === other.thisPath;
/** Whether the answer to one is the answer to the other. */
export const sameQuestion = (one: Question, other: Question): boolean => sameWish(one, other) && one.refresh === other.refresh && one.version === other.version;

/** How often the paths are asked for while files or the view keep changing. */
const TRIES = 8;

/**
 * The path of every row of what is asked `now`. Null when the user asked for
 * something else before they were here; asked again when only files changed.
 * `changing` gives the change or undo of the view that is being made, if any:
 * the rows after it are meant, also when it began while this was waiting.
 */
export async function pathsNow(now: () => { question: Question; withRows: (work: (rows: BaseRows) => Promise<string[]>) => Promise<string[]> }, changing: () => Promise<unknown> | undefined = () => undefined): Promise<string[] | null> {
  const { opened, view, search } = now().question;
  for (let tries = 0; tries < TRIES; tries += 1) {
    const change = changing();
    await change;
    if (!answers(now().question, opened, view, search)) return null;
    if (changing() !== change) continue;
    const { question, withRows } = now();
    const paths = await withRows((rows) => rows.paths());
    if (changing() !== change) continue;
    const next = now().question;
    if (sameQuestion(question, next)) return paths;
    if (!sameWish(question, next)) return null;
  }
  throw new Error(t("bases.keepsChanging", "The notes here keep changing. Try again in a moment."));
}

/** What stays selected when the notes of a view are read again: those it still has. */
export function stillThere(selected: ReadonlySet<string>, paths: readonly string[]): Set<string> {
  const there = new Set(paths);
  return new Set([...selected].filter((path) => there.has(path)));
}

/** Whether an answer on the screen is of the same view and search: an older one stays there until the next is here. */
export const answers = (shown: { opened: string | null; view: number; search: string } | null, opened: string | null, view: number, search: string): boolean =>
  shown?.opened === opened && shown.view === view && shown.search === search;
