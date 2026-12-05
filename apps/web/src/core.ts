// Loads the pkm-web WebAssembly module and wraps its linear-memory ABI.

type Exports = {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_revision(ptr: number, len: number): number;
  pkm_apply_edit(
    sourcePtr: number, sourceLen: number,
    revisionPtr: number, revisionLen: number,
    start: number, end: number,
    replacementPtr: number, replacementLen: number,
  ): number;
};

export type EditResult =
  | { ok: true; revision: string; bytes: Uint8Array }
  | { ok: false; error: "conflict"; current_revision: string }
  | { ok: false; error: "invalid_range" | "invalid_utf8" | "invalid_revision" };

export type Core = {
  revision(bytes: Uint8Array): string;
  applyEdit(
    bytes: Uint8Array, expectedRevision: string, startByte: number, endByte: number, replacement: string,
  ): EditResult;
};

const ERRORS = { 2: "invalid_range", 3: "invalid_utf8", 4: "invalid_revision" } as const;

export async function loadCore(url = `${import.meta.env.BASE_URL}pkm_web.wasm`): Promise<Core> {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
  const wasm = instance.exports as unknown as Exports;

  function withInputs<T>(inputs: Uint8Array[], run: (args: number[]) => T): T {
    const allocations = inputs.map((bytes) => {
      const ptr = wasm.pkm_alloc(bytes.length);
      new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
      return [ptr, bytes.length] as const;
    });
    try {
      return run(allocations.flat());
    } finally {
      for (const [ptr, len] of allocations) wasm.pkm_free(ptr, len);
    }
  }

  function result(): Uint8Array {
    return new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  }

  const ascii = new TextDecoder();
  return {
    revision(bytes) {
      const status = withInputs([bytes], ([ptr, len]) => wasm.pkm_revision(ptr, len));
      if (status !== 0) throw new Error("The note is not valid UTF-8.");
      return ascii.decode(result());
    },
    applyEdit(bytes, expectedRevision, startByte, endByte, replacement) {
      const inputs = [bytes, new TextEncoder().encode(expectedRevision), new TextEncoder().encode(replacement)];
      const status = withInputs(inputs, ([sp, sl, rp, rl, xp, xl]) =>
        wasm.pkm_apply_edit(sp, sl, rp, rl, startByte, endByte, xp, xl));
      const output = result();
      if (status === 0) return { ok: true, revision: ascii.decode(output.subarray(0, 64)), bytes: output.slice(64) };
      if (status === 1) return { ok: false, error: "conflict", current_revision: ascii.decode(output) };
      return { ok: false, error: ERRORS[status as 2 | 3 | 4] };
    },
  };
}
