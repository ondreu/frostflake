// The bases of a large vault, off the page's thread. It reads the browser's
// own store by itself and is handed the files of any other. The rows are only
// in memory, and note text is never logged.

import { baseCall, baseFeed, type BaseFile, type BaseLook } from "./base-feed.ts";
import { loadCore, loadWorkflows } from "./core.ts";
import { OpfsStore } from "./storage.ts";

export type BaseOrder = { id: number } & (
  | { op: "open"; store: string }
  | { op: "look"; look: BaseLook }
  | { op: "pkm_base_update"; request: { files: BaseFile[]; gone: string[]; clear?: boolean } }
  | { op: "pkm_base_ask" | "pkm_base_page" | "pkm_base_source"; request: unknown }
);
/** `refused`: the core said no, in words. `failed`: it could not be asked. */
export type BaseReply = { id: number; value: unknown } | { id: number; refused: string } | { id: number; failed: string };

let own: ReturnType<typeof baseFeed> | null = null;

async function handle(order: BaseOrder): Promise<unknown> {
  const { call } = await loadWorkflows();
  const ask = baseCall(call);
  if (order.op === "open") {
    own = baseFeed(await OpfsStore.open(await loadCore(), order.store), (change) => { ask("pkm_base_update", change); });
    return null;
  }
  return order.op === "look" ? own!(order.look) : ask(order.op, order.request);
}

// One after another: a question is about the files that were handed over before it.
let last: Promise<unknown> = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<BaseOrder>) => {
  last = last.then(() => handle(data)).then(
    (value) => self.postMessage({ id: data.id, value } satisfies BaseReply),
    (error) => self.postMessage((error instanceof Error ? { id: data.id, failed: error.name }
      : { id: data.id, refused: (error as { message?: string } | null)?.message ?? "The base could not be evaluated." }) satisfies BaseReply));
};
