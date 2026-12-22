#!/usr/bin/env node
// Measures the questions that look at every note, on a synthetic vault in OPFS:
//   node scripts/web_large_vault.mjs [--notes 10000]
// The first answer reads the vault; the second should read only what changed.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { notes: { type: "string", default: "10000" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(300_000);
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  const seconds = await page.evaluate(async (count) => {
    const { store, host } = window.pkmSpike;
    const encoder = new TextEncoder();
    const paths = Array.from({ length: count }, (_, index) => `Folder ${index % 40}/Note ${index}.md`);
    let at = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (at < paths.length) {
        const index = at++;
        await store.put(paths[index], encoder.encode(`---\ntype: Note\n---\n# Note ${index}\n\n${index % 7 ? "" : "- [ ] Call the hut #task\n\n"}[[Note ${(index * 7) % count}]] and [[Note ${(index * 13) % count}]]. ${`Words about hut ${index % 97} and the train. `.repeat(12)}\n`));
      }
    }));
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const out = {};
    const time = async (name, run) => {
      const start = performance.now();
      await run();
      out[name] = Math.round(performance.now() - start) / 1000;
    };
    for (const round of ["first", "again"]) {
      await time(`tasks, ${round}`, () => host.listTasks({ globalFilter: "#task" }));
      await time(`inbox, ${round}`, () => host.listInbox());
      await time(`tags, ${round}`, () => host.tagTree());
      await time(`search, ${round}`, () => host.search("train 42", null, null));
      await time(`graph, ${round}`, () => host.graph(null, 1));
      await time(`similar notes, ${round}`, () => host.similarPairs(5, 2000));
    }
    return out;
  }, Number(values.notes));
  for (const [name, value] of Object.entries(seconds)) console.log(`${name.padEnd(24)} ${value.toFixed(2)} s`);
} finally {
  await browser.close();
  server.close();
}
