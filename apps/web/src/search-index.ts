// The full-text search index in a worker, as the page sees it. The index lives
// only in the worker's memory: nothing is written to any browser storage. Each
// call resolves with its reply, and the worker runs calls in the order they were
// sent. The page sets `ready` after the bootstrap's last batch.

import type { SearchCriteria, SearchPage } from "../../../packages/ui/src/host.ts";
import type { IndexNote, SearchWorkerReply, SearchWorkerRequest } from "./search-worker.ts";

export class SearchIndexWorker {
  /** Set by the caller once the bootstrap's last batch has been upserted. */
  ready = false;
  private worker: Worker;
  private next = 0;
  private waiting = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  }>();
  // The paths the worker has confirmed, so `indexed` needs no reply of its own.
  private paths = new Set<string>();

  constructor() {
    this.worker = new Worker(new URL("./search-worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (event: MessageEvent<SearchWorkerReply>) => {
      const reply = event.data;
      const call = this.waiting.get(reply.id);
      if (!call) return;
      this.waiting.delete(reply.id);
      if ("error" in reply) call.reject(new Error(reply.error));
      else call.resolve(reply.value);
    };
    this.worker.onerror = (event) => {
      this.fail(new Error(`the search worker failed: ${event.message}`));
    };
  }

  /** The number of notes in the index. */
  get indexed(): number {
    return this.paths.size;
  }

  async upsert(notes: IndexNote[]): Promise<void> {
    await this.send((id) => ({ id, op: "upsert", notes }));
    for (const note of notes) this.paths.add(note.path);
  }

  async remove(paths: string[]): Promise<void> {
    await this.send((id) => ({ id, op: "remove", paths }));
    for (const path of paths) this.paths.delete(path);
  }

  search(query: string, criteria: SearchCriteria | null = null, cursor: string | null = null, limit = 5): Promise<SearchPage> {
    return this.send<SearchPage>((id) => ({ id, op: "search", query, criteria, cursor, limit }));
  }

  async clear(): Promise<void> {
    await this.send((id) => ({ id, op: "clear" }));
    this.paths.clear();
  }

  terminate(): void {
    this.worker.terminate();
    this.fail(new Error("the search index was terminated"));
    this.paths.clear();
  }

  private send<T = null>(build: (id: number) => SearchWorkerRequest): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage(build(id));
    });
  }

  private fail(error: Error): void {
    for (const call of this.waiting.values()) call.reject(error);
    this.waiting.clear();
  }
}
