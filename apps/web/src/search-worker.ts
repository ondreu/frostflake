// The full-text search index in a dedicated worker. It holds the parsed notes
// of one module instance in memory and answers queries from them, so no query
// parses notes again. Requests run one at a time in arrival order, so a search
// sent after an upsert sees it. Each batch replies on its own, which lets the
// page yield between batches. Note text is never logged.

import type { SearchCriteria, SearchPage } from "../../../packages/ui/src/host.ts";
import { loadCore } from "./core.ts";

export type IndexNote = { path: string; source: string; revision: string };

export type SearchWorkerRequest =
  | { id: number; op: "upsert"; notes: IndexNote[] }
  | { id: number; op: "remove"; paths: string[] }
  | { id: number; op: "search"; query: string; criteria?: SearchCriteria | null; cursor?: string | null; limit?: number }
  | { id: number; op: "clear" };

export type SearchWorkerReply = { id: number; value: SearchPage | null } | { id: number; error: string };

const ready = loadCore();
let queue: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<SearchWorkerRequest>) => {
  const request = event.data;
  // The chain never rejects, so one failed request cannot stop the ones behind it.
  queue = queue.then(() => handle(request)).catch(() => undefined);
};

async function handle(request: SearchWorkerRequest): Promise<void> {
  try {
    const core = await ready;
    let value: SearchPage | null = null;
    switch (request.op) {
      case "upsert":
        core.indexUpsert(request.notes);
        break;
      case "remove":
        core.indexRemove(request.paths);
        break;
      case "clear":
        core.indexClear();
        break;
      case "search":
        value = core.indexSearch(request.query, request.criteria ?? null, request.cursor, request.limit);
        break;
    }
    self.postMessage({ id: request.id, value } satisfies SearchWorkerReply);
  } catch (error) {
    self.postMessage({ id: request.id, error: describe(error) } satisfies SearchWorkerReply);
  }
}

// Errors from the core carry a code, never note text.
function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "code" in error) return String(error.code);
  return "the search index failed";
}
