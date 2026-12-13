import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorkflows } from "../src/core.ts";

// A tiny stand-in workflows module on the plain linear-memory ABI: one
// entry point that echoes its input length as JSON. Built with
// WebAssembly.Module from hand-written bytes? Simpler: compile a minimal
// module with the text format via WebAssembly.instantiate of a real
// minimal binary is brittle; instead drive loadWorkflows with a stubbed
// fetch + instantiateStreaming that returns this fake instance shape.
type FakeExports = Record<string, unknown> & {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_daily_path(ptr: number, len: number): number;
};

function fakeWorkflowsModule() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  let result = new Uint8Array();
  const exports: FakeExports = {
    memory,
    pkm_alloc(len: number) {
      return 1024;
    },
    pkm_free() {},
    pkm_result_ptr() {
      return 2048;
    },
    pkm_result_len() {
      return result.length;
    },
    pkm_daily_path(ptr: number, len: number) {
      const input = new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len));
      result = new TextEncoder().encode(JSON.stringify({ path: `Daily/${JSON.parse(input).date}.md` }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
  };
  return { exports, setFail(status: number) { exports.pkm_daily_path = () => status; } };
}

test("loadWorkflows loads on first use, caches, and a failure is a typed error that retries", async () => {
  const originalFetch = globalThis.fetch;
  const originalInstantiate = WebAssembly.instantiateStreaming;
  let fetchCount = 0;
  let failNext = true;
  const fake = fakeWorkflowsModule();
  // The fake alloc always returns 1024; the loader writes the request there.
  globalThis.fetch = (() => {
    fetchCount += 1;
    return Promise.resolve(new Response("fake"));
  }) as unknown as typeof fetch;
  // @ts-expect-error test stub replaces the streaming entry point
  WebAssembly.instantiateStreaming = async () => {
    if (failNext) {
      failNext = false;
      throw new Error("network down");
    }
    return { instance: { exports: fake.exports } };
  };
  try {
    // First use with a failing fetch: typed error, not a blank UI crash.
    await assert.rejects(loadWorkflows("http://x/pkm_workflows.wasm"), (error: unknown) => {
      const shaped = error as { code?: string; message?: string };
      assert.equal(shaped.code, "workflows_unavailable");
      assert.match(shaped.message ?? "", /network down/);
      return true;
    });
    assert.equal(fetchCount, 1);

    // Retry succeeds (the cached rejection was cleared) and calls work.
    const loader = await loadWorkflows("http://x/pkm_workflows.wasm");
    assert.equal(fetchCount, 2);
    const input = new TextEncoder().encode(JSON.stringify({ date: "2026-12-09", settings: {} }));
    // alloc returns 1024 in the fake; write there as the loader will.
    new Uint8Array(fake.exports.memory.buffer, 1024, input.length).set(input);
    const [status, text] = loader.call("pkm_daily_path", [input]);
    assert.equal(status, 0);
    assert.equal(JSON.parse(text).path, "Daily/2026-12-09.md");

    // Second load reuses the module: no second fetch.
    await loadWorkflows("http://x/pkm_workflows.wasm");
    assert.equal(fetchCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
    WebAssembly.instantiateStreaming = originalInstantiate;
  }
});
