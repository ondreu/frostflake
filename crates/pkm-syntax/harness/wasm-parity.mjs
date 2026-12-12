// Hash versioned syntax JSON across native and WASM for every input in the corpus.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { notes, runNative } from "./notes.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const [native, wasmPath, specDir = join(here, "specs")] = process.argv.slice(2);
const wasmModule = new WebAssembly.Module(readFileSync(wasmPath));
assert.deepEqual(WebAssembly.Module.imports(wasmModule), []);
const { exports: wasm } = new WebAssembly.Instance(wasmModule, {});
const commonMark = JSON.parse(readFileSync(join(specDir, "commonmark.json"), "utf8"))
  .map(({ example, markdown }) => [`commonmark-${example}`, markdown]);
const gfm = [];
let extension = false;
let example = 0;
const fence = "`".repeat(32);
const gfmSpec = readFileSync(join(specDir, "gfm.txt"), "utf8").split("\n");
for (let line = 0; line < gfmSpec.length; line++) {
  if (gfmSpec[line].startsWith("## ")) extension = gfmSpec[line].endsWith(" (extension)");
  if (!gfmSpec[line].startsWith(fence + " example")) continue;
  const start = ++line;
  const divide = gfmSpec.indexOf(".", start);
  line = gfmSpec.indexOf(fence, divide);
  assert.ok(divide > 0 && line > divide, "unterminated GFM example");
  example++;
  if (extension) gfm.push([`gfm-${example}`, gfmSpec.slice(start, divide).join("\n").replaceAll("→", "\t") + (divide > start ? "\n" : "")]);
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const [id, source] of [...notes, ...commonMark, ...gfm]) {
  const bytes = Buffer.from(source);
  const nativeResult = runNative(native, "json", bytes);
  assert.equal(nativeResult.status, 0, `native ${id}: ${nativeResult.stderr}`);
  const ptr = wasm.pkm_alloc(bytes.length);
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  const status = wasm.pkm_syntax(ptr, bytes.length);
  wasm.pkm_free(ptr, bytes.length);
  assert.equal(status, 0, `WASM ${id}`);
  const result = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len());
  assert.equal(hash(result), hash(nativeResult.stdout), `tree mismatch in ${id}`);
}
console.log(`Native/WASM tree hashes agree on ${notes.length} note cases, ${commonMark.length} CommonMark cases, and ${gfm.length} GFM cases (note dialect).`);
