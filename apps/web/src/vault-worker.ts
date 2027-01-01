// Questions over a whole large vault or one very long note, off the page's
// thread: the graph's links, the similar notes, a note's blocks, comments and
// tasks. Note text is never logged.

import { loadCore, loadWorkflows } from "./core.ts";

/** What is asked about one note's text. */
export type NoteQuestion = { source: string; tasks?: unknown };
export type VaultQuestion = { id: number; name: "pkm_graph" | "pkm_similar_pairs" | "blocks" | "comments" | "tasks"; request: unknown };
let core: ReturnType<typeof loadCore> | undefined;
/** The status and the answer as text; a refusal is the error itself. */
async function aboutNote(name: "blocks" | "comments" | "tasks", { source, tasks }: NoteQuestion): Promise<[number, string]> {
  core ??= loadCore();
  const own = await core.catch((error) => { core = undefined; throw error; });
  try {
    return [0, JSON.stringify(name === "tasks" ? await own.tasks(source, tasks as Parameters<typeof own.tasks>[1]) : own[name](source))];
  } catch (error) {
    return [1, JSON.stringify(error instanceof Error ? { message: error.message } : error)];
  }
}

export type VaultAnswer = { id: number; status: number; text: string } | { id: number; error: string };

self.onmessage = async (event: MessageEvent<VaultQuestion>) => {
  const { id, name, request } = event.data;
  try {
    const [status, text] = name === "pkm_graph" || name === "pkm_similar_pairs"
      ? (await loadWorkflows()).call(name, [new TextEncoder().encode(JSON.stringify(request))])
      : await aboutNote(name, request as NoteQuestion);
    self.postMessage({ id, status, text } satisfies VaultAnswer);
  } catch (error) {
    self.postMessage({ id, error: (error as { message?: string })?.message ?? "The question could not be answered." } satisfies VaultAnswer);
  }
};
