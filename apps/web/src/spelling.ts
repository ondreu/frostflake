import type { NoteHost } from "../../../packages/ui/src/host.ts";
import type { SpellJob, SpellReply } from "./spell-worker.ts";

/** The page's side of spell-worker.ts, which starts when a language is first loaded. */
export function browserSpelling(): NonNullable<NoteHost["spelling"]> {
  let worker: Worker | null = null;
  let last = 0;
  const waiting = new Map<number, { done: (value: never) => void; failed: (problem: Error) => void }>();
  const ask = <T>(job: SpellJob extends infer Job ? Job extends SpellJob ? Omit<Job, "id"> : never : never): Promise<T> => {
    worker ??= Object.assign(new Worker(new URL("./spell-worker.ts", import.meta.url), { type: "module" }), {
      onmessage: ({ data }: MessageEvent<SpellReply>) => {
        const one = waiting.get(data.id);
        waiting.delete(data.id);
        if ("failed" in data) one?.failed(new Error(data.failed)); else one?.done(data.done as never);
      },
      onerror: () => { for (const { failed } of waiting.values()) failed(new Error("Spelling could not start.")); waiting.clear(); },
    });
    return new Promise((done, failed) => { const id = ++last; waiting.set(id, { done, failed }); worker!.postMessage({ ...job, id }); });
  };
  return {
    load: (language, aff, dic) => ask({ do: "load", language, aff, dic }),
    forget: (language) => ask({ do: "forget", language }),
    check: (language, words) => ask({ do: "check", language, words }),
    suggest: (language, word) => ask({ do: "suggest", language, word }),
  };
}
