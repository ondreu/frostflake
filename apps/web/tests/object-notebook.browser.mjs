import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../package.json", import.meta.url));
const { chromium } = require("playwright");
const { createServer } = await import("vite");
const web = fileURLToPath(new URL("../", import.meta.url));
const wasmDir = process.env.PKM_WASM_DIR;
const wasmFiles = new Map([
  ["/pkm_web.wasm", "pkm_web.wasm"],
  ["/pkm_workflows.wasm", "pkm_workflows_web.wasm"],
  ["/pkm_sheets.wasm", "pkm_sheets_web.wasm"],
]);
const vite = await createServer({
  root: web,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [{
    name: "object-notebook-fixture",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url === "/object-notebook-fixture") {
          response.setHeader("Content-Type", "text/html");
          response.end("<!doctype html><title>Object notebook fixture</title>");
          return;
        }
        const file = wasmFiles.get(request.url);
        if (!wasmDir || !file) return next();
        void readFile(join(wasmDir, file)).then((bytes) => {
          response.setHeader("Content-Type", "application/wasm");
          response.end(bytes);
        }, next);
      });
    },
  }],
});

let browser;
try {
  await vite.listen();
  browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE
    ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE }
    : {});
  for (const kind of ["opfs", "indexeddb"]) {
    const page = await browser.newPage();
    try {
      await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/object-notebook-fixture`);
      const result = await page.evaluate(async (kind) => {
        const { loadCore } = await import("/src/core.ts");
        const { openStore } = await import("/src/storage.ts");
        const { browserHost } = await import("/src/browser-host.ts");
        const core = await loadCore("/pkm_web.wasm");
        const { store } = await openStore(core, kind, `object-probe-${crypto.randomUUID()}`);
        const host = browserHost(core, store);
        const encoder = new TextEncoder();
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        for (const file of await core.seedPlan("2026-12-20", true, false)) {
          await store.writeIf(file.path, encoder.encode(file.source), null);
        }
        const path = "Work/Experiment.md";
        const original = "\uFEFF---\r\ntype: Note # outside the usual folder\r\n---\r\nBody\r\n";
        await store.writeIf(path, encoder.encode(original), null);
        const change = { action: "add", key: "score", kind: "number", preset: 3 };
        const preview = await host.previewSchemaChange("Note", change);
        const applied = await host.applySchemaChange("Note", change, preview.id);
        const edited = decoder.decode(await store.readBytes(path));
        const registry = JSON.parse(decoder.decode(await store.readBytes(".obsidian/types.json")));
        await host.undoSchemaChange(applied.id);
        return {
          kind: store.kind,
          notebook: await host.notebookKind(),
          edited,
          registry,
          withoutRegistry: (await store.readBytes(".obsidian/types.json")) === null,
          restored: decoder.decode(await store.readBytes(path)) === original,
        };
      }, kind);
      assert.equal(result.kind, kind);
      assert.equal(result.notebook, "objects");
      assert.equal(result.edited, "\uFEFF---\r\ntype: Note # outside the usual folder\r\nscore: 3\r\n---\r\nBody\r\n");
      assert.equal(result.registry.score, "number");
      assert.equal(result.withoutRegistry, true);
      assert.equal(result.restored, true);
      console.log(`${kind}: schema preview, apply and Undo restored exact bytes`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
}
