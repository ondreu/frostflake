#!/usr/bin/env node
// Safety-net web journey on both browser stores: three edits, byte-exact
// restore of the first version, and recovery of a file deleted outside the
// trash path. Runs the production TS module through the Vite dev server so
// OPFS and IndexedDB are the real browser implementations.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" } },
});
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const playwright = require("playwright");
const { createServer } = require("vite");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);

const first = [239, 187, 191, 35, 32, 80, 108, 97, 110, 13, 10, 102, 105, 114, 115, 116, 13, 10];
const second = [35, 32, 80, 108, 97, 110, 10, 115, 101, 99, 111, 110, 100, 10];
const third = [35, 32, 80, 108, 97, 110, 10, 116, 104, 105, 114, 100, 10];
const gone = [100, 101, 108, 101, 116, 101, 100, 32, 111, 117, 116, 115, 105, 100, 101, 10];

const server = await createServer({
  root: webRoot,
  configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
});
await server.listen();
const address = server.httpServer.address();
const url = `http://127.0.0.1:${address.port}/`;
const browser = await browserType.launch();
try {
  for (const kind of ["opfs", "indexeddb"]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    const result = await page.evaluate(
      async ({ kind, first, second, third, gone }) => {
        const module = await import("/src/snapshots.ts");
        const bytes = (values) => new Uint8Array(values);
        const backend =
          kind === "opfs"
            ? await module.OpfsBackend.open(`safety-net-${kind}`)
            : await module.IndexedDbBackend.open(`safety-net-${kind}`);
        const store = new module.WebSnapshotStore(backend);
        let at = 1_000;
        for (const value of [first, second, third]) {
          await store.record("Plan.md", bytes(value), "edit", at++, "t", false);
        }
        const rows = await store.list("Plan.md");
        const restored = Array.from(await store.bytes(rows.at(-1)));
        await store.record("Gone.md", bytes(gone), "external", at++, "t", true);
        const deleted = await store.recentlyDeleted();
        const goneRows = await store.list("Gone.md");

        // The host wrapper makes a restore an ordinary revision-checked
        // write, so it is snapshotted and can be undone byte for byte.
        let note = { bytes: bytes(first), revision: "r0" };
        const fake = {
          kind: backend.kind,
          name: `journey-${kind}`,
          current: () => ({ bytes: note.bytes.slice(), revision: note.revision }),
          readBytes: async () => note.bytes.slice(),
          put: async () => undefined,
          writeIf: async (_path, value, expected) => {
            if (expected !== note.revision) throw new Error("stale revision");
            note = { bytes: value.slice(), revision: `r${note.revision.slice(1)}x` };
            return { path: "Plan.md", revision: note.revision };
          },
          // The wrapper binds the whole NoteStore surface, even when this
          // journey only exercises writes.
          remove: async () => undefined,
          removeIf: async () => undefined,
          renameIf: async () => undefined,
          edit: async () => ({ path: "Plan.md", revision: note.revision }),
        };
        const hooked = module.withSnapshots(fake, store, () => ({ at: at++, time: "t" }));
        await hooked.writeIf("Plan.md", bytes(second), fake.current().revision);
        await hooked.writeIf("Plan.md", bytes(third), fake.current().revision);
        const beforeRestore = fake.current();
        await hooked.writeIf("Plan.md", bytes(first), fake.current().revision);
        const restoredByWrite = fake.current().bytes;
        await hooked.writeIf("Plan.md", beforeRestore.bytes, fake.current().revision);
        const afterUndo = fake.current().bytes;
        return {
          backend: backend.kind,
          count: rows.length,
          restored,
          deleted: deleted.map((row) => ({ path: row.path, hash: row.hash })),
          deletedBytes: Array.from(await store.bytes(goneRows[0])),
          restoredByWrite: Array.from(restoredByWrite),
          afterUndo: Array.from(afterUndo),
        };
      },
      { kind, first, second, third, gone },
    );
    assert.deepEqual(errors, [], `${kind}: page errors`);
    assert.equal(result.backend, kind);
    assert.equal(result.count, 3, `${kind}: one snapshot per distinct write`);
    assert.deepEqual(result.restored, first, `${kind}: first version byte for byte`);
    const expectedHash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(gone))),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    assert.deepEqual(result.deleted, [{ path: "Gone.md", hash: expectedHash }]);
    assert.deepEqual(result.deletedBytes, gone, `${kind}: deleted file bytes`);
    assert.deepEqual(result.restoredByWrite, first, `${kind}: restore writes the first bytes`);
    assert.deepEqual(result.afterUndo, third, `${kind}: the restore is undone byte for byte`);
    console.log(`${kind}: 3 edits, byte-exact restore and undo, external delete recovered`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log("web_safety_net: ok");
