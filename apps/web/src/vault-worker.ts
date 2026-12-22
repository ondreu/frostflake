// Questions over a whole large vault, off the page's thread: the graph's links
// and the similar notes. Note text is never logged.

import { loadWorkflows } from "./core.ts";

export type VaultQuestion = { id: number; name: "pkm_graph" | "pkm_similar_pairs"; request: unknown };
export type VaultAnswer = { id: number; status: number; text: string } | { id: number; error: string };

self.onmessage = async (event: MessageEvent<VaultQuestion>) => {
  const { id, name, request } = event.data;
  try {
    const { call } = await loadWorkflows();
    const [status, text] = call(name, [new TextEncoder().encode(JSON.stringify(request))]);
    self.postMessage({ id, status, text } satisfies VaultAnswer);
  } catch (error) {
    self.postMessage({ id, error: (error as { message?: string })?.message ?? "The question could not be answered." } satisfies VaultAnswer);
  }
};
