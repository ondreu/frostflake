import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fetchChecked, MODEL_CACHE, MODEL_FILES, searchModel } from "../src/search-model.ts";
import { Meaning, modelPool, pack, similarity } from "../src/search-meaning.ts";
import type { PassageVector } from "../src/search-vectors.ts";

const never = new AbortController().signal;
const serve = (body: Uint8Array | string, status = 200) => (async () => new Response(body as BodyInit, { status })) as typeof fetch;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("the browser downloads the very files the desktop pins", () => {
  const rust = readFileSync(new URL("../../../crates/pkm-embed/src/lib.rs", import.meta.url), "utf8").replaceAll("_", "");
  for (const { url, bytes, sha256 } of MODEL_FILES) {
    assert.match(url, /^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\//);
    const [, commit] = /resolve\/([0-9a-f]{40})\//.exec(url)!;
    assert.ok(rust.includes(commit) && rust.includes(sha256) && rust.includes(String(bytes)), url);
  }
});

test("a download counts its bytes and is kept only when its hash is the pinned one", async () => {
  const seen: number[] = [];
  const good = await fetchChecked({ url: "x", bytes: 5, sha256: sha("model") }, never, (count) => seen.push(count), serve("model"));
  assert.equal(await good.text(), "model");
  assert.equal(seen.at(-1), 5);
  await assert.rejects(fetchChecked({ url: "x", bytes: 5, sha256: sha("model") }, never, () => {}, serve("m0del")), { why: "wrong_file" });
  await assert.rejects(fetchChecked({ url: "x", bytes: 5, sha256: sha("model") }, never, () => {}, serve("mod")), { why: "wrong_file" });
  await assert.rejects(fetchChecked({ url: "x", bytes: 5, sha256: sha("model") }, never, () => {}, serve("model and more")), { why: "wrong_file" });
  await assert.rejects(fetchChecked({ url: "x" }, never, () => {}, serve("no", 404)), { why: "network" });
  await assert.rejects(fetchChecked({ url: "x" }, never, () => {}, (async () => { throw new TypeError("offline"); }) as typeof fetch), { why: "network" });
});

test("the model comes only when asked, is kept only whole and checked, and goes when removed", async () => {
  const kept = new Map<string, Map<string, Response>>();
  const cache = (name: string) => {
    if (!kept.has(name)) kept.set(name, new Map());
    const held = kept.get(name)!;
    return { match: async (url: string) => held.get(url)?.clone(), put: async (url: string, response: Response) => { await onPut(); held.set(url, response); },
      keys: async () => [...held.keys()].map((url) => ({ url })), delete: async (url: string) => held.delete(url) };
  };
  Object.assign(globalThis, { Worker: class {}, caches: { has: async (name: string) => kept.has(name), open: async (name: string) => cache(name), delete: async (name: string) => kept.delete(name) } });
  let body = "wrong";
  let onPut = async () => {};
  let onOpen = async () => {};
  const asked: string[] = [];
  const workers: { ended: boolean }[] = [];
  let given = 0;
  let forgot = 0;
  const desk = { read: () => ({ done: 1, total: 1 }), setModel: (give: unknown) => { if (give) given += 1; }, meaning: async () => ({ hits: [], read: { done: 1, total: 1 } }) };
  const model = searchModel(desk as never, "v", {
    runtime: { url: "https://app/pkm_model.wasm", bytes: 3 }, files: [{ url: "https://hub/model", bytes: 5, sha256: sha("model") }], workers: 1,
    forget: async () => { forgot += 1; },
    get: (async (url: string) => { asked.push(url); return new Response(url.endsWith("wasm") ? "run" : body); }) as typeof fetch,
    start: () => {
      const worker = { ended: false, onmessage: null as null | ((event: unknown) => void), terminate() { worker.ended = true; }, postMessage() { void onOpen().then(() => worker.onmessage!({ data: { opened: true } })); } };
      workers.push(worker);
      return worker as never;
    },
  })!;
  const settled = async () => { for (;;) { const status = await model.status(); if (status.state !== "downloading" && status.state !== "opening") return status; await new Promise((resolve) => setTimeout(resolve, 1)); } };

  assert.deepEqual(await model.status(), { state: "missing", bytes: 8, done: 0, from: "huggingface.co", read: { done: 1, total: 1 }, error: null });
  assert.equal(await model.find("huts", null, false), null, "without the model search by meaning has no answer, and no error");
  assert.deepEqual(asked, [], "nothing is fetched before the user asks");

  await model.download();
  assert.equal((await settled()).error, "wrong_file");
  assert.equal(kept.has(MODEL_CACHE), false, "a wrong file is not kept, and neither are the others");
  assert.equal(workers.length, 0);

  body = "model";
  await model.download();
  const ready = await settled();
  assert.deepEqual([ready.state, ready.done, ready.error], ["ready", 8, null]);
  assert.equal(given, 1);
  assert.ok(await model.find("huts", null, false));

  await model.remove();
  assert.equal(kept.has(MODEL_CACHE), false);
  assert.equal(workers[0].ended, true);
  assert.equal(forgot, 1);
  assert.equal((await model.status()).state, "missing");

  // Cancel counts to the very end: while the files are written, and while the model opens.
  for (const late of ["put", "open"]) {
    given = 0;
    const before = workers.length;
    const cancel = async () => { await model.cancel(); };
    if (late === "put") onPut = cancel; else { onPut = async () => {}; onOpen = cancel; }
    await model.download();
    const status = await settled();
    assert.deepEqual([status.state, status.error], ["missing", null], late);
    assert.equal(kept.has(MODEL_CACHE), false, `${late}: nothing is kept`);
    assert.ok(workers.slice(before).every(({ ended }) => ended), `${late}: nothing runs`);
    if (late === "put") assert.equal(workers.length, before, "the model is not opened");
  }
});

test("a packed vector is nearly as similar as the whole one", () => {
  const vector = Float32Array.from({ length: 384 }, (_, at) => Math.sin(at * 1.7) / 14);
  const length = Math.hypot(...vector);
  const unit = vector.map((value) => value / length);
  assert.ok(Math.abs(similarity(unit, pack(unit)) - 1) < 0.01);
});

test("a question goes before the notes that wait for the model", async () => {
  const order: string[] = [];
  const port = { onmessage: null as never, postMessage(this: { onmessage: (event: unknown) => void }, { id, text }: { id: number; text: string }) {
    order.push(text);
    setTimeout(() => this.onmessage({ data: { id, vector: new Float32Array([1]) } }), 1);
  } };
  const embed = modelPool([port as never]);
  await Promise.all([embed("note 1", false), embed("note 2", false), embed("question", true)]);
  assert.deepEqual(order, ["note 1", "question", "note 2"]);
});

test("each passage is read once: an edit reads only what changed, and a removed note is forgotten", async () => {
  const notes = new Map([["a.md", ["one", "two"]], ["b.md", ["three"]]]);
  const saved = new Map<string, PassageVector[]>();
  const embedded: string[] = [];
  let told = { done: 0, total: 0 };
  const core = {
    findPassages: (path: string) => (notes.get(path) ?? []).map((chunk, at) => ({ key: chunk, start: at, end: at + 1, chunk })),
    findWords: (query: string) => query,
    findMeaning: (_: unknown, __: boolean, scored: [string, number, number, number][]) => scored.map(([path]) => ({ path })),
  };
  const store = { get: async (path: string) => saved.get(path) ?? [], put: async (path: string, passages: PassageVector[]) => { saved.set(path, passages); }, remove: async (path: string) => { saved.delete(path); } };
  const embed = async (text: string) => { embedded.push(text); return new Float32Array([text === "two" || text === "ask" ? 1 : 0, 0.1]); };
  const done = async () => { for (let turn = 0; turn < 200 && told.done < told.total; turn += 1) await new Promise((resolve) => setTimeout(resolve, 2)); };
  const meaning = new Meaning(core as never, embed, store, (read) => { told = read; });
  meaning.changed(["a.md", "b.md"], []);
  await done();
  assert.deepEqual([...embedded].sort(), ["one", "three", "two"]);
  assert.deepEqual(told, { done: 2, total: 2 });
  const { hits } = await meaning.find({ query: "ask" } as never, false);
  assert.equal(hits[0].path, "a.md");
  embedded.length = 0;
  notes.set("a.md", ["one", "changed"]);
  meaning.changed(["a.md"], []);
  await done();
  assert.deepEqual(embedded, ["changed"]);
  meaning.changed([], ["b.md"]);
  assert.equal(saved.has("b.md"), false);
  meaning.end();
  // The next start reads what was kept.
  embedded.length = 0;
  const again = new Meaning(core as never, embed, store, (read) => { told = read; });
  again.changed(["a.md"], []);
  await done();
  assert.deepEqual(embedded, []);
  again.end();
});
