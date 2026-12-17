// Calls the lazily loaded import module (pkm_import.wasm) the way
// apps/web/src/core.ts does: no imports, plain linear-memory ABI, and a
// length-prefixed `[u32 json_len][JSON][byte blob]` result. The shapes are
// pinned against the native import fixtures so desktop, MCP and web cannot
// disagree.
// Usage: node scripts/web_import_abi.mjs WASM_FILE
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_import.wasm");
const module = await WebAssembly.compile(bytes);
assert.equal(WebAssembly.Module.imports(module).length, 0, "the import module must have no imports");
const { exports: wasm } = await WebAssembly.instantiate(module, {});
for (const name of [
  "pkm_alloc", "pkm_free", "pkm_result_ptr", "pkm_result_len",
  "pkm_import_preview", "pkm_import_prepare", "pkm_import_report",
]) {
  assert.equal(typeof wasm[name], "function", `the module must export ${name}`);
}

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));

function call(name, inputs) {
  const allocations = inputs.map((bytes) => {
    const ptr = wasm.pkm_alloc(bytes.length);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  });
  let status;
  const args = allocations.flat();
  try {
    status = name === "pkm_import_prepare"
      ? wasm.pkm_import_prepare(args[0], args[1], args[2], args[3], args[4], args[5])
      : name === "pkm_import_report"
        ? wasm.pkm_import_report(args[0], args[1], args[2], args[3], args[4], args[5])
        : wasm.pkm_import_preview(args[0], args[1], args[2], args[3]);
  } finally {
    for (const [ptr, len] of allocations) wasm.pkm_free(ptr, len);
  }
  const raw = new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice();
  const len = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
  assert.ok(len <= raw.length - 4, "the result prefix is in range");
  return [status, JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + len))), raw.subarray(4 + len)];
}

function manifest(entries, destination = "Imported notes") {
  const blobParts = [];
  const manifestEntries = entries.map(([path, text]) => {
    const offset = blobParts.reduce((sum, part) => sum + part.length, 0);
    const bytes = new TextEncoder().encode(text);
    blobParts.push(bytes);
    return { path, size: bytes.length, offset, len: bytes.length };
  });
  const length = blobParts.reduce((sum, part) => sum + part.length, 0);
  const blob = new Uint8Array(length);
  let at = 0;
  for (const part of blobParts) { blob.set(part, at); at += part.length; }
  return [encode({ source: "Picked", kind: "folder", destination, entries: manifestEntries }), blob];
}

// Preview: the exact Probe / ImportPlan field names as desktop.
let [status, preview] = call("pkm_import_preview", manifest([
  ["Docs/Same.md", "First\n"],
  ["Notes/Same.md", "Second\n"],
  ["a.png", ""],
]));
assert.equal(status, 0, JSON.stringify(preview));
assert.equal(preview.probe.source, "Picked");
assert.equal(preview.probe.kind, "plain_markdown");
assert.equal(preview.probe.counts.notes, 2);
assert.equal(preview.probe.counts.attachments, 1);
assert.equal(preview.plan.destination, "Imported notes");
assert.equal(preview.plan.report_path, "_Import report.md");
assert.ok(preview.plan.files.some((file) => file.destination === "Notes/Same 1.md"));

// Prepare: the byte map is length-prefixed, never JSON/base64.
const [prepManifest, prepBlob] = manifest([["Note.md", "# Note\r\n"]]);
[status, preview] = call("pkm_import_preview", [prepManifest, prepBlob]);
assert.equal(status, 0);
const [prepStatus, prepared, preparedBytes] = call("pkm_import_prepare", [
  prepManifest, prepBlob, encode(preview.plan),
]);
assert.equal(prepStatus, 0, JSON.stringify(prepared));
assert.equal(prepared.files.length, 1);
assert.equal(prepared.files[0].bytes_offset, 0);
assert.equal(new TextDecoder().decode(preparedBytes.subarray(0, prepared.files[0].bytes_len)), "# Note\r\n");

