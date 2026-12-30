// Web safety-net store under check.sh's node --test step: dedupe, byte-exact
// restore, deleted-file recovery and the write hook, without a browser.

import assert from "node:assert/strict";
import test from "node:test";
import type { NoteStore } from "../src/storage.ts";
import {
  DEFAULT_RETENTION,
  MemoryBackend,
  WebSnapshotStore,
  withSnapshots,
  lostBetween,
  sha256Hex,
} from "../src/snapshots.ts";

const v1 = new TextEncoder().encode("\uFEFF# Plan\r\nfirst\r\n");
const v2 = new TextEncoder().encode("\uFEFF# Plan\r\nsecond\r\n");
const v3 = new TextEncoder().encode("\uFEFF# Plan\r\nthird\r\n");

function fakeStore(initial: Uint8Array) {
  const files = new Map([["Plan.md", initial.slice()]]);
  return {
    files,
    kind: "memory" as const,
    name: "fake",
    list: async () => [...files.keys()],
    read: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error("missing");
      return { path, bytes, revision: await sha256Hex(bytes) };
    },
    put: async (path: string, bytes: Uint8Array) => void files.set(path, bytes.slice()),
    remove: async (path: string) => void files.delete(path),
    renameIf: async () => undefined,
    writeIf: async (path: string, bytes: Uint8Array) => void files.set(path, bytes.slice()),
    removeIf: async (path: string) => void files.delete(path),
    edit: async () => ({ note: { path: "Plan.md" }, conflict: null }) as never,
    filesMeta: async () => [],
    readBytes: async (path: string) => files.get(path)?.slice() ?? null,
  };
}

test("three writes restore byte for byte and identical bytes dedupe", async () => {
  const store = new WebSnapshotStore(new MemoryBackend());
  let at = 1_000;
  for (const bytes of [v1, v2, v2, v3]) {
    await store.record("Plan.md", bytes, "edit", at++, "t", false);
  }
  const rows = await store.list("Plan.md");
  assert.equal(rows.length, 3);
  assert.deepEqual(await store.bytes(rows.at(-1)!), v1);
  assert.deepEqual(await store.bytes(rows[0]), v3);
  assert.equal(await store.storageUsed(), v1.length + v2.length + v3.length);
});

test("a file deleted outside the app is recoverable from its tombstone", async () => {
  const store = new WebSnapshotStore(new MemoryBackend());
  await store.record("Outside/Note.md", v1, "external", 5_000, "t", true);
  const deleted = await store.recentlyDeleted();
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].path, "Outside/Note.md");
  assert.equal(deleted[0].hash, await sha256Hex(v1));
});

test("pruning keeps the last copy of a recently deleted file under a tiny cap", async () => {
  const store = new WebSnapshotStore(new MemoryBackend());
  const now = 1_000_000_000_000;
  const day = 86_400_000;
  await store.record("Gone.md", v1, "edit", now - 20 * day, "old", false);
  await store.record("Gone.md", v1, "external", now - 2 * day, "deleted", true);
  await store.prune({ ...DEFAULT_RETENTION, maxBytes: 1 }, now);
  const rows = await store.list("Gone.md");
  assert.ok(rows.length > 0);
  assert.deepEqual(await store.bytes(rows[0]), v1);
});

test("the note-store hook snapshots the old bytes before each write", async () => {
  const fake = fakeStore(v1);
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  let at = 0;
  const hooked = withSnapshots(fake as never, snapshots, () => ({ at: at++, time: "t" }));
  await hooked.put("Plan.md", v2);
  await hooked.remove("Plan.md");
  const rows = await snapshots.list("Plan.md");
  assert.equal(rows.length, 2);
  assert.deepEqual(await snapshots.bytes(rows[1]), v1);
  assert.equal(rows[0].deleted, true);
  assert.deepEqual(await snapshots.bytes(rows[0]), v2);
  assert.equal((await snapshots.recentlyDeleted()).length, 1);
});


// A browser note store is a class. Spreading one loses its prototype
// methods, so the hook must preserve them and their `this` binding.
class ClassStore {
  readonly kind = "memory" as const;
  readonly name = "class-store";
  private inner = fakeStore(v1);
  files() {
    return Promise.resolve([{ path: "Plan.md", size: v1.length, modified: null }]);
  }
  readBytes(path: string) { return this.inner.readBytes(path); }
  put(path: string, bytes: Uint8Array) { return this.inner.put(path, bytes); }
  writeIf(path: string, bytes: Uint8Array, expected: string | null) {
    return this.inner.writeIf(path, bytes, expected);
  }
  remove(path: string) { return this.inner.remove(path); }
  removeIf(path: string, expected: string) { return this.inner.removeIf(path, expected); }
  renameIf(from: string, to: string, expected: string) {
    return this.inner.renameIf(from, to, expected);
  }
  edit(request: Parameters<NoteStore["edit"]>[0]) { return this.inner.edit(request); }
}

