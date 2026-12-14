import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTemplate } from "../src/core.ts";

// A stand-in template module on the plain linear-memory ABI. The lazy
// loader is what a first create/template use waits on, so it must load once,
// reuse the instance, and clear a failed load so the next call retries.
type FakeExports = Record<string, unknown> & {
  memory: WebAssembly.Memory;
  pkm_alloc(len: number): number;
  pkm_free(ptr: number, len: number): void;
  pkm_result_ptr(): number;
  pkm_result_len(): number;
  pkm_new_note(ptr: number, len: number): number;
  pkm_plan_note(ptr: number, len: number): number;
  pkm_plan_template_insert(ptr: number, len: number): number;
  pkm_note_types(ptr: number, len: number): number;
  pkm_profile_presets(): number;
};

function fakeTemplateModule() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  let result = new Uint8Array();
  const exports: FakeExports = {
    memory,
    pkm_alloc() { return 1024; },
    pkm_free() {},
    pkm_result_ptr() { return 2048; },
    pkm_result_len() { return result.length; },
    pkm_new_note() {
      result = new TextEncoder().encode(JSON.stringify({ path: "Inbox.md", source: "# Inbox\n", metadata: [] }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
    pkm_plan_note() {
      result = new TextEncoder().encode(JSON.stringify({ path: "Inbox.md", source: "# Inbox\n" }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
    pkm_plan_template_insert() {
      result = new TextEncoder().encode(JSON.stringify({ patches: [], cursor_byte: 0 }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
    pkm_note_types() {
      result = new TextEncoder().encode(JSON.stringify({ types: [{ name: "Note" }] }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
    pkm_profile_presets() {
      result = new TextEncoder().encode(JSON.stringify({ presets: [{ preset: "para" }], max: 3 }));
      new Uint8Array(memory.buffer, 2048, result.length).set(result);
      return 0;
    },
  };
  return { exports };
}

test("loadTemplate loads on first create, caches, and a failure is a typed error that retries", async () => {
  const originalFetch = globalThis.fetch;
  const originalInstantiate = WebAssembly.instantiateStreaming;
  let fetchCount = 0;
  let failNext = true;
  const fake = fakeTemplateModule();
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
    await assert.rejects(loadTemplate("http://x/pkm_template.wasm"), (error: unknown) => {
      const shaped = error as { code?: string; message?: string };
      assert.equal(shaped.code, "template_unavailable");
      assert.match(shaped.message ?? "", /network down/);
      return true;
    });
    assert.equal(fetchCount, 1);

    const loader = await loadTemplate("http://x/pkm_template.wasm");
    assert.equal(fetchCount, 2);
    const now = { year: 2026, month: 3, day: 7, hour: 9, minute: 5 };
    const made = loader.newNote({ profile: null, type: "Note", title: "Inbox", now });
    assert.equal(made.ok, true);
    assert.equal(made.ok && made.note.path, "Inbox.md");
    const plan = loader.planNote({ title: "Inbox", template: "# {{title}}\n", now });
    assert.equal(plan.path, "Inbox.md");
    assert.deepEqual(loader.plan({
      target: "# A\n", template: "Body\n", title: "A", date: "2026-12-09", time: "09:05", at_byte: 4,
    }).patches, []);
    assert.deepEqual(loader.noteTypes(null), { ok: true, types: { types: [{ name: "Note" }] } });
    assert.equal(loader.presets().max, 3);

    // A second load reuses the one module: no extra fetch on later creates.
    await loadTemplate("http://x/pkm_template.wasm");
    assert.equal(fetchCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
    WebAssembly.instantiateStreaming = originalInstantiate;
  }
});
