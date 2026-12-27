import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { warmArtifactVm } from "../src/artifact-vm.ts";

const file = new URL("../src/artifact-vendor/emscripten-module.wasm", import.meta.url);

test("the interpreter is read and compiled once, and every sandbox makes its own instance of it", async () => {
  const bytes = await readFile(file);
  let read = 0;
  const made: { sent: { type: string; module?: unknown }[] }[] = [];
  const [before, fetched] = [globalThis.Worker, globalThis.fetch];
  globalThis.Worker = class { sent: { type: string }[] = []; constructor() { made.push(this); } postMessage(message: { type: string }) { this.sent.push(message); } terminate() {} } as never;
  globalThis.fetch = (async () => { read += 1; return new Response(bytes, { headers: { "content-type": "application/wasm" } }); }) as never;
  try {
    warmArtifactVm(3);
    for (let tries = 0; tries < 200 && !made.every(({ sent }) => sent.length); tries += 1) await new Promise((done) => setTimeout(done, 10));
    assert.equal(made.length, 3);
    assert.equal(read, 1);
    assert.deepEqual(made.map(({ sent }) => sent.map(({ type }) => type)), [["engine"], ["engine"], ["engine"]], "the program, and nothing of any page");
    const [first, ...others] = made.map(({ sent }) => sent[0].module);
    assert.ok(first instanceof WebAssembly.Module);
    for (const other of others) assert.equal(other, first);
    // A program holds no memory of its own: what it exports exists only in an instance.
    assert.ok(WebAssembly.Module.imports(first).length > 0);
  } finally { globalThis.Worker = before; globalThis.fetch = fetched; }
});

test("the interpreter is the published one that NOTICE.md names", async () => {
  const notice = await readFile(new URL("../src/artifact-vendor/NOTICE.md", import.meta.url), "utf8");
  const code = new URL("../src/artifact-vendor/quickjs-sync.mjs", import.meta.url);
  for (const each of [file, code]) assert.ok(notice.includes(createHash("sha256").update(await readFile(each)).digest("hex")), each.pathname);
});
