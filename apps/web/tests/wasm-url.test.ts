import assert from "node:assert/strict";
import test from "node:test";
import { versionedWasmUrl } from "../src/core.ts";

// The WASM files are served `immutable` under fixed names; without a content
// version a CDN or browser cache could pair new JavaScript with old WASM.
test("a built WASM URL carries its content hash", () => {
  assert.equal(versionedWasmUrl("/", "pkm_web.wasm", { "pkm_web.wasm": "0123456789abcdef" }), "/pkm_web.wasm?v=0123456789abcdef");
});

test("without a known hash the plain path is used (dev server, tests)", () => {
  assert.equal(versionedWasmUrl("/app/", "pkm_web.wasm", undefined), "/app/pkm_web.wasm");
  assert.equal(versionedWasmUrl("/", "pkm_tasks.wasm", { "pkm_web.wasm": "x" }), "/pkm_tasks.wasm");
});