test("the write hook keeps a class store's prototype methods bound", async () => {
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  const hooked = withSnapshots(new ClassStore() as never, snapshots) as unknown as ClassStore;
  assert.deepEqual(await hooked.files(), [{ path: "Plan.md", size: v1.length, modified: null }]);
  await hooked.put("Plan.md", v2);
  assert.deepEqual(await hooked.readBytes("Plan.md"), v2);
  const rows = await snapshots.list("Plan.md");
  assert.deepEqual(await snapshots.bytes(rows[0]), v1);
});


test("the write hook honours a monkey-patched store method", async () => {
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  const hooked = withSnapshots(new ClassStore() as never, snapshots) as unknown as ClassStore & {
    put: (path: string, bytes: Uint8Array) => Promise<void>;
  };
  let calls = 0;
  hooked.put = async () => { calls += 1; };
  await hooked.put("Plan.md", v2);
  assert.equal(calls, 1, "an override installed on the wrapper must be used");
});

test("a patched edit runs once and can delegate to the original", async () => {
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  const hooked = withSnapshots(new ClassStore() as never, snapshots) as unknown as ClassStore & {
    edit: NoteStore["edit"];
  };
  const original = hooked.edit.bind(hooked);
  let calls = 0;
  hooked.edit = async (request) => {
    calls += 1;
    if (calls > 2) throw new Error("the hook recursed through the patched edit");
    return original(request);
  };
  await hooked.edit({ path: "Plan.md", revision: "r0", patches: [] });
  assert.equal(calls, 1, "the patched edit must not recurse through the hook");
});

const DAY = 86_400_000;
const keepAll = async (store: WebSnapshotStore, path: string, versions: Uint8Array[], from = 1_000) => {
  for (let i = 0; i + 1 < versions.length; i += 1) await store.keep(path, versions[i], await sha256Hex(versions[i + 1]), from + i * DAY, "t");
};

test("the original of a file written over comes back byte for byte after edits, pruning and a new name", async () => {
  const store = new WebSnapshotStore(new MemoryBackend());
  const versions = [v1, v2, v3, new Uint8Array([1, 2, 3])];
  await keepAll(store, "a.pdf", versions);
  await store.prune(DEFAULT_RETENTION, 1_000 + 4000 * DAY);
  for (const path of ["a.pdf", "renamed.pdf"]) {
    const rows = await store.lineage(path, await sha256Hex(versions[3]));
    const originals = rows.filter(({ kind }) => kind === "original");
    assert.equal(originals.length, 1, path);
    assert.deepEqual(await store.bytes(originals[0]), v1, path);
  }
  assert.deepEqual(await store.lineage("other.pdf", await sha256Hex(new Uint8Array([9]))), []);
});

test("a version that cannot be stored whole is refused, and what an earlier try left does not count", async () => {
  const backend = new MemoryBackend();
  const store = new WebSnapshotStore(backend);
  const hash = await sha256Hex(v1);
  await backend.writeBlob(hash, new Uint8Array());
  // This backend keeps the first bytes of a name, as a full disk would.
  await assert.rejects(store.keep("a.pdf", v1, "next", 1, "t"));
  const full = new MemoryBackend();
  full.writeBlob = async () => { throw new DOMException("full", "QuotaExceededError"); };
  await assert.rejects(new WebSnapshotStore(full).keep("a.pdf", v1, "next", 1, "t"));
  assert.deepEqual(await new WebSnapshotStore(full).list("a.pdf"), []);
});

test("the write hook leaves a version alone that its caller has kept, also where none can be", async () => {
  const backend = new MemoryBackend();
  backend.writeBlob = async () => { throw new Error("full"); };
  const inner = fakeStore(v1);
  const hooked = withSnapshots(inner as never, new WebSnapshotStore(backend));
  await assert.rejects(hooked.writeIf("Plan.md", v2, "r"));
  assert.deepEqual(inner.files.get("Plan.md"), v1);
  await hooked.writeIf("Plan.md", v2, "r", true);
  assert.deepEqual(inner.files.get("Plan.md"), v2);
});

