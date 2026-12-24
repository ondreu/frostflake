// The search model in a worker of its own: the same model and code as the
// desktop (crates/pkm-embed-web), opened from the copy this browser keeps. It
// answers texts with vectors over the ports it is given, one at a time. It
// uses no network, and no text is kept or logged.

import { MODEL_CACHE, MODEL_FILES, sha256 } from "./search-model.ts";

type Exports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_model_open(model: number, modelLen: number, tokenizer: number, tokenizerLen: number): number;
  pkm_model_embed(ptr: number, len: number, query: number): number;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
};

export type ModelMessage = { op: "open"; runtime: string } | { op: "port"; port: MessagePort };
export type ModelReply = { opened: true } | { failed: "wrong_file" | "disk" };

let model: Exports;

async function open(runtime: string): Promise<ModelReply> {
  const cache = await caches.open(MODEL_CACHE);
  const code = await cache.match(runtime);
  const files = await Promise.all(MODEL_FILES.map(async ({ url }) => (await cache.match(url))?.arrayBuffer()));
  if (!code || files.some((file) => !file)) return { failed: "disk" };
  const { instance } = await WebAssembly.instantiateStreaming(code, {});
  model = instance.exports as unknown as Exports;
  // Checked here again after its time in the cache; the module trusts it.
  for (const [at, file] of (files as ArrayBuffer[]).entries()) if (await sha256(file) !== MODEL_FILES[at].sha256) return { failed: "wrong_file" };
  const inputs = (files as ArrayBuffer[]).map((file) => {
    const ptr = model.pkm_alloc(file.byteLength);
    new Uint8Array(model.memory.buffer, ptr, file.byteLength).set(new Uint8Array(file));
    return [ptr, file.byteLength] as const;
  });
  const status = model.pkm_model_open(inputs[0][0], inputs[0][1], inputs[1][0], inputs[1][1]);
  for (const [ptr, len] of inputs) model.pkm_free(ptr, len);
  return status === 0 ? { opened: true } : { failed: "disk" };
}

function embed(text: string, query: boolean): Float32Array | null {
  const bytes = new TextEncoder().encode(text);
  const ptr = model.pkm_alloc(bytes.length);
  new Uint8Array(model.memory.buffer, ptr, bytes.length).set(bytes);
  const status = model.pkm_model_embed(ptr, bytes.length, query ? 1 : 0);
  model.pkm_free(ptr, bytes.length);
  if (status !== 0) return null;
  const at = model.pkm_result_ptr();
  return new Float32Array(model.memory.buffer.slice(at, at + model.pkm_result_len()));
}

self.onmessage = async ({ data }: MessageEvent<ModelMessage>) => {
  if (data.op === "port") {
    data.port.onmessage = ({ data: { id, text, query } }: MessageEvent<{ id: number; text: string; query: boolean }>) => {
      let vector: Float32Array | null = null;
      try { vector = embed(text, query); } catch { /* answered as null */ }
      data.port.postMessage({ id, vector }, vector ? [vector.buffer as ArrayBuffer] : []);
    };
    return;
  }
  self.postMessage(await open(data.runtime).catch((): ModelReply => ({ failed: "disk" })));
};
