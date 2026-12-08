// Checks the tree's preview payload against fixed expected values. The old
// TypeScript parsers are gone; these expectations pin the corrections they
// got wrong and a few representative units. Usage:
//   node scripts/preview_parity.mjs apps/web/public/pkm_web.wasm
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const { exports: wasm } = await WebAssembly.instantiate(await WebAssembly.compile(bytes), {});

function blocks(source) {
  const input = new TextEncoder().encode(source);
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm.pkm_blocks(ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  assert.equal(status, 0);
  return JSON.parse(new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()));
}

function unit(source, kind) {
  const found = blocks(source).filter((candidate) => candidate.kind === kind);
  assert.ok(found.length > 0, `no ${kind} in ${JSON.stringify(source)}`);
  return found[0];
}

// A parenthesised link target is kept whole.
assert.deepEqual(unit("See [paren](a(b).md) now.\n", "paragraph").inline, [
  { t: "text", text: "See " },
  { t: "link", href: "a(b).md", children: [{ t: "text", text: "paren" }] },
  { t: "text", text: " now." },
]);

// A pipe inside a code span stays in its cell; the row matches the header.
const table = unit("| a | b \\| escaped | c |\n| --- | :---: | ---: |\n| `x|y` | [[Note 2]] | #cell/0 |\n", "table");
assert.equal(table.cells[0].length, 3);
assert.equal(table.cells[1].length, 3);
assert.deepEqual(table.aligns, [null, "center", "right"]);

// Quote markers are hidden, as the old path did.
assert.deepEqual(unit("> quoted line\n> second with **bold**\n", "quote").inline, [
  { t: "text", text: "quoted line second with " },
  { t: "strong", children: [{ t: "text", text: "bold" }] },
]);

// Representative units from the synthetic corpus.
assert.deepEqual(unit("# Note 0\n", "heading").inline, [{ t: "text", text: "Note 0" }]);
assert.deepEqual(unit("A **bold pump** with *nested valve* and `code 0`.\n", "paragraph").inline, [
  { t: "text", text: "A " },
  { t: "strong", children: [{ t: "text", text: "bold pump" }] },
  { t: "text", text: " with " },
  { t: "em", children: [{ t: "text", text: "nested valve" }] },
  { t: "text", text: " and " },
  { t: "code", text: "code 0" },
  { t: "text", text: "." },
]);
assert.deepEqual(unit("- [ ] Task pump with [[Note 1]] and #tag/0\n", "list_item").inline, [
  { t: "text", text: "Task pump with " },
  { t: "wikilink", target: "Note 1", label: "Note 1" },
  { t: "text", text: " and " },
  { t: "tag", tag: "tag/0" },
]);

console.log("preview payload checks passed: 6 fixed expectations");
