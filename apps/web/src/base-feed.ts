// Keeps the rows of bases in step with a store. The core holds them packed;
// it is handed only files that are new or changed since the last question.

import { companionOwner, companionPath } from "../../../packages/ui/src/companion.ts";
import { eachAtOnce } from "./note-open.ts";
import { noteSteps, type Source } from "./note-texts.ts";
import { isTemplatePath } from "../../../packages/ui/src/objects-model.ts";

/** One file as the core takes it. A browser knows no times. */
export type BaseFile = { path: string; size: number; mtime_ms: null; ctime_ms: null; text: string };
export type BaseSink = (change: { files: BaseFile[]; gone: string[]; clear?: boolean }) => void | Promise<void>;
/** `changed`: the files that were written since the last question; null when others may have changed too. */
export type BaseLook = { templates: string | null; changed: readonly string[] | null; /** First the names alone, as asking for every size and time is slow. */ large: boolean };

/** In a store of up to this many files each question looks at all of them, however long that takes. */
const LOOKED_AT = 5_000;
/** A look that takes longer is not made again when the caller knows what changed. */
const SLOW_LOOK = 200;
/** How long nobody looks at the other files while the caller names those that changed. */
const BELIEVED = 15_000;
/** Files that are no notes, handed over at a time. */
const PIECE = 5_000;

const isNote = (path: string) => /\.md$/i.test(path);
const isVisible = (path: string) => !path.split("/").some((part) => part.startsWith("."));
const row = (path: string, size: number, text = ""): BaseFile => ({ path, size, mtime_ms: null, ctime_ms: null, text });

export function baseFeed(store: Source, sink: BaseSink, clock: () => number = Date.now, lookedAt = LOOKED_AT) {
  let steps: ReturnType<typeof noteSteps> | null = null;
  /** Known after the first look: a rough one knows no size of what is no note. */
  let looked: { began: number; took: number; rough: boolean; files: number } | null = null;
  let templates: string | null = null;
  /** Files that are no notes, with their size. */
  let others = new Map<string, number | null>();
  /** The text of the properties beside a canvas, drawing or table, by that file. */
  const beside = new Map<string, string>();
  /** What the core has of a store that knows no times: its notes are read again on each look. */
  const held = new Map<string, string>();
  /** Files that `some` handed over, which `steps` does not know of. */
  const told = new Set<string>();

  const shown = (path: string) => isVisible(path) && !isTemplatePath(path, templates);

  const wanted = (path: string) => shown(companionOwner(path) ?? path);
  /** A file that is no note, with the properties kept beside it. */
  const other = (path: string, size: number | null) => row(path, size ?? 0, beside.get(path));

  async function all(large: boolean) {
    const began = clock();
    const rough = large && !looked && store.list !== undefined && store.readMany !== undefined;
    let count = 0;
    steps ??= noteSteps(store, clock, large ? () => [] : undefined, true);
    for await (const { files, changed, gone } of steps()) {
      if (files) {
        count = files.length;
        const next = new Map(files.filter(({ path }) => !isNote(path) && wanted(path)).map(({ path, size }) => [path, size]));
        const here = told.size ? new Set(files.map(({ path }) => path)) : null;
        const lost = [...gone, ...[...others.keys()].filter((path) => !next.has(path)), ...[...told].filter((path) => !here!.has(path))];
        told.clear();
        const fresh = [...next].filter(([path, size]) => !others.has(path) || others.get(path) !== size);
        others = next;
        for (const path of lost) held.delete(path);
        const owners = lost.flatMap((path) => { const owner = companionOwner(path); return owner && beside.delete(owner) && next.has(owner) ? [owner] : []; });
        await sink({ files: owners.map((path) => other(path, next.get(path) ?? null)), gone: lost.filter((path) => !companionOwner(path)) });
        for (let from = 0; from < fresh.length; from += PIECE) {
          await sink({ files: fresh.slice(from, from + PIECE).map(([path, size]) => other(path, size)), gone: [] });
        }
        continue;
      }
      const fresh = changed.filter(({ path, revision, modified }) => wanted(path) && !(modified === null && held.get(path) === revision));
      for (const { path, revision, modified } of fresh) if (modified === null) held.set(path, revision);
      for (const path of gone) {
        held.delete(path);
        // Properties that are no text any more: the file is shown without them.
        beside.delete(companionOwner(path) ?? "");
      }
      const rows = fresh.flatMap(({ path, size, source }) => {
        const owner = companionOwner(path);
        if (!owner) return [row(path, size, source)];
        beside.set(owner, source);
        return others.has(owner) ? [other(owner, others.get(owner)!)] : [];
      });
      if (rows.length || gone.length) await sink({ files: rows, gone });
    }
    looked = { began, took: clock() - began, rough, files: count };
  }

  async function some(paths: readonly string[]) {
    const files: BaseFile[] = [], gone: string[] = [];
    await eachAtOnce([...new Set(paths.map((path) => companionOwner(path) ?? path))].filter(shown), 8, async (path) => {
      const stored = await store.read(path).catch(() => null);
      told.add(path);
      held.delete(path);
      if (!isNote(path)) others.set(path, stored?.bytes.length ?? null);
      if (!stored) { others.delete(path); gone.push(path); return; }
      const companion = companionPath(path);
      if (companion) {
        const kept = await store.read(companion).then(({ bytes }) => new TextDecoder().decode(bytes), () => null);
        if (kept === null) beside.delete(path); else beside.set(path, kept);
        files.push(other(path, stored.bytes.length));
        return;
      }
      try {
        files.push(row(path, stored.bytes.length, isNote(path) ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes) : ""));
      } catch { gone.push(path); }
    });
    await sink({ files, gone });
  }

  /** Brings the rows up to date. True when other files may have changed since the last whole look. */
  return async (look: BaseLook): Promise<boolean> => {
    if (steps === null || look.templates !== templates) {
      steps = null;
      looked = null;
      templates = look.templates;
      others = new Map();
      held.clear();
      beside.clear();
      told.clear();
      await sink({ files: [], gone: [], clear: true });
    }
    if (look.changed && looked && looked.files > lookedAt && looked.took > SLOW_LOOK) {
      await some(look.changed);
      return looked.rough || clock() - looked.began > BELIEVED;
    }
    await all(look.large);
    return looked!.rough;
  };
}

/** Calls the core with JSON, and gives its JSON. A refusal is thrown in words. */
export function baseCall(call: (name: "pkm_base_update" | "pkm_base_ask" | "pkm_base_page" | "pkm_base_source", inputs: Uint8Array[]) => [number, string]) {
  const encoder = new TextEncoder();
  return (name: Parameters<typeof call>[0], request: unknown): string => {
    const [status, text] = call(name, [encoder.encode(JSON.stringify(request))]);
    if (status !== 0) throw { message: (JSON.parse(text) as { message?: string } | null)?.message ?? "The base could not be evaluated." };
    return text;
  };
}
