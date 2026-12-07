// The syntax parser in a worker: the browser host never parses Markdown on
// the UI thread. This module only sends bytes to the worker and resolves the
// matching reply; parsing happens in Rust.

import type { SyntaxResult } from "../../../packages/ui/src/host.ts";

type Reply =
  | { id: number; ok: true; json: string }
  | { id: number; ok: false; error: string }
  | { id: number; superseded: true };

export class SyntaxWorker {
  private worker: Worker;
  private next = 0;
  private waiting = new Map<number, {
    resolve: (result: SyntaxResult) => void;
    reject: (error: Error) => void;
  }>();

  constructor() {
    this.worker = new Worker(new URL("./syntax-worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      const call = this.waiting.get(reply.id);
      if (!call) return;
      this.waiting.delete(reply.id);
      if ("superseded" in reply) call.resolve({ ok: false, error: "superseded" });
      else if (reply.ok) call.resolve({ ok: true, json: reply.json });
      else call.resolve({ ok: false, error: reply.error as "too_large" | "invalid_range" | "failed" });
    };
    this.worker.onerror = (event) => {
      for (const call of this.waiting.values()) call.reject(new Error(`the syntax worker failed: ${event.message}`));
      this.waiting.clear();
    };
  }

  parse(source: string, start?: number, end?: number, maxBytes?: number): Promise<SyntaxResult> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, source, start, end, maxBytes });
    });
  }
}
