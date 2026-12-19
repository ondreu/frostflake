#!/usr/bin/env node
// A folder journal must die with its vault, be bound to the generation that
// wrote it, and recover the crash point where copies exist and originals do not
// yet. Runs the production storage modules in a real browser, both stores.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { createServer } = await import(new URL("../apps/web/node_modules/vite/dist/node/index.js", import.meta.url));
const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const browserType = require("playwright")[values.browser];
assert.ok(browserType, `unknown browser ${values.browser}`);
const app = fileURLToPath(new URL("../apps/web/", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
const vite = await createServer({
  root: app,
  configFile: fileURLToPath(new URL("../apps/web/vite.config.ts", import.meta.url)),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [root] } },
  plugins: [{
    name: "folder-journal-test-page",
    configureServer(server) {
      server.middlewares.use("/journal-test", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><title>Folder journal</title>");
      });
    },
  }],
});

const enc = new TextEncoder();
const X = "\uFEFF# Original\r\nline two\r\n";
const Y = "\uFEFF# After\r\nline two\r\n";
const TEMP = "\uFEFF# Temporary\r\nline two\r\n";
const UNRELATED = "\uFEFFunrelated\r\nexact bytes\r\n";
const bytes = (text) => [...enc.encode(text)];

let browser;
try {
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/journal-test`;
  browser = await browserType.launch(process.env.PKM_BROWSER_EXECUTABLE
    ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});

  async function open(page, kind, name) {
    await page.goto(url);
    await page.evaluate(async ({ kind, name }) => {
      const { loadCore } = await import("/src/core.ts");
      const { openStore, deleteStore } = await import("/src/storage.ts");
      const { browserHost } = await import("/src/browser-host.ts");
      const { encodeFolderJournal } = await import("/src/folder-storage.ts");
      const core = await loadCore("/pkm_web.wasm");
      const { store } = await openStore(core, kind, name);
      if (store.kind !== kind) throw new Error(`Unexpected store ${store.kind}`);
      window.j = {
        store, core, deleteStore, encodeFolderJournal,
        host: browserHost(core, store),
        enc: new TextEncoder(),
      };
    }, { kind, name });
  }

  async function seed(page, files) {
    await page.evaluate(async (files) => {
      for (const [path, value] of Object.entries(files)) {
        await window.j.store.put(path, new Uint8Array(value));
      }
    }, files);
  }

  // A real interrupted commit leaves a pending journal. OPFS removal of the
  // last original is where we stop; IndexedDB commits atomically, so its
  // stale-record case is covered by the generation test below.
  async function staleAfterDelete(context, kind) {
    const name = `journal-delete-${kind}`;
    const first = await context.newPage();
    try {
      await open(first, kind, name);
      await seed(first, { "Notes/A.md": bytes(X) });
      if (kind === "opfs") {
        await first.evaluate(() => {
          const remove = FileSystemDirectoryHandle.prototype.removeEntry;
          FileSystemDirectoryHandle.prototype.removeEntry = async function (entry, options) {
            if (entry === "A.md") {
              window.interrupted = true;
              await new Promise(() => {});
            }
            return remove.call(this, entry, options);
          };
        });
        const interrupted = first.evaluate(async ({ x, temp }) => {
          const { store, enc } = window.j;
          await store.withFolders((session) => session.commit({
            receipt: { id: "22222222-4111-4111-8111-111111111111", from: "Notes/A.md", to: "Notes/Temp.md" },
            changes: [
              { path: "Notes/Temp.md", before: null, after: enc.encode(temp) },
              { path: "Notes/A.md", before: enc.encode(x), after: null },
            ],
          }));
        }, { x: X, temp: TEMP }).then(() => false, () => true);
        await first.waitForFunction(() => window.interrupted);
        await first.close();
        assert.equal(await interrupted, true, "the interrupted commit must reject");
      } else {
        await first.evaluate(async ({ x, temp }) => {
          const enc = window.j.enc;
          const id = "22222222-4111-4111-8111-111111111111";
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open("journal-delete-indexeddb");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          await new Promise((resolve, reject) => {
            const tx = db.transaction("notes", "readwrite", { durability: "strict" });
            tx.objectStore("notes").put({
              generation: "gen-old",
              receipt: { id, from: "Notes/A.md", to: "Notes/Temp.md" },
              changes: [
                { path: "Notes/Temp.md", before: null, after: enc.encode(temp) },
                { path: "Notes/A.md", before: enc.encode(x), after: null },
              ],
            }, ["folder-receipt", id]);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
          db.close();
        }, { x: X, temp: TEMP });
        await first.close();
      }
    } finally {
      if (!first.isClosed()) await first.close();
    }

    const cleaner = await context.newPage();
    await cleaner.goto(url);
    await cleaner.evaluate(async ({ kind, name }) => {
      const { deleteStore } = await import("/src/storage.ts");
      await deleteStore(kind, name);
    }, { kind, name });
    await cleaner.close();

    const recreated = await context.newPage();
    try {
      await open(recreated, kind, name);
      await seed(recreated, { "Notes/Temp.md": bytes(TEMP) });
      const result = await recreated.evaluate(async ({ kind, name }) => {
        const { store } = window.j;
        await store.list(); // a store access is where recovery runs
        const pending = kind === "opfs" ? await (async () => {
          try {
            const origin = await navigator.storage.getDirectory();
            const dir = await (await origin.getDirectoryHandle(`${name}-snapshots`))
              .getDirectoryHandle("folder-operations");
            return (await (await dir.getFileHandle("pending")).getFile()).size;
          } catch { return 0; }
        })() : 0;
        return {
          temp: [...(await store.readBytes("Notes/Temp.md") ?? [])],
          original: await store.readBytes("Notes/A.md"),
          pending,
        };
      }, { kind, name });
      assert.deepEqual(result.temp, bytes(TEMP),
        "a journal from a deleted vault must not rewrite the recreated vault");
      assert.equal(result.original, null, "a deleted vault's note must not reappear");
      assert.equal(result.pending, 0, "the stale journal must be gone");
    } finally {
      await recreated.close();
    }
    console.log(`Journal dies with the ${kind} vault: passed.`);
  }

  async function otherGeneration(context, kind) {
    const name = `journal-gen-${kind}`;
    const page = await context.newPage();
    try {
      await open(page, kind, name);
      await seed(page, { "Notes/A.md": bytes(Y) });
      const id = "33333333-4111-4111-8111-111111111111";
      if (kind === "opfs") {
        await page.evaluate(async ({ name, x, y, id }) => {
          const { encodeFolderJournal } = window.j;
          const blob = encodeFolderJournal({
            generation: "gen-old",
            receipt: { id, from: "Old", to: "New" },
            changes: [{ path: "Notes/A.md", before: window.j.enc.encode(x), after: window.j.enc.encode(y) }],
          });
          const origin = await navigator.storage.getDirectory();
          const dir = await (await origin.getDirectoryHandle(`${name}-snapshots`)).getDirectoryHandle("folder-operations");
          const handle = await dir.getFileHandle("pending", { create: true });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
        }, { name, x: X, y: Y, id });
        const result = await page.evaluate(async () => {
          const { store } = window.j;
          await store.list();
          const origin = await navigator.storage.getDirectory();
          const dir = await (await origin.getDirectoryHandle("journal-gen-opfs-snapshots"))
            .getDirectoryHandle("folder-operations");
          return {
            note: [...(await store.readBytes("Notes/A.md") ?? [])],
            pending: (await (await dir.getFileHandle("pending")).getFile()).size,
          };
        });
        assert.deepEqual(result.note, bytes(Y), "a journal from another generation must not be applied");
        assert.equal(result.pending, 0, "a mismatched journal must be cleaned");
      } else {
        await page.evaluate(async ({ x, y, id }) => {
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open("journal-gen-indexeddb");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          await new Promise((resolve, reject) => {
            const tx = db.transaction("notes", "readwrite", { durability: "strict" });
            tx.objectStore("notes").put({
              generation: "gen-old",
              receipt: { id, from: "Old", to: "New" },
              changes: [{ path: "Notes/A.md", before: window.j.enc.encode(x), after: window.j.enc.encode(y) }],
            }, ["folder-receipt", id]);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
          db.close();
        }, { x: X, y: Y, id });
        const outcome = await page.evaluate(async (id) => {
          try {
            await window.j.host.undoFolder(id);
            return "resolved";
          } catch (error) {
            return error && typeof error === "object"
              ? JSON.stringify(error, Object.getOwnPropertyNames(error))
              : String(error);
          }
        }, id);
        assert.notEqual(outcome, "resolved", "a receipt from another generation must not be applied");
        assert.match(outcome, /missing/, `unexpected undo outcome: ${outcome}`);
        const note = await page.evaluate(async () => [...(await window.j.store.readBytes("Notes/A.md") ?? [])]);
        assert.deepEqual(note, bytes(Y));
      }
    } finally {
      await page.close();
    }
    console.log(`Journal bound to its ${kind} store generation: passed.`);
  }

  async function crashAfterCopyInstalled(context) {
    const name = "journal-crash-copy";
    const first = await context.newPage();
    let plan;
    let mid;
    try {
      await open(first, "opfs", name);
      await seed(first, {
        "Home.md": bytes("\uFEFF[[Old/Sub/Child#Title|alias]]\r\n[child](Old/Sub/Child.md#Title)\r\n"),
        "Old/Sub/Child.md": bytes("\uFEFF# Title\r\n[home](../../Home.md)\r\n"),
        "Old/Sub/blob.bin": [0, 255, 7],
        "Dest/Keep.md": bytes("keep"),
        "Unrelated.md": bytes(UNRELATED),
      });
      const action = { kind: "move", path: "Old", new_path: "Dest/New" };
      plan = await first.evaluate(async (action) => {
        try {
          return await window.j.host.planFolder(action);
        } catch (error) {
          const detail = error && typeof error === "object"
            ? JSON.stringify(error, Object.getOwnPropertyNames(error))
            : String(error);
          return { failure: detail };
        }
      }, action);
      assert.equal(plan.failure, undefined, `planFolder failed: ${plan.failure}`);
      assert.equal(plan.entries.length, 4);
      await first.evaluate(() => {
        const remove = FileSystemDirectoryHandle.prototype.removeEntry;
        FileSystemDirectoryHandle.prototype.removeEntry = async function (entry, options) {
          if (entry === "Child.md") {
            window.copyInstalled = true;
            window.hangInfo = { name: entry, dir: this.name };
            await new Promise(() => {});
          }
          return remove.call(this, entry, options);
        };
      });
      const applying = first.evaluate((plan) => window.j.host.moveFolder(plan), plan).then(() => false, () => true);
      await first.waitForFunction(() => window.copyInstalled);
      mid = await first.evaluate(async ({ name }) => {
        let step = "state";
        try {
        const { store } = window.j;
        const state = store.folderState;
        const origin = await navigator.storage.getDirectory();
        step = "copy";
        const hang = window.hangInfo;
        const walk = [];
        const vault = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
        let probe = vault;
        for (const part of ["Dest", "New", "Sub"]) {
          try { probe = await probe.getDirectoryHandle(part); walk.push(`${part}:ok`); }
          catch { walk.push(`${part}:missing`); break; }
        }
        if (walk.some((item) => item.endsWith("missing"))) {
          return { failure: `hang=${JSON.stringify(hang)} walk=${walk.join(",")}` };
        }
        // The store's vault lock is held by the interrupted move, so inspect
        // OPFS directly instead of asking the store for these bytes.
        const direct = async (path) => {
          let folder = vault;
          const parts = path.split("/");
          for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
          try {
            const file = await (await folder.getFileHandle(parts[parts.length - 1])).getFile();
            return [...new Uint8Array(await file.arrayBuffer())];
          } catch { return null; }
        };
        return {
          copy: await direct("Dest/New/Sub/Child.md"),
          original: await direct("Old/Sub/Child.md"),
        };
        } catch (error) {
          return { failure: `${step}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}` };
        }
      }, { name });
      assert.equal(mid.failure, undefined, `crash-point inspection failed: ${mid.failure}`);
      await first.close();
      assert.equal(await applying, true, "the interrupted move must reject");
    } finally {
      if (!first.isClosed()) await first.close();
    }
    assert.ok(mid.copy.length > 0 && mid.original.length > 0,
      "the crash point must have the copy installed while the original is still present");

    const second = await context.newPage();
    try {
      await open(second, "opfs", name);
      const result = await second.evaluate(async () => {
        const { store } = window.j;
        const dec = new TextDecoder("utf-8", { ignoreBOM: true });
        return {
          paths: await store.list(),
          home: dec.decode(await store.readBytes("Home.md")),
          child: dec.decode(await store.readBytes("Old/Sub/Child.md")),
          blob: [...(await store.readBytes("Old/Sub/blob.bin") ?? [])],
          unrelated: dec.decode(await store.readBytes("Unrelated.md")),
        };
      });
      assert.deepEqual(result.paths,
        ["Dest/Keep.md", "Home.md", "Old/Sub/Child.md", "Old/Sub/blob.bin", "Unrelated.md"]);
      assert.equal(result.home, "\uFEFF[[Old/Sub/Child#Title|alias]]\r\n[child](Old/Sub/Child.md#Title)\r\n");
      assert.equal(result.child, "\uFEFF# Title\r\n[home](../../Home.md)\r\n");
      assert.deepEqual(result.blob, [0, 255, 7]);
      assert.equal(result.unrelated, UNRELATED);
    } finally {
      await second.close();
    }
    console.log("Recovery after copy installed with originals present: passed.");
  }

  for (const kind of ["opfs", "indexeddb"]) {
    const context = await browser.newContext();
    try {
      await staleAfterDelete(context, kind);
      await otherGeneration(context, kind);
      if (kind === "opfs") await crashAfterCopyInstalled(context);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
}
