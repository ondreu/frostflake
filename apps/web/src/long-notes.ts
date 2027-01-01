// What the core says of one note's text. A note of some hundred lines or more is read in
// a worker: it is read after every save, and the letters typed meanwhile would
// wait for it. A short one is answered sooner where it is.

import type { Comment, Unit } from "../../../packages/ui/src/host.ts";
import type { Core } from "./core.ts";
import { vaultQuestions } from "./vault-questions.ts";

/** Above this many characters reading the note takes long enough to be felt. */
export const LONG_NOTE = 10_000;

/** A worker that has not answered by then is not waited for: a save waits with it. */
const PATIENCE = 5_000;
/** After a worker failed, the page reads the notes itself for so long. */
const REST = 60_000;

type Here = Pick<Core, "blocks" | "comments" | "tasks">;
type Ask = ReturnType<typeof vaultQuestions>;

export function longNotes(core: Here, ask?: Ask, patience = PATIENCE) {
  let restUntil = -Infinity;
  /** Only ever called where no worker could be started. */
  const far = ask ?? vaultQuestions(async (name, request) => {
    const { source, tasks } = request as { source: string; tasks?: Parameters<Here["tasks"]>[1] };
    return [0, JSON.stringify(name === "tasks" ? await core.tasks(source, tasks!) : core[name as "blocks" | "comments"](source))];
  });
  const read = async <T>(name: "blocks" | "comments" | "tasks", source: string, here: () => T | Promise<T>, tasks?: unknown): Promise<T> => {
    if (source.length <= LONG_NOTE || performance.now() < restUntil) return here();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const said = await Promise.race([
      far(name, { source, ...(tasks === undefined ? {} : { tasks }) }, Infinity),
      new Promise<null>((done) => { timer = setTimeout(done, patience, null); }),
    ]).catch(() => null);
    clearTimeout(timer);
    // What the core refuses comes with a status. Anything else is the worker's own trouble, such as a core it could
    // not load without a connection, and a note must be saved and opened all the same.
    if (!said) {
      restUntil = performance.now() + REST;
      return here();
    }
    const [status, text] = said;
    const answer = JSON.parse(text) as T;
    if (status !== 0) throw answer;
    return answer;
  };
  return {
    blocks: (source: string): Promise<Unit[]> => read("blocks", source, () => core.blocks(source)),
    comments: (source: string): Promise<Comment[]> => read("comments", source, () => core.comments(source)),
    tasks: ((source, request) => read("tasks", source, () => core.tasks(source, request), request)) as Here["tasks"],
  };
}
