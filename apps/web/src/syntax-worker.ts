// The syntax parser in a dedicated worker. This file is the only TypeScript
// that touches Markdown bytes; it forwards them to the Rust core and parses
// nothing itself. Requests coalesce: a newer one replaces one that has not
// started, and the replaced request answers `superseded`.

import { loadCore } from "./core.ts";

type Job = { id: number; source: string; start?: number; end?: number; maxBytes?: number };
type Reply =
  | { id: number; ok: true; json: string }
  | { id: number; ok: false; error: string }
  | { id: number; superseded: true };

const ready = loadCore();
let pending: Job | null = null;
let running = false;
let dropped: number[] = [];

self.onmessage = (event: MessageEvent<Job>) => {
  if (pending) dropped.push(pending.id);
  pending = event.data;
  void pump();
};

async function pump() {
  if (running) return;
  running = true;
  try {
    while (pending) {
      const job = pending;
      pending = null;
      // A request replaced before it ran never reaches the parser.
      for (const id of dropped.splice(0)) self.postMessage({ id, superseded: true } satisfies Reply);
      let reply: Reply;
      try {
        const core = await ready;
        const result = core.syntax(job.source, job.start, job.end, job.maxBytes);
        reply = result.ok
          ? { id: job.id, ok: true, json: result.json }
          : { id: job.id, ok: false, error: result.error };
      } catch (error) {
        reply = { id: job.id, ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      self.postMessage(reply);
    }
  } finally {
    running = false;
  }
}
