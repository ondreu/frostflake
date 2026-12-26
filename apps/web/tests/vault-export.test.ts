import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExportProgress } from "../../../packages/ui/src/vault-export-model.ts";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { writeExport, checkExport, exportVault } = await import("../src/vault-export.ts");

const text = (value: string) => new TextEncoder().encode(value);
const vault = (files: Record<string, Uint8Array>, folders: string[] = []) => ({
  list: async () => Object.keys(files),
  readBytes: async (path: string) => files[path] ?? null,
  withFolders: async (action: (session: never) => Promise<unknown>) => action({
    inventory: async () => [...folders.map((path) => ({ path, directory: true })), ...Object.keys(files).map((path) => ({ path, directory: false }))],
  } as never) as never,
});
const synthetic = () => vault({
  "Poznámka — červenec.md": text("první\r\ndruhý\r\n"), "build/out.js": text("1"), "dist/deep/app.wasm": new Uint8Array(3_000_000).fill(9),
  ".git/config": text("[core]"), ".obsidian/app.json": text("{}"), "empty.md": text(""),
  ".trash/gone.md": text("gone"), ".trash-meta/gone.json": text("{}"), "Notes/.trash/mine.md": text("mine"),
  "note.md.crswap": text("x"), ".tmp-1": text("x"),
}, ["Empty folder", "build"]);

async function run(store: ReturnType<typeof synthetic>, includeTrash: boolean, large?: number, signal = new AbortController().signal, onProgress: (now: ExportProgress) => void = () => {}) {
  const parts: Blob[] = [];
  const record = await writeExport(store, { includeTrash, onProgress, signal }, async (bytes: Uint8Array) => { parts.push(new Blob([bytes as BlobPart])); }, large);
  return { record, file: new Blob(parts) };
}
const quiet = { onProgress() {}, signal: new AbortController().signal };

/** What Python's own zipfile reads, so the format is judged by somebody else. */
async function read(file: Blob): Promise<Record<string, number>> {
  const folder = mkdtempSync(join(tmpdir(), "ff-export-"));
  try {
    writeFileSync(join(folder, "a.zip"), new Uint8Array(await file.arrayBuffer()));
    return JSON.parse(execFileSync("python3", ["-I", "-c",
      "import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:len(z.read(i)) for i in z.infolist()}))", join(folder, "a.zip")], { encoding: "utf8" }));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test("every file is in the ZIP, also in folders the backup skips; only temporary files and the Trash are not", async () => {
  const { record, file } = await run(synthetic(), false);
  const report = await checkExport(record, file, quiet);
  assert.deepEqual(report, { files: 7, size: file.size, temporary: 2, links: 0 });
  assert.deepEqual(await read(file), {
    ".git/config": 6, ".obsidian/app.json": 2, "Empty folder/": 0, "Notes/.trash/mine.md": 4, "Poznámka — červenec.md": 16,
    "build/out.js": 1, "dist/deep/app.wasm": 3_000_000, "empty.md": 0,
  });
  assert.equal((await run(synthetic(), true)).record.report.files, 9);
});

test("the 64-bit form reads back too", async () => {
  const { record, file } = await run(synthetic(), true, 5);
  await checkExport(record, file, quiet);
  assert.equal(Object.keys(await read(file)).length, 10);
});

test("a damaged or cut file does not pass", async () => {
  const { record, file } = await run(synthetic(), false);
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (const at of [3, 500, record.directory + 20, bytes.length - 3]) {
    const damaged = bytes.slice();
    damaged[at] ^= 1;
    await assert.rejects(checkExport(record, new Blob([damaged]), quiet), /did not read back/, `byte ${at}`);
  }
  await assert.rejects(checkExport(record, new Blob([bytes.slice(0, -1)]), quiet), /did not read back/);
});

test("a file renamed meanwhile is found under its new name, a deleted one is no error", async () => {
  const files: Record<string, Uint8Array> = { "a.md": text("a"), "b.md": text("b"), "c.md": text("c") };
  const store = vault(files);
  const readBytes = store.readBytes;
  store.readBytes = async (path) => {
    if (path === "a.md") { files["0 new name.md"] = files["b.md"]; delete files["b.md"]; delete files["c.md"]; }
    return readBytes(path);
  };
  const { record, file } = await run(store as never, false);
  await checkExport(record, file, quiet);
  assert.deepEqual(await read(file), { "a.md": 1, "0 new name.md": 1 });
});

test("a file that is back under its name a moment later is not missing", async () => {
  const files: Record<string, Uint8Array> = { "a.md": text("a"), "b.md": text("b") };
  const store = vault(files);
  let away = true;
  store.readBytes = async (path) => {
    if (path !== "b.md" || !away) return files[path] ?? null;
    away = false;
    return null;
  };
  let last: ExportProgress | undefined;
  const { record, file } = await run(store as never, false, undefined, undefined, (now) => { last = now; });
  assert.equal((await checkExport(record, file, quiet)).files, 2);
  assert.deepEqual(await read(file), { "a.md": 1, "b.md": 1 });
  assert.deepEqual([last!.files, last!.totalFiles], [2, 2]);
});

test("an empty file that was there before the export stays, also when the export fails", async () => {
  const removed: string[] = [];
  const pick = (name: string, lastModified: number, inside: boolean) => {
    Object.assign(globalThis, { showSaveFilePicker: async () => ({
      getFile: async () => new File([], name, { lastModified }),
      createWritable: async () => { throw new Error("no room"); },
      remove: async () => { removed.push(name); },
    }) });
    return exportVault({ ...synthetic(), holds: async () => inside } as never, { ...quiet, name: "x.zip", includeTrash: false });
  };
  try {
    const before = Date.now() - 60_000, now = Date.now() + 1000;
    await assert.rejects(pick("Draft.md", before, true), /outside the vault/);
    await assert.rejects(pick("Draft.md", now, true), /outside the vault/);
    await assert.rejects(pick("old.zip", before, false), /no room/);
    assert.deepEqual(removed, []);
    await assert.rejects(pick("new.zip", now, false), /no room/);
    assert.deepEqual(removed, ["new.zip"], "the picker's own empty file goes");
  } finally {
    Reflect.deleteProperty(globalThis, "showSaveFilePicker");
  }
});

test("it stops when asked", async () => {
  const stop = new AbortController();
  await assert.rejects(run(synthetic(), false, undefined, stop.signal, () => stop.abort()), { name: "AbortError" });
});
