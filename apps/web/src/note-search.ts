// The one search of the browser, as the page asks it: Hearth's field, the
// switcher and Deep search. A worker holds the index, so typing never waits
// for it, and answers from what it has read so far while it reads the rest.

import type { Reading, SearchChoices, SearchHit, SearchPage, SimilarPair } from "../../../packages/ui/src/host.ts";
import type { SearchRequest } from "../../../packages/ui/src/search-request.ts";
import type { IndexFile } from "./core.ts";
import { noteSteps, type Source } from "./note-texts.ts";
import { SearchWorker } from "./search-index.ts";

/** The index holds the notes' text, so it goes when nobody searched for this long. */
const IDLE = 5 * 60_000;
/** How long an answer waits for a look at the files. A small vault is read by then. */
const WAIT = 120;
/** A look that takes longer than this is not made again for every key typed. */
const SLOW_LOOK = 50;
/** Files handed to the index at a time; it answers between them. */
const PIECE = 64;

/** The kinds of file a search finds; the same as the desktop's list. */
const isFound = (path: string) => /\.(md|base|csv|canvas|excalidraw|artifact\.html)$/i.test(path);

export type Sink = (files: IndexFile[], gone: string[]) => void | Promise<void>;

/** Keeps an index in step with a store, in the background. */
export function follow(store: Source, sink: Sink, clock: () => number = Date.now) {
  /** What people look for most, read before the rest. */
  let first: readonly string[] = [];
  const steps = noteSteps(store, clock, () => first);
  /** Files that are no notes, which only their name is known of. */
  let others = new Set<string>();
  const named = new Map<string, number | null>();
  /** The text the index has of each note: some stores have every note read again on each look. */
  const held = new Map<string, string>();
  let changed = true;
  let looking: Promise<void> | null = null;
  let last = { ended: 0, took: 0 };
  let reading: Reading = { done: 0, total: 0 };

  async function look() {
    const started = clock();
    changed = false;
    for await (const step of steps()) {
      if (step.files) {
        reading = { done: step.files.length - step.left, total: step.files.length };
        const next = new Set(step.files.map(({ path }) => path).filter((path) => isFound(path) && !/\.md$/i.test(path)));
        const gone = [...step.gone, ...[...others].filter((path) => !next.has(path))];
        others = next;
        for (const path of gone) { named.delete(path); held.delete(path); }
        // Every name first: a note is found by it before its text is read.
        const names = step.files.filter(({ path, modified }) => isFound(path) && (!named.has(path) || (others.has(path) && named.get(path) !== modified)));
        for (const { path, modified } of names) named.set(path, modified);
        await sink(names.map(({ path, modified }) => ({ path, source: null, modified })), gone);
        continue;
      }
      const fresh = step.changed.filter(({ path, revision }) => held.get(path) !== revision);
      for (let from = 0; from < fresh.length; from += PIECE) {
        const piece = fresh.slice(from, from + PIECE);
        for (const { path, revision } of piece) held.set(path, revision);
        await sink(piece.map(({ path, source, modified }) => ({ path, source, modified })), []);
        // A question that came meanwhile is answered now.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      // Not UTF-8 any more: still found by its name.
      for (const path of step.gone) held.delete(path);
      if (step.gone.length) await sink(step.gone.map((path) => ({ path, source: null, modified: null })), []);
      reading = { ...reading, done: reading.total - step.left };
    }
    last = { ended: clock(), took: clock() - started };
  }

  return {
    /** A file was written here: the next question looks again. */
    stale() { changed = true; },
    /** Looks when it has to, waits a moment for it, and says how far it is; null once all is read. */
    async ready(wait = WAIT, recent: readonly string[] = []): Promise<Reading | null> {
      first = recent;
      const due = changed || last.took <= SLOW_LOOK || clock() - last.ended > last.took * 4;
      if (!looking && due) looking = look().finally(() => { looking = null; });
      if (!looking) return null;
      const current = looking;
      let done = false;
      await Promise.race([current.then(() => { done = true; }), new Promise((resolve) => setTimeout(resolve, wait))]);
      if (!done) return reading;
      // Something was written while the look was under way.
      return changed ? this.ready(wait, recent) : null;
    },
  };
}

export type Desk = ReturnType<typeof noteSearch>;

/**
 * Search over a store. The worker reads a store it can open by itself; any
 * other the page reads for it.
 */
export function noteSearch(store: Source & { name: string; sharedByName?: boolean }, vault: string | null,
  start: () => SearchWorker = () => new SearchWorker(), idle = IDLE) {
  let worker: SearchWorker | null = null;
  let fed: ReturnType<typeof follow> | null = null;
  /** The worker could not read the store: from now on the page does. */
  let own = store.sharedByName === true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking = 0;
  /** Gives a new worker its way to the model. */
  let model: ((worker: SearchWorker) => void) | null = null;

  function end() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    fed = null;
  }
  function rest() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const read = worker?.read;
      // The model is reading: that goes on to its end.
      if (asking > 0 || (model && read && read.done < read.total)) rest();
      else end();
    }, idle);
  }
  function open(): SearchWorker {
    if (worker) return worker;
    const made = worker = start();
    if (own) void made.ask("open", { store: store.name }).catch(() => undefined);
    else fed = follow(store, (files, gone) => made.ask<void>("update", { files, gone }));
    model?.(made);
    return made;
  }
  async function ask<T extends object>(op: string, body: Record<string, unknown>, again = true): Promise<T> {
    asking += 1;
    let to: SearchWorker | null = null;
    try {
      to = open();
      const reading = fed ? await fed.ready(WAIT, (body.request as SearchRequest | undefined)?.recent) : undefined;
      return await to.ask<T>(op, { ...body, reading });
    } catch (error) {
      // A refusal is an answer; a dead worker, or one that cannot open the store, is replaced once.
      if (typeof (error as { code?: unknown } | null)?.code === "string") throw error;
      if (to && worker === to) { end(); own = false; }
      if (!again) throw error;
    } finally {
      asking -= 1;
      rest();
    }
    return ask(op, body, false);
  }

  return {
    vault,
    search: (request: SearchRequest) => ask<SearchPage>("find", { request }),
    choices: () => ask<SearchChoices>("choices", {}),
    meaning: (request: SearchRequest, alone: boolean) => ask<{ hits: SearchHit[]; read: Reading }>("meaning", { request, alone }),
    /** Similar notes by what they mean; null without a model that has read them all. */
    near: async (perNote?: number, maxPairs?: number): Promise<SimilarPair[] | null> => model ? ask<SimilarPair[]>("near", { perNote, maxPairs }) : null,
    /** The notes most like one of them, once all are read. */
    async similar(path: string, limit: number): Promise<{ path: string; score: number }[]> {
      for (;;) {
        const { hits, reading } = await ask<{ hits: { path: string; score: number }[]; reading: Reading | null }>("similar", { path, limit });
        if (!reading) return hits;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    },
    stale() {
      if (fed) fed.stale();
      else worker?.post("stale", {});
    },
    /** How many notes the model has read. */
    read: (): Reading | null => worker?.read ?? null,
    /** Every worker from now on gets the model through `give`; null takes it away. */
    setModel(give: ((worker: SearchWorker) => void) | null) {
      model = give;
      if (give) { give(open()); void fed?.ready(0); rest(); }
      else worker?.post("no-model", {});
    },
    end,
  };
}

/** `store`, telling `wrote` after every change made through it. */
export function noticing<T extends object>(store: T, wrote: () => void): T {
  const writes = new Set(["put", "createFile", "remove", "renameIf", "writeIf", "removeIf", "edit", "withFolders"]);
  const wrapped = new Map<PropertyKey, { of: unknown; call: unknown }>();
  return new Proxy(store, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== "function") return value;
      const known = wrapped.get(key);
      // The store itself may be given another method later.
      if (known?.of === value) return known.call;
      const call = writes.has(String(key))
        ? async (...args: unknown[]) => { try { return await value.apply(target, args) as unknown; } finally { wrote(); } }
        : value.bind(target) as unknown;
      wrapped.set(key, { of: value, call });
      return call;
    },
  });
}