// A stale expected plan is refused with status 5; nothing is written.
const [changedManifest, changedBlob] = manifest([
  ["Note.md", "# Two\n"], ["Extra.md", "# Extra\n"],
]);
let [staleStatus, stale] = call("pkm_import_prepare", [
  changedManifest, changedBlob, encode(preview.plan),
]);
assert.equal(staleStatus, 5);
assert.equal(stale.error, "refused");
assert.match(stale.message, /stale/);

// Malformed JSON and unsafe manifest paths are refused before planning.
[status] = call("pkm_import_preview", [new TextEncoder().encode("not json"), new Uint8Array(0)]);
assert.equal(status, 5);
const unsafe = manifest([["../escape.md", "x"]]);
[status] = call("pkm_import_preview", unsafe);
assert.equal(status, 5);

// Report: the native RunResult shape and the same report text.
const [writeStatus, run] = call("pkm_import_report", [
  encode(preview.plan), encode([]), encode(["Note.md"]),
]);
assert.equal(writeStatus, 0, JSON.stringify(run));
assert.equal(run.destination, "Imported notes");
assert.equal(run.notes_written, 2); // one note plus the report
assert.equal(run.attachments_written, 0);
assert.equal(run.report_path, "_Import report.md");
assert.match(run.report_text, /# Import report/);
assert.match(run.report_text, /Note\.md/);

// Hidden paths and declared sizes are decided in wasm with no note bytes.
const mib = 1024 * 1024;
const declaredEntries = [
  { path: ".obsidian/app.json", size: 4 },
  { path: ".git/HEAD", size: 8 },
  { path: ".hidden/note.md", size: 8 },
  { path: "Thumbs.db", size: 8 },
  { path: "Note.md", size: 10 * mib },
  { path: "oversized.md", size: 10 * mib + 1 },
  { path: "oversized.png", size: 10 * mib + 1 },
];
for (let at = 0; at < 20; at++) declaredEntries.push({ path: `att-${at}.png`, size: 10 * mib });
const declaredManifest = encode({
  source: "Picked", kind: "folder", destination: "New vault", entries: declaredEntries,
});
let [hiddenStatus, hiddenPreview] = call("pkm_import_preview", [declaredManifest, new Uint8Array(0)]);
assert.equal(hiddenStatus, 0, JSON.stringify(hiddenPreview));
assert.equal(hiddenPreview.probe.kind, "obsidian_vault");
assert.equal(hiddenPreview.plan.files.length, 20);
for (const [path, reason] of [
  [".obsidian/app.json", "hidden_or_system"], [".git/HEAD", "hidden_or_system"],
  [".hidden/note.md", "hidden_or_system"], ["Thumbs.db", "hidden_or_system"],
  ["oversized.md", "too_large"], ["oversized.png", "too_large"],
  ["att-19.png", "size_limit"],
]) {
  assert.ok(hiddenPreview.plan.skipped.some((skip) => skip.path === path && skip.reason === reason),
    `${path} should be ${reason}: ${JSON.stringify(hiddenPreview.plan.skipped)}`);
}
const [hiddenPrepStatus, hiddenPrepared] = call("pkm_import_prepare", [
  declaredManifest, new Uint8Array(0), encode(hiddenPreview.plan),
]);
assert.equal(hiddenPrepStatus, 0, JSON.stringify(hiddenPrepared));
assert.equal(hiddenPrepared.files.length, 20);
assert.ok(hiddenPrepared.files.filter((file) => file.kind === "attachment")
  .every((file) => file.bytes_offset === null), "attachment bytes must stay in the browser");

const prefilledUnsafe = encode({
  source: "Picked", kind: "folder", destination: "New vault",
  entries: [{ path: "../escape.md", size: 1, skip: "unreadable" }],
});
[status] = call("pkm_import_preview", [prefilledUnsafe, new Uint8Array(0)]);
assert.equal(status, 5, "a skipped entry path must still be validated");

console.log("web_import_abi: import ABI and parity OK");
