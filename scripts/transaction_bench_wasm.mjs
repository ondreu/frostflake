// Per-keystroke cost of planning an editor transaction in the built web
// module, on the 5,000-line note of crates/pkm-core/tests/transaction_bench.rs.
// Each call copies the note into the module as the host does. Node runs the
// module on V8, the engine of Chromium.
// Usage: node scripts/transaction_bench_wasm.mjs [WASM_FILE]
// A bench build (in a temp path, not public/):
//   cargo build --locked --profile wasm --target wasm32-unknown-unknown -p pkm-web --features bench
//   cp target/wasm32-unknown-unknown/wasm/pkm_web.wasm "$TMPDIR/pkm_web-bench.wasm"
//   node scripts/transaction_bench_wasm.mjs "$TMPDIR/pkm_web-bench.wasm"
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const { instance } = await WebAssembly.instantiate(bytes, {});
const wasm = instance.exports;

function call(name, ...texts) {
  const allocations = texts.map((text) => {
    const data = new TextEncoder().encode(text);
    const at = wasm.pkm_alloc(data.length);
    new Uint8Array(wasm.memory.buffer, at, data.length).set(data);
    return [at, data.length];
  });
  const status = wasm[name](...allocations.flat());
  for (const [at, length] of allocations) wasm.pkm_free(at, length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [status, JSON.parse(new TextDecoder().decode(out))];
}

/** Allocates source and replacement (not request numbers) for the reparse ABI. */
function callReparse(source, start, end, replacement) {
  const sourceBytes = new TextEncoder().encode(source);
  const replacementBytes = new TextEncoder().encode(replacement);
  const sourceAt = wasm.pkm_alloc(sourceBytes.length);
  new Uint8Array(wasm.memory.buffer, sourceAt, sourceBytes.length).set(sourceBytes);
  const replacementAt = wasm.pkm_alloc(replacementBytes.length);
  new Uint8Array(wasm.memory.buffer, replacementAt, replacementBytes.length).set(replacementBytes);
  const status = wasm.pkm_reparse_bench(
    sourceAt, sourceBytes.length, start, end, replacementAt, replacementBytes.length,
  );
  wasm.pkm_free(sourceAt, sourceBytes.length);
  wasm.pkm_free(replacementAt, replacementBytes.length);
  const out = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  return [status, JSON.parse(new TextDecoder().decode(out))];
}

let source = "";
for (let index = 0; index < 5000; index += 1) {
  source += `Line ${index} mentions a pump and a [[Link|label]] with #tag/${index}.\n\n`;
}
const [blocksStatus, units] = call("pkm_blocks", source);
assert.equal(blocksStatus, 0);
// The note is ASCII: UTF-16 offsets equal byte offsets.
const hasReparse = typeof wasm.pkm_reparse_bench === "function";
const plan = [];
const total = [];
for (let at = 0; at < source.length; at += 48) {
  const unit = units.find((candidate) => candidate.start <= at && at < candidate.end);
  const request = JSON.stringify({ steps: [{ unitHash: unit.hash, startUtf16: at, endUtf16: at, text: "x" }] });
  const started = performance.now();
  const [status, answer] = call("pkm_plan_transaction", source, request);
  plan.push(performance.now() - started);
  assert.equal(status, 0);
  const patch = answer.patches[0];
  assert.equal(patch.startByte, at, JSON.stringify(answer));
  if (hasReparse) {
    const [reparseStatus, reparsed] = callReparse(source, patch.startByte, patch.endByte, patch.replacement);
    assert.equal(reparseStatus, 0);
    assert.ok(reparsed.nodes > 0, JSON.stringify(reparsed));
    total.push(performance.now() - started);
  }
}
const pick = (samples, fraction) => {
  samples.sort((a, b) => a - b);
  return samples[Math.round((samples.length - 1) * fraction)].toFixed(3);
};
console.log(
  `WASM ${hasReparse ? "plan+reparse" : "plan only"} ${source.length} bytes, n=${plan.length}: ` +
  `plan p50 ${pick(plan, 0.5)} ms p95 ${pick(plan, 0.95)} ms` +
  (hasReparse ? `; plan+reparse p50 ${pick(total, 0.5)} ms p95 ${pick(total, 0.95)} ms` : ""),
);