test("an hour of saves leaves few versions, and no deleted text out of them", async () => {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const encode = (value: string) => new TextEncoder().encode(value);
  const filler = "Some words that nobody touches.\n\n".repeat(1500);
  let second = 0;
  const fake = fakeStore(encode(filler));
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  const store = withSnapshots(fake as never, snapshots, () => ({ at: (second += 1) * 1000, time: "t" }));
  let written = filler;
  let removed = 0;
  // The note is written by the fake store's own method: the hook is what counts.
  const save = async (next: string) => {
    const now = text(fake.files.get("Plan.md")!);
    let same = 0;
    while (same < now.length && now[same] === next[same]) same += 1;
    removed += now.length - same;
    await store.edit({ path: "Plan.md", expectedRevision: "r", typing: true, patches: [{ startByte: 0, endByte: now.length, replacement: next }] });
    await fake.put("Plan.md", encode(next));
  };
  const deleted: string[] = [];
  for (let word = 0; word < 720; word += 1) {
    const before = written;
    await save(`${before}word${word} teh`);
    await save(`${before}word${word} the `);
    if (word % 144 === 100) {
      deleted.push(`A paragraph about ${word}, thought better of.`);
      await save(`${before}${deleted.at(-1)}`);
    } else await save(`${before}word${word} the cat`);
    await save(`${before}word${word} the cat sat`);
    written = `${before}word${word} the cat sat. `;
    await save(written);
  }
  const rows = await snapshots.list("Plan.md");
  assert.ok(rows.length >= 30 && rows.length <= 31 + removed / 16, `${rows.length} versions of ${second} saves, ${removed} bytes deleted`);
  const kept = await Promise.all(rows.map(async (row) => text(await snapshots.bytes(row))));
  for (const paragraph of deleted) assert.ok(kept.some((version) => version.includes(paragraph)), `${paragraph} is in no version`);
  await store.remove("Plan.md");
  assert.equal(text(await snapshots.bytes((await snapshots.list("Plan.md"))[0])), written, "a delete is always kept");
});

test("a save as patches is read as what it takes out", async () => {
  const fake = fakeStore(new TextEncoder().encode("Start. "));
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  let at = 1;
  const store = withSnapshots(fake as never, snapshots, () => ({ at: at++, time: "t" }));
  const edit = (startByte: number, endByte: number, replacement: string) =>
    store.edit({ path: "Plan.md", expectedRevision: "r", typing: true, patches: [{ startByte, endByte, replacement }] });
  await edit(7, 7, "A sentence that goes again.");
  fake.files.set("Plan.md", new TextEncoder().encode("Start. A sentence that goes again."));
  await edit(34, 34, " More.");
  assert.equal((await snapshots.list("Plan.md")).length, 1, "writing on");
  await edit(7, 34, "");
  assert.equal((await snapshots.list("Plan.md")).length, 2, "text taken out");
});

/** Saves `texts` one after the other as an editor does, each through a store of its own (another tab, a reload), and says what is kept. */
async function keptOf(texts: string[], request: { typing?: boolean } = { typing: true }, writer: "app" | "sync" = "app") {
  const encode = (value: string) => new TextEncoder().encode(value);
  const fake = fakeStore(encode(texts[0]));
  const backend = new MemoryBackend();
  let at = 0;
  for (const next of texts.slice(1)) {
    const store = withSnapshots(fake as never, new WebSnapshotStore(backend), () => ({ at, time: "t" }), writer);
    at += 1000;
    // Twice, as a save that did not go through is tried again: it counts once.
    for (let time = 0; time < 2; time += 1) {
      const now = fake.files.get("Plan.md")!;
      if (writer === "app") await store.edit({ path: "Plan.md", expectedRevision: "r", ...request, patches: [{ startByte: 0, endByte: now.length, replacement: next }] });
      else if (time === 1) await store.writeIf("Plan.md", encode(next), "r");
    }
    await fake.put("Plan.md", encode(next));
  }
  const snapshots = new WebSnapshotStore(backend);
  return Promise.all((await snapshots.list("Plan.md")).map(async (row) => new TextDecoder().decode(await snapshots.bytes(row))));
}

