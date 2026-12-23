// The search worker as the page sees it: each call resolves with its reply. The
// index lives only in the worker's memory. Note text is never logged.

import type { Reading } from "../../../packages/ui/src/host.ts";

export type SearchReply =
  | { id: number; value: unknown }
  | { id: number; refused: { code: string } }
  | { id: number; failed: string }
  /** How many notes the model has read; sent without a question. */
  | { read: Reading };

type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((event: MessageEvent<SearchReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

export class SearchWorker {
  read: Reading | null = null;
  private worker: WorkerLike;
  private next = 0;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();

  constructor(worker: WorkerLike = new Worker(new URL("./search-worker.ts", import.meta.url), { type: "module" }) as WorkerLike) {
    this.worker = worker;
    this.worker.onmessage = ({ data }) => {
      if ("read" in data) { this.read = data.read; return; }
      const call = this.waiting.get(data.id);
      if (!call) return;
      this.waiting.delete(data.id);
      if ("refused" in data) call.reject(data.refused);
      else if ("failed" in data) call.reject(new Error(data.failed));
      else call.resolve(data.value);
    };
    this.worker.onerror = () => this.fail(new Error("the search worker failed"));
  }

  ask<T>(op: string, body: Record<string, unknown>): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage({ ...body, id, op });
    });
  }

  /** A message nobody waits for. */
  post(op: string, body: Record<string, unknown>, transfer: Transferable[] = []): void {
    this.worker.postMessage({ ...body, id: this.next++, op }, transfer);
  }

  terminate(): void {
    this.worker.terminate();
    this.fail(new Error("the search worker was ended"));
  }

  private fail(error: Error): void {
    const lost = [...this.waiting.values()];
    this.waiting.clear();
    for (const call of lost) call.reject(error);
  }
}
