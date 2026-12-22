import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../package.json", import.meta.url));
const playwright = require("playwright");
const { createServer } = await import("vite");
const web = fileURLToPath(new URL("../", import.meta.url));
const browserArg = process.argv.indexOf("--browser");
const browserName = browserArg >= 0 ? process.argv[browserArg + 1]
  : process.argv.find((arg) => arg.startsWith("--browser="))?.slice("--browser=".length)
  ?? process.env.PKM_TEST_BROWSER ?? "chromium";
if (!playwright[browserName]) throw new Error(`Unknown browser ${browserName}`);
const wasmDir = process.env.PKM_WASM_DIR ? resolve(process.env.PKM_WASM_DIR) : join(web, "public");
// The build copies the release wasms to public/ under the short names; a
// checkout that builds the wasm crates directly has the `_web` outputs.
const wasmFiles = new Map([
  ["/pkm_web.wasm", ["pkm_web.wasm"]],
  ["/pkm_workflows.wasm", ["pkm_workflows.wasm", "pkm_workflows_web.wasm"]],
  ["/pkm_sheets.wasm", ["pkm_sheets.wasm", "pkm_sheets_web.wasm"]],
]);
async function readWasm(names) {
  for (const name of names) {
    try { return await readFile(join(wasmDir, name)); } catch { /* try the next name */ }
  }
  return null;
}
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
        const names = wasmFiles.get(request.url);
        if (!names) return next();
        void readWasm(names).then((bytes) => {
          if (!bytes) return response.writeHead(404).end();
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
  browser = await playwright[browserName].launch(browserName === "chromium" && process.env.PKM_BROWSER_EXECUTABLE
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
        // The starting types record the kinds of their properties.
        const kindsBefore = decoder.decode(await store.readBytes(".obsidian/types.json"));
        const change = { action: "add", key: "score", kind: "number", preset: 3 };
        const preview = await host.previewSchemaChange("Note", change);
        const applied = await host.applySchemaChange("Note", change, preview.id);
        const edited = decoder.decode(await store.readBytes(path));
        const registry = JSON.parse(decoder.decode(await store.readBytes(".obsidian/types.json")));
        await host.undoSchemaChange(applied.id);
        const schemaRestored = decoder.decode(await store.readBytes(path)) === original;
        const rename = { action: "rename", key: "lead", to: "owner" };
        const renamePlan = await host.previewSchemaChange("Project", rename);
        const renamed = await host.applySchemaChange("Project", rename, renamePlan.id);
        const projectTemplate = decoder.decode(await store.readBytes("Templates/Project.md"));
        await host.undoSchemaChange(renamed.id);

        // The overview is reviewed like the notes: edited or created after the preview, it is not written over.
        const base = "Views/Projects.base";
        const seededBase = decoder.decode(await store.readBytes(base));
        const refused = [];
        for (const next of [rename, { action: "rename_type", to: "Plán", plural: "Plány" }]) {
          const start = seededBase + "# čí \"status\"\n";
          await store.put(base, encoder.encode(start));
          const plan = await host.previewSchemaChange("Project", next);
          const shown = plan.files.find((file) => file.path === base);
          await store.put(base, encoder.encode(start + "# mine\n"));
          const attempt = async (id) => {
            try { await host.applySchemaChange("Project", next, id); return "applied"; } catch (problem) { return problem.code; }
          };
          const edited = await attempt(plan.id);
          await store.remove(base);
          const without = await host.previewSchemaChange("Project", next);
          await store.put(base, encoder.encode(start));
          const created = await attempt(without.id);
          const kept = decoder.decode(await store.readBytes(base)) === start;
          // What the preview shows is what an unchanged overview gets.
          const again = await host.previewSchemaChange("Project", next);
          const done = await host.applySchemaChange("Project", next, again.id);
          const bytes = encoder.encode(start);
          const { start_byte, end_byte, replacement } = shown.splice ?? { start_byte: 0, end_byte: 0, replacement: "" };
          const planned = decoder.decode(bytes.slice(0, start_byte)) + replacement + decoder.decode(bytes.slice(end_byte));
          const landed = decoder.decode(await store.readBytes(shown.to ?? base)) === planned && planned !== start;
          await host.undoSchemaChange(done.id);
          refused.push({ edited, created, kept, landed, to: shown.to ?? null, absent: without.base_revision });
        }
        await store.put(base, encoder.encode(seededBase));

        const withAttachment = original + "[Manual](manual.pdf)\r\n";
        const canvas = '{"nodes":[{"id":"ref","type":"file","file":"Work/Experiment.md","x":0,"y":0,"width":200,"height":120}],"edges":[]}';
        const pinned = '{"pinned":["Work/Experiment.md"]}\n';
        await store.put(path, encoder.encode(withAttachment));
        await store.put("Work/manual.pdf", new Uint8Array([0, 255, 7]));
        await store.put("Diagram.canvas", encoder.encode(canvas));
        await store.put(".frostflake/pinned.json", encoder.encode(pinned));
        const mode = { mode: "template" };
        const movePlan = await host.previewTypeChange(path, "Person", mode);
        const moved = await host.applyTypeChange(path, "Person", mode, movePlan.id);
        const movedText = decoder.decode(await store.readBytes("People/Experiment.md"));
        const canvasText = decoder.decode(await store.readBytes("Diagram.canvas"));
        const pinnedText = decoder.decode(await store.readBytes(".frostflake/pinned.json"));
        await host.undoTypeChange(moved.id);
        return {
          kind: store.kind,
          notebook: await host.notebookKind(),
          edited,
          registry,
          registryRestored: decoder.decode(await store.readBytes(".obsidian/types.json")) === kindsBefore,
          restored: schemaRestored && decoder.decode(await store.readBytes(path)) === withAttachment,
          projectTemplate,
          refused,
          movedText,
          canvasText,
          pinnedText,
          canvasRestored: decoder.decode(await store.readBytes("Diagram.canvas")) === canvas,
          pinsRestored: decoder.decode(await store.readBytes(".frostflake/pinned.json")) === pinned,
        };
      }, kind);
      assert.equal(result.kind, kind);
      assert.equal(result.notebook, "objects");
      assert.equal(result.edited, "\uFEFF---\r\ntype: Note # outside the usual folder\r\nscore: 3\r\n---\r\nBody\r\n");
      assert.equal(result.registry.score, "number");
      assert.equal(result.registryRestored, true);
      assert.equal(result.restored, true);
      assert.match(result.projectTemplate, /owner: Person/);
      assert.deepEqual(result.refused, [null, "Views/Plány.base"].map((to) => ({ edited: "conflict", created: "conflict", kept: true, landed: true, to, absent: null })));
      assert.match(result.movedText, /\[Manual\]\(\.\.\/Work\/manual\.pdf\)/);
      assert.equal(JSON.parse(result.canvasText).nodes[0].file, "People/Experiment.md");
      assert.deepEqual(JSON.parse(result.pinnedText).pinned, ["People/Experiment.md"]);
      assert.equal(result.canvasRestored, true);
      assert.equal(result.pinsRestored, true);
      console.log(`${kind}: schema add and rename, linked type move and exact Undo passed`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
}
