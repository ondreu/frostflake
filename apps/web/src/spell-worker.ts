// The spelling of the browser in a worker of its own: pkm-spell over the
// dictionaries the page hands in. It fetches nothing but its own module.
import { wasmUrl } from "./core.ts";

type Exports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_spell_load(aff: number, affLen: number, dic: number, dicLen: number): number;
  pkm_spell_forget(language: number): void;
  pkm_spell_check(language: number, ptr: number, len: number): void;
  pkm_spell_suggest(language: number, ptr: number, len: number): void;
};
export type SpellJob = { id: number } & ({ do: "load"; language: string; aff: Uint8Array; dic: Uint8Array } | { do: "forget"; language: string }
  | { do: "check"; language: string; words: string[] } | { do: "suggest"; language: string; word: string });
export type SpellReply = { id: number; done: boolean[] | string[] | null } | { id: number; failed: string };

const core = WebAssembly.instantiateStreaming(fetch(wasmUrl("pkm_spell.wasm")), {}).then(({ instance }) => instance.exports as unknown as Exports);
const numbers = new Map<string, number>();

function using<T>(wasm: Exports, inputs: Uint8Array[], run: (...args: number[]) => T): T {
  const held = inputs.map((bytes) => {
    const ptr = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length] as const;
  });
  try { return run(...held.flat()); } finally { for (const [ptr, len] of held) wasm.pkm_free(ptr, len); }
}
const result = (wasm: Exports) => new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
const bytes = (text: string) => new TextEncoder().encode(text);

async function answer(job: SpellJob): Promise<boolean[] | string[] | null> {
  const wasm = await core;
  const number = numbers.get(job.language);
  if (job.do === "load") {
    if (number !== undefined) return null;
    const made = using(wasm, [job.aff, job.dic], (...args) => wasm.pkm_spell_load(args[0], args[1], args[2], args[3]));
    if (made < 0) throw new Error(new TextDecoder().decode(result(wasm)));
    numbers.set(job.language, made);
    return null;
  }
  if (job.do === "forget") {
    if (number !== undefined) wasm.pkm_spell_forget(number);
    numbers.delete(job.language);
    return null;
  }
  if (number === undefined) throw new Error("This dictionary is not loaded.");
  if (job.do === "check") {
    using(wasm, [bytes(job.words.join("\n"))], (ptr, len) => wasm.pkm_spell_check(number, ptr, len));
    return Array.from(result(wasm), Boolean);
  }
  using(wasm, [bytes(job.word)], (ptr, len) => wasm.pkm_spell_suggest(number, ptr, len));
  return new TextDecoder().decode(result(wasm)).split("\n").filter(Boolean);
}

self.onmessage = async ({ data }: MessageEvent<SpellJob>) => {
  let reply: SpellReply;
  try { reply = { id: data.id, done: await answer(data) }; } catch (problem) { reply = { id: data.id, failed: (problem as Error).message }; }
  self.postMessage(reply);
};
