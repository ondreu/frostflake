// Search over the whole vault as the page asks it. A large vault is searched in a
// worker, so that the window goes on while notes are read; a small one is
// answered sooner where it is.

import type { SearchCriteria, SearchPage } from "../../../packages/ui/src/host.ts";
import type { Core } from "./core.ts";
import type { NoteChanges } from "./note-texts.ts";
import type { NoteSearchReply, NoteSearchRequest } from "./note-search-worker.ts";

/** The index holds the notes' text, so it goes when nobody searched for this long. */
const IDLE = 5 * 60_000;
/** Notes handed to the index at a time. */
const BATCH = 500;

/** Worker side: brings the index up to date and answers. Questions that wait share one look at the vault. */
export function answerSearches(core: Pick<Core, "indexUpsert" | "indexRemove" | "indexSearch">, changes: () => Promise<NoteChanges>) {
  let looking: Promise<void> | null = null;
  let next: Promise<void> | null = null;
  const look = async () => {
    const { changed, gone } = await changes();
    if (gone.length) core.indexRemove(gone);
    for (let from = 0; from < changed.length; from += BATCH) core.indexUpsert(changed.slice(from, from + BATCH));
  };
  // A question asked during a look needs the one after it: a note may have been written in between.
  const fresh = (): Promise<void> => {
    if (!looking) return looking = look().finally(() => { looking = null; });
    return next ??= looking.catch(() => {}).then(() => { next = null; return fresh(); });
  };
  return async ({ id, query, criteria, cursor, limit }: NoteSearchRequest): Promise<NoteSearchReply> => {
    await fresh();
    try {
      return { id, page: core.indexSearch(query, criteria, cursor, limit) };
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string") return { id, refused: { code } };
      throw error;
    }
  };
}

type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((event: MessageEvent<NoteSearchReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

/** Page side. Null when the worker could not answer: the page then searches itself. */
export function noteSearch(
  vault: string,
  start: () => WorkerLike = () => new Worker(new URL("./note-search-worker.ts", import.meta.url), { type: "module" }) as WorkerLike,
  idle = IDLE,
) {
  let worker: WorkerLike | null = null;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, { resolve: (page: SearchPage | null) => void; reject: (error: unknown) => void }>();

  /** Ends the worker; whoever still waits searches on the page. An index that failed half way is gone with it. */
  function end() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    const lost = [...waiting.values()];
    waiting.clear();
    for (const { resolve } of lost) resolve(null);
  }
  function open(): WorkerLike {
    if (worker) return worker;
    const made = start();
    made.onmessage = ({ data }) => {
      if ("failed" in data) { end(); return; }
      const asked = waiting.get(data.id);
      waiting.delete(data.id);
      if (waiting.size === 0) timer = setTimeout(end, idle);
      if ("refused" in data) asked?.reject(data.refused);
      else asked?.resolve(data.page);
    };
    made.onerror = end;
    return worker = made;
  }
  return (query: string, criteria: SearchCriteria | null, cursor: string | null, limit: number): Promise<SearchPage | null> =>
    new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, { resolve, reject });
      try {
        const to = open();
        clearTimeout(timer);
        to.postMessage({ id, vault, query, criteria, cursor, limit } satisfies NoteSearchRequest);
      } catch {
        end();
      }
    });
}
