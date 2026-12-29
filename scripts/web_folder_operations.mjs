#!/usr/bin/env node
// Two tabs use the production browser host and stores on one isolated origin.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { createServer } = await import(new URL("../apps/web/node_modules/vite/dist/node/index.js", import.meta.url));
const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const browserType = require("playwright")[values.browser];
assert.ok(browserType);
const app = fileURLToPath(new URL("../apps/web/", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
const vite = await createServer({
  root: app,
  configFile: fileURLToPath(new URL("../apps/web/vite.config.ts", import.meta.url)),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [root] } },
  plugins: [{
    name: "folder-test-page",
    configureServer(server) {
      server.middlewares.use("/folder-test", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><title>Folder operations</title>");
      });
    },
  }],
});
let browser;
try {
  await vite.listen();
  const address = vite.httpServer.address();
  const url = `http://127.0.0.1:${address.port}/folder-test`;
  browser = await browserType.launch(process.env.PKM_BROWSER_EXECUTABLE
    ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
  for (const kind of ["opfs", "indexeddb"]) {
    const context = await browser.newContext();
    try {
      const first = await context.newPage();
      const second = await context.newPage();
      const name = `folder-test-${kind}`;
      for (const page of [first, second]) {
        await page.goto(url);
        await page.evaluate(async ({ kind, name }) => {
          const { loadCore } = await import("/src/core.ts");
          const { openStore } = await import("/src/storage.ts");
          const { browserHost } = await import("/src/browser-host.ts");
          const { openWebSnapshots, withSnapshots } = await import("/src/snapshots.ts");
          const core = await loadCore("/pkm_web.wasm");
          const { store: raw } = await openStore(core, kind, name);
          const snapshots = await openWebSnapshots(name, raw.kind);
          const store = snapshots ? withSnapshots(raw, snapshots) : raw;
          window.fixture = { store, host: browserHost(core, store) };
        }, { kind, name });
      }
      const inbound = "\uFEFF[[Old/Sub/Child#Title|alias]]\r\n[child](Old/Sub/Child.md#Title)\r\n";
      const child = "\uFEFF# Title\r\n[home](../../Home.md)\r\n";
      await first.evaluate(async ({ inbound, child, kind }) => {
        const { store } = window.fixture;
        if (store.kind !== kind) throw new Error(`Unexpected store ${store.kind}`);
        const enc = new TextEncoder();
        await store.put("Home.md", enc.encode(inbound));
        await store.put("Old/Sub/Child.md", enc.encode(child));
        await store.put("Old/Sub/blob.bin", new Uint8Array([0, 255, 7]));
        await store.put("Dest/Keep.md", enc.encode("keep"));
      }, { inbound, child, kind });
      const revision = await first.evaluate(async () => (await window.fixture.store.read("Dest/Keep.md")).revision);
      await second.evaluate(() => {
        let release;
        const held = new Promise((done) => { release = done; });
        window.releaseNoteLock = release;
        return new Promise((ready) => {
          void navigator.locks.request("rust-pkm-note:Dest/Keep.md", async () => {
            ready();
            await held;
          });
        });
      });
      const editing = first.evaluate((revision) => window.fixture.store.writeIf(
        "Dest/Keep.md", new TextEncoder().encode("keep"), revision,
      ), revision);
      await second.waitForFunction(() => navigator.locks.query().then(
        ({ pending }) => pending.some((lock) => lock.name === "rust-pkm-note:Dest/Keep.md"),
      ));
      const unrelated = await second.evaluate(async () => (await window.fixture.store.readBytes("Home.md")).length);
      assert.ok(unrelated > 0);
      await second.evaluate(() => window.releaseNoteLock());
      await editing;

      const pins = () => first.evaluate(async () => (await window.fixture.host.listPinned()).map((pin) => pin.path));
      await first.evaluate(async () => { for (const path of ["Dest/Keep.md", "Old/Sub/Child.md", "Home.md"]) await window.fixture.host.pin(path); });
      const action = { kind: "move", path: "Old", new_path: "Dest/New" };
      const plan = await first.evaluate((action) => window.fixture.host.planFolder(action), action);
      assert.equal(plan.entries.length, 4);
      assert.equal(plan.links.length, 3);

      // A store in the other tab can hold the vault lock. Apply must wait
      // before it reads the reviewed state or makes its first write.
      await second.evaluate(() => {
        const { store } = window.fixture;
        let release;
        const held = new Promise((done) => { release = done; });
        window.releaseFolderLock = release;
        return new Promise((ready) => {
          window.lockDone = store.withFolders(async () => {
            ready();
            await held;
          });
        });
      });
      const applying = first.evaluate((plan) => window.fixture.host.moveFolder(plan), plan);
      await second.waitForFunction(({ kind, name }) => navigator.locks.query().then(
        ({ pending }) => pending.some((lock) => lock.name === `rust-pkm-vault:${kind}:${name}`),
      ), { kind, name });
      await second.evaluate(() => window.releaseFolderLock());
      const moved = await applying;
      const snapshot = await second.evaluate(async () => {
        const { store } = window.fixture;
        const dec = new TextDecoder("utf-8", { ignoreBOM: true });
        return {
          paths: (await store.list()).filter((path) => path !== ".frostflake/pinned.json"),
          link: dec.decode(await store.readBytes("Home.md")),
          child: dec.decode(await store.readBytes("Dest/New/Sub/Child.md")),
          blob: [...await store.readBytes("Dest/New/Sub/blob.bin")],
        };
      });
      assert.deepEqual(snapshot.paths, ["Dest/Keep.md", "Dest/New/Sub/Child.md", "Dest/New/Sub/blob.bin", "Home.md"]);
      assert.equal(snapshot.link, inbound.replaceAll("Old/", "Dest/New/"));
      assert.equal(snapshot.child, child.replace("../../Home.md", "../../../Home.md"));
      assert.deepEqual(snapshot.blob, [0, 255, 7]);
      assert.deepEqual(await pins(), ["Dest/Keep.md", "Dest/New/Sub/Child.md", "Home.md"], "a pin follows its folder, in its place");
      await second.evaluate((id) => window.fixture.host.undoFolder(id), moved.id);
      assert.deepEqual(await pins(), ["Dest/Keep.md", "Old/Sub/Child.md", "Home.md"], "and comes back with Undo");

      const stale = await first.evaluate((action) => window.fixture.host.planFolder(action), action);
      await second.evaluate(({ inbound }) => window.fixture.store.put("Home.md", new TextEncoder().encode(inbound + "external\r\n")), { inbound });
      await assert.rejects(first.evaluate((plan) => window.fixture.host.moveFolder(plan), stale), /changed/);
      const trashed = await first.evaluate(async () => {
        const { host } = window.fixture;
        return host.deleteFolder(await host.planFolder({ kind: "delete", path: "Old" }));
      });
      assert.equal(trashed.to, ".trash/Old");
      assert.deepEqual(await second.evaluate(async () => [...await window.fixture.store.readBytes(".trash/Old/Sub/blob.bin")]), [0, 255, 7]);
      await second.evaluate((id) => window.fixture.host.undoFolder(id), trashed.id);
      assert.deepEqual(await first.evaluate(() => window.fixture.store.list().then((paths) => paths.filter((path) => path !== ".frostflake/pinned.json"))), ["Dest/Keep.md", "Home.md", "Old/Sub/Child.md", "Old/Sub/blob.bin"]);
      if (kind === "opfs") {
        // Close the writing tab after a real source entry was removed,
        // leaving the pending journal for the second tab to recover.
        const plan = await first.evaluate((action) => window.fixture.host.planFolder(action), action);
        await first.evaluate(() => {
          const remove = FileSystemDirectoryHandle.prototype.removeEntry;
          FileSystemDirectoryHandle.prototype.removeEntry = async function (name, options) {
            await remove.call(this, name, options);
            if (name === "blob.bin") {
              window.sourceRemoved = true;
              await new Promise(() => {});
            }
          };
        });
        const interrupted = first.evaluate((plan) => window.fixture.host.moveFolder(plan), plan)
          .then(() => false, () => true);
        await first.waitForFunction(() => window.sourceRemoved);
        await first.close();
        assert.equal(await interrupted, true);
        assert.deepEqual(await second.evaluate(() => window.fixture.store.list().then((paths) => paths.filter((path) => path !== ".frostflake/pinned.json"))),
          ["Dest/Keep.md", "Home.md", "Old/Sub/Child.md", "Old/Sub/blob.bin"]);
        assert.deepEqual(await second.evaluate(async () => [...await window.fixture.store.readBytes("Old/Sub/blob.bin")]), [0, 255, 7]);
        assert.equal(await second.evaluate(async () => new TextDecoder("utf-8", { ignoreBOM: true })
          .decode(await window.fixture.store.readBytes("Home.md"))), inbound + "external\r\n");
      }
      console.log(`Web ${kind} two-tab folder preview, move, Trash and Undo passed.`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
}
