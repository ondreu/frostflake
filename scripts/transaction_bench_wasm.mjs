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

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Copies text into linear memory; returns the pointer and byte length. */
function allocText(text) {
  const data = encoder.encode(text);
  const at = wasm.pkm_alloc(data.length);
  new Uint8Array(wasm.memory.buffer, at, data.length).set(data);
  return [at, data.length];
}

/** Reads the result buffer without including the read in a call timer. */
function readResult() {
  return new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
}

let source = "";
for (let index = 0; index < 5000; index += 1) {
  source += `Line ${index} mentions a pump and a [[Link|label]] with #tag/${index}.\n\n`;
}
const [blocksStatus, units] = call("pkm_blocks", source);
assert.equal(blocksStatus, 0);
// The note is ASCII: UTF-16 offsets equal byte offsets.
const hasReparse = typeof wasm.pkm_reparse_bench === "function";
const hasRawReparse = typeof wasm.pkm_reparse_bench_raw === "function";
const plan = [];
const total = [];
const copy = [];
const reparse = [];
const serialization = [];
for (let at = 0; at < source.length; at += 48) {
  const unit = units.find((candidate) => candidate.start <= at && at < candidate.end);
  const request = JSON.stringify({ steps: [{ unitHash: unit.hash, startUtf16: at, endUtf16: at, text: "x" }] });
  const started = performance.now();
  const copyStarted = performance.now();
  const [sourceAt, sourceLen] = allocText(source);
  const copyDone = performance.now();
  const [requestAt, requestLen] = allocText(request);
  const [replacementAt, replacementLen] = allocText("x");
  const inputCopy = performance.now() - copyStarted;
  const planStarted = performance.now();
  const status = wasm.pkm_plan_transaction(sourceAt, sourceLen, requestAt, requestLen);
  plan.push(performance.now() - planStarted);
  const answer = JSON.parse(decoder.decode(readResult()));
  assert.equal(status, 0);
  const patch = answer.patches[0];
  assert.equal(patch.startByte, at, JSON.stringify(answer));
  if (hasReparse) {
    const reparseStarted = performance.now();
    const rawStatus = hasRawReparse
      ? wasm.pkm_reparse_bench_raw(
        sourceAt, sourceLen, patch.startByte, patch.endByte, replacementAt, replacementLen,
      )
      : status;
    const reparseMs = performance.now() - reparseStarted;
    const fullStarted = performance.now();
    const fullStatus = wasm.pkm_reparse_bench(
      sourceAt, sourceLen, patch.startByte, patch.endByte, replacementAt, replacementLen,
    );
    const fullMs = performance.now() - fullStarted;
    const reparsed = JSON.parse(decoder.decode(readResult()));
    assert.equal(rawStatus, 0);
    assert.equal(fullStatus, 0);
    assert.ok(reparsed.nodes > 0, JSON.stringify(reparsed));
    copy.push(copyDone - copyStarted);
    reparse.push(reparseMs);
    serialization.push(Math.max(0, fullMs - reparseMs));
    // The raw call is profiling only; subtract it from the user path total.
    total.push(performance.now() - started - reparseMs);
  }
  wasm.pkm_free(sourceAt, sourceLen);
  wasm.pkm_free(requestAt, requestLen);
  wasm.pkm_free(replacementAt, replacementLen);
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
if (hasReparse) {
  console.log(
    `WASM breakdown n=${copy.length}: copy note p50 ${pick(copy, 0.5)} ms p95 ${pick(copy, 0.95)} ms; ` +
    `reparse p50 ${pick(reparse, 0.5)} ms p95 ${pick(reparse, 0.95)} ms; ` +
    `result JSON p50 ${pick(serialization, 0.5)} ms p95 ${pick(serialization, 0.95)} ms`,
  );
}
