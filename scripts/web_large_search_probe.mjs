#!/usr/bin/env node
// Search in a large vault: node scripts/web_large_search_probe.mjs
// It runs in a worker, answers as the page itself would, and sees what was just
// written, changed, moved or removed.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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


const NOTES = 1200;
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  const put = (path, text) => page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), [path, text]);
  const search = (query, criteria) => page.evaluate(async ([query, criteria]) =>
    (await window.pkmSpike.host.search(query, criteria, null)).hits.map((hit) => hit.path), [query, criteria ?? null]);
  const aside = () => page.workers().filter((worker) => worker.url().includes("note-search-worker")).length;

  await put("Small.md", "# Small\n\nzebra\n");
  assert.ok((await search("zebra")).includes("Small.md"));
  assert.equal(aside(), 0, "a small vault is searched on the page");

  await page.evaluate(async (count) => {
    let at = 0;
    await Promise.all(Array.from({ length: 16 }, async () => {
      while (at < count) {
        const index = at++;
        await window.pkmSpike.store.put(`Folder ${index % 9}/Note ${index}.md`, new TextEncoder().encode(
          `---\ntags: [t${index % 5}]\n---\n# Note ${index}\n\n${"train ".repeat(index % 7)}hut ${index % 97} příliš žluťoučký\n`));
      }
    }));
  }, NOTES);
  // The same questions, asked of the core on the page, give the same notes in the same order.
  for (const [query, criteria] of [["train", null], ["hut 42", null], ["žluťoučký", null], ["train", { folder: "Folder 3" }], ["nothing-has-this", null]]) {
    const same = await page.evaluate(async ([query, criteria]) => {
      const { core, host, store } = window.pkmSpike;
      const notes = [];
      for (const path of (await store.list()).filter((path) => path.endsWith(".md") && !path.split("/").some((part) => part.startsWith(".")))) {
        const { bytes, revision } = await store.read(path);
        notes.push({ path, source: new TextDecoder().decode(bytes), revision });
      }
      const first = await host.search(query, criteria, null);
      const pages = [[first, core.search(notes, query, criteria, null, 20)]];
      if (first.next_cursor) pages.push([await host.search(query, criteria, first.next_cursor), core.search(notes, query, criteria, pages[0][1].next_cursor, 20)]);
      return pages.map(([one, other]) => [JSON.stringify(one.hits), JSON.stringify(other.hits)]);
    }, [query, criteria]);
    for (const [one, other] of same) assert.equal(one, other, `"${query}" gives what the page gives`);
  }
  assert.equal(aside(), 1, "a large vault is searched in one worker");

  await put("Folder 1/New.md", "# New\n\nquokka\n");
  assert.deepEqual(await search("quokka"), ["Folder 1/New.md"]);
  await put("Folder 1/New.md", "# New\n\nwombat\n");
  assert.deepEqual(await search("quokka"), []);
  assert.deepEqual(await search("wombat"), ["Folder 1/New.md"]);
  await page.evaluate(async () => {
    const { store } = window.pkmSpike;
    await store.renameIf("Folder 1/New.md", "Folder 2/Moved.md", (await store.read("Folder 1/New.md")).revision);
  });
  assert.deepEqual(await search("wombat"), ["Folder 2/Moved.md"]);
  await page.evaluate(() => window.pkmSpike.store.remove("Folder 2/Moved.md"));
  assert.deepEqual(await search("wombat"), []);
  assert.deepEqual(errors, []);
  console.log("web_large_search_probe: OK");
} finally {
  await browser.close();
  server.close();
}
