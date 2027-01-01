// Asks about a whole vault. A large one is read in a worker, so that the
// window goes on; a small one is answered sooner where it is. The worker holds
// a copy of the notes, so it ends when nothing was asked for a while.

import type { VaultAnswer, VaultQuestion } from "./vault-worker.ts";

/** Above this many notes the answer takes long enough to be seen as a halt. */
export const LARGE_VAULT = 1000;
/** Each note is compared with the others, which takes far longer than links. */
const LARGE_FOR_SIMILAR = 50;
const IDLE = 20_000;
/** So many characters take about as long to read as one short note does. */
const SHORT = 40;

/** How large a vault is to read: a few notes of thousands of lines are a large one, too. */
export const vaultSize = (notes: readonly { text: string }[]): number =>
  Math.max(notes.length, Math.ceil(notes.reduce((sum, { text }) => sum + text.length, 0) / SHORT));

type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((event: MessageEvent<VaultAnswer>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};
type Name = VaultQuestion["name"];

export function vaultQuestions(
  here: (name: Name, request: unknown) => Promise<[number, string]>,
  start: () => WorkerLike = () => new Worker(new URL("./vault-worker.ts", import.meta.url), { type: "module" }) as WorkerLike,
  idle = IDLE,
) {
  let worker: WorkerLike | null = null;
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, { resolve: (answer: [number, string]) => void; reject: (error: unknown) => void }>();

  function end() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }
  function open(): WorkerLike {
    if (worker) return worker;
    const made = start();
    made.onmessage = ({ data }) => {
      const asked = waiting.get(data.id);
      waiting.delete(data.id);
      if (waiting.size === 0) timer = setTimeout(end, idle);
      if ("error" in data) asked?.reject({ message: data.error });
      else asked?.resolve([data.status, data.text]);
    };
    made.onerror = () => {
      const lost = [...waiting.values()];
      waiting.clear();
      end();
      for (const { reject } of lost) reject(null);
    };
    worker = made;
    return made;
  }

  /** The core's status and answer. `size` is the number of notes in the request, or what `vaultSize` makes of them. */
  return async (name: Name, request: unknown, size: number): Promise<[number, string]> => {
    if (size <= (name === "pkm_similar_pairs" ? LARGE_FOR_SIMILAR : LARGE_VAULT)) return here(name, request);
    try {
      const to = open();
      clearTimeout(timer);
      const id = ++next;
      return await new Promise<[number, string]>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        to.postMessage({ id, name, request } satisfies VaultQuestion);
      });
    } catch (error) {
      // An answer that says no is one; a worker that did not start or died is not.
      if (error && typeof error === "object" && !(error instanceof Error)) throw error;
      return here(name, request);
    }
  };
}