test("what was written and deleted in between is counted, and what the older text has is not", () => {
  const lost = (kept: string, now: string, next: string) => {
    const [a, b, c] = [kept, now, next].map((text) => new TextEncoder().encode(text));
    return lostBetween(a, b, c);
  };
  assert.equal(lost("One.\n", "One. Two.\n", "One. Two. Six.\n"), 0);
  assert.equal(lost("One.\n", "One. Two.\n", "One. Tw\n"), 2);
  assert.equal(lost("One. Two.\n", "One. Two. Six.\n", "One. Two.\n"), 5);
  assert.equal(lost("no on o n\n", "no on o n\non\n", "no on o n\n"), 3);
  assert.equal(lost("Go on. teh", "Go on. the cat. teh", "Go on. the cat. t"), 2);
  const long = "A sentence of the older text that is long enough. ";
  assert.equal(lost(long, `${long}More.`, " More."), 0);
});

test("several short deletions in one save are a version", async () => {
  const note = (a: string, b: string, c: string) => `One${a}.\nTwo.\nSix${b}.\nTen.\nEnd${c}.\n`;
  const full = note(" red pump", " big valve", " old seal");
  const kept = await keptOf([note("", "", ""), full, `${full}More.\n`, `${note("", "", "")}More.\n`]);
  assert.ok(kept.some((version) => version.includes(full)), JSON.stringify(kept));
});

test("text deleted slowly is in a version but for a few letters", async () => {
  const sentence = "The valve in the cellar must be closed before the frost comes.";
  for (const writer of ["app", "sync"] as const) for (const step of [1, 3, 7, 15]) {
    const texts = ["Start. ", `Start. ${sentence}`];
    for (let left = sentence.length; left > 0;) {
      left = Math.max(0, left - step);
      texts.push(`Start. ${sentence.slice(0, left)}`);
    }
    const kept = await keptOf(texts, { typing: true }, writer);
    const most = Math.max(...kept.map((version) => version.length)) - "Start. ".length;
    assert.ok(sentence.length - most < 16, `${step} a save: ${most} of ${sentence.length} letters are kept`);
    assert.ok(kept.length <= 3, `${step} a save: ${kept.length} versions`);
  }
});

test("what a restore or an agent's edit replaces is always a version", async () => {
  const texts = ["Start.", "Start. One.", "Start. One. Two.", "Start. One. Two. Six."];
  assert.deepEqual(await keptOf(texts), ["Start."], "someone typing");
  assert.deepEqual(await keptOf(texts, {}), texts.slice(0, 3).reverse());
  const fake = fakeStore(new TextEncoder().encode("Start."));
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  let at = 0;
  const store = withSnapshots(fake as never, snapshots, () => ({ at: at++, time: "t" }));
  for (const text of ["Start. A", "Start. AB", "Start. ABC"]) await store.writeIf("Plan.md", new TextEncoder().encode(text), "r");
  assert.equal((await snapshots.list("Plan.md")).length, 3);
});

test("older versions get sparser, the newest days stay whole, and their bytes go", async () => {
  const backend = new MemoryBackend();
  const store = new WebSnapshotStore(backend);
  const day = 86_400_000;
  const now = 20_000 * day;
  for (let step = 800; step > 0; step--) {
    const text = new TextEncoder().encode(`version ${String(step).padStart(4, "0")}`);
    await store.record("Plan.md", text, "edit", now - step * day / 2, "t", false);
  }
  const count = async (from: number, to: number) => (await store.list("Plan.md"))
    .filter(({ at }) => now - at >= from * day && now - at < to * day).length;
  const report = await store.prune(DEFAULT_RETENTION, now);
  assert.equal(await count(0, 7), 13);
  assert.equal(await count(8, 90), 82);
  assert.ok(await count(91, 401) >= 10 && await count(91, 401) <= 12);
  const left = await store.list("Plan.md");
  assert.equal(report.recordsRemoved, 800 - left.length);
  assert.equal(await store.storageUsed(), 12 * left.length);
  for (const row of left) await store.bytes(row);
  const gone = await sha256Hex(new TextEncoder().encode("version 0799"));
  assert.equal(await backend.hasBlob(gone), left.some(({ hash }) => hash === gone));
  assert.ok(left.some(({ at }) => at === now - 50 * day), "of a day, the first");
  assert.equal((await store.prune(DEFAULT_RETENTION, now)).recordsRemoved, 0);

  await store.prune({ ...DEFAULT_RETENTION, maxBytes: 12 * 40 }, now);
  assert.equal((await store.list("Plan.md")).length, 40);
  assert.equal(await count(0, 7), 13);
});
