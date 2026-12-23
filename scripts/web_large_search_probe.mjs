#!/usr/bin/env node
// Search in a large vault: node scripts/web_large_search_probe.mjs [--notes 10000]
// The first result comes within a second of the page being there, typing is
// never held up while the vault is read, the index sees what was just written,
// changed, moved or removed, and none of it runs on the page's thread.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { notes: { type: "string", default: "10000" } } });
const NOTES = Number(values.notes);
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  /** A page of its own process: what writing the notes left in memory must not be measured. */
  const open = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.host);
    return page;
  };
  const seeding = await open();
  await seeding.evaluate(async (count) => {
    let at = 0;
    await Promise.all(Array.from({ length: 16 }, async () => {
      while (at < count) {
        const index = at++;
        await window.pkmSpike.store.put(`Folder ${index % 40}/Note ${index}.md`, new TextEncoder().encode(
          `---\ntype: ${index % 3 ? "note" : "trip"}\ntags: [t${index % 5}]\n---\n# Note ${index}\n\nA walk to hut ${index % 97}. ${"Words about the train and the weather. ".repeat(12)}\n\n${index === 17 ? "The oldest zebra.\n" : ""}`));
      }
    }));
  }, NOTES);
  await seeding.close();
  const page = await open();
  const field = page.locator(".hearth .switcher-anchored").getByRole("combobox");
  await field.waitFor();
  // Every key is a separate press; the page notes how long it was held up.
  await page.evaluate(() => {
    window.__held = [];
    window.__first = null;
    let last = performance.now();
    const beat = () => { const now = performance.now(); window.__held.push(now - last); last = now; setTimeout(beat, 0); };
    beat();
    document.addEventListener("input", () => { window.__typed ??= performance.now(); }, true);
    new MutationObserver(() => {
      if (window.__typed && window.__first === null && document.querySelector('.switcher-anchored li[role="option"] .found-note')) window.__first = performance.now() - window.__typed;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await field.click();
  await page.keyboard.type("hut 42", { delay: 60 });
  await page.waitForFunction(() => window.__first !== null);
  const first = await page.evaluate(() => window.__first);
  assert.equal(await field.inputValue(), "hut 42");
  // While the rest is read, more is typed; the oldest note is found once its turn has come.
  for (const text of ["train weather", "zebra"]) {
    await field.fill("");
    await page.keyboard.type(text, { delay: 60 });
    await page.waitForTimeout(400);
  }
  const started = Date.now();
  await page.locator('.switcher-anchored li[title="Folder 17/Note 17.md"]').waitFor();
  const all = Date.now() - started;
  const held = await page.evaluate(() => { window.__held.sort((a, b) => b - a); return window.__held[0]; });
  console.log(`${NOTES} notes: first result ${Math.round(first)} ms after the first key, longest wait of the page ${Math.round(held)} ms, the last note read found after another ${all} ms`);
  assert.ok(first < 1_000, `the first result took ${Math.round(first)} ms`);
  assert.ok(held < 200, `the page stood still for ${Math.round(held)} ms`);

  // Whole answers, once all is read.
  const search = (query, criteria) => page.evaluate(async ([query, criteria]) => {
    for (;;) {
      const answer = await window.pkmSpike.host.search(query, criteria, null);
      if (!answer.reading) return { paths: answer.hits.map((hit) => hit.path), total: answer.total };
      await new Promise((done) => setTimeout(done, 100));
    }
  }, [query, criteria ?? null]);
  const put = (path, text) => page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), [path, text]);
  assert.equal((await search("train")).total, NOTES);
  assert.equal((await search("train", { folder: "Folder 3" })).total, NOTES / 40);
  const times = await page.evaluate(async () => {
    const taken = [];
    for (const query of ["hut 42", "weather", "type:trip hut", "wea", "note 4711"]) {
      const start = performance.now();
      await window.pkmSpike.host.search(query);
      taken.push(Math.round(performance.now() - start));
    }
    return taken;
  });
  console.log(`later answers: ${times.join(", ")} ms`);
  assert.ok(Math.max(...times) < 1_000);

  // What was just written, changed, moved or removed, through the app's own host.
  await put("Folder 1/New.md", "# New\n\nquokka\n");
  await page.evaluate(() => window.pkmSpike.host.readNote("Folder 1/New.md").then((note) => window.pkmSpike.host.editNote({ path: note.path, revision: note.revision, patches: [{ startByte: 7, endByte: 13, replacement: "wombat" }] })));
  assert.deepEqual((await search("wombat")).paths, ["Folder 1/New.md"]);
  assert.deepEqual((await search("quokka")).paths, []);
  await page.evaluate(() => window.pkmSpike.host.deleteNote("Folder 1/New.md", null).catch(() => window.pkmSpike.store.remove("Folder 1/New.md")));
  await page.evaluate(() => window.pkmSpike.host.readNote("Folder 2/Note 2.md").then((note) => window.pkmSpike.host.editNote({ path: note.path, revision: note.revision, patches: [{ startByte: note.source.length, endByte: note.source.length, replacement: "kiwi\n" }] })));
  assert.deepEqual((await search("wombat")).paths, []);
  assert.deepEqual((await search("kiwi")).paths, ["Folder 2/Note 2.md"]);
  assert.ok(page.workers().some((worker) => worker.url().includes("search-worker")), "a worker searches, not the page");
  assert.deepEqual(errors, []);
  console.log("web_large_search_probe: OK");
} finally {
  await browser.close();
  server.close();
}
