#!/usr/bin/env node
// Web scenarios for tags, tag renaming and deep search on a disposable
// Snowbox copy: nested tags, tagged note lists, byte-exact rename with a
// recovery id, ranked similar notes and the no-model semantic fallback.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const temp = await mkdtemp(join(tmpdir(), "snowbox-tags-"));
const browser = await playwright.chromium.launch();
const files = [];

async function collect(folder, prefix = "") {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) await collect(join(folder, entry.name), `${path}/`);
    else files.push([path, Array.from(await readFile(join(folder, entry.name)))]);
  }
}
await collect(join(root, "scripts/fixtures/snowbox/vault"));

const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;

async function seedPage(target) {
  await target.goto(`${url}?store=opfs`);
  await target.waitForFunction(() => window.pkmSpike);
  await target.goto(`${url}?store=opfs`);
  await target.waitForFunction(() => window.pkmSpike);
  await target.evaluate(async (entries) => {
    for (const [path, bytes] of entries) await window.pkmSpike.store.put(path, Uint8Array.from(bytes));
    // Two near-identical notes guarantee a ranked similar-notes result.
    const body = "Semantic search compares passages with local embeddings. ";
    await window.pkmSpike.store.put("Similar A.md", new TextEncoder().encode(`---\ntags: [research/source]\n---\n${body.repeat(6)}`));
    await window.pkmSpike.store.put("Similar B.md", new TextEncoder().encode(`---\ntags: [research/source]\n---\n${body.repeat(6)}Unrelated tail.`));
  }, files);
  await target.reload();
  await target.waitForFunction(() => window.pkmSpike);
  if ((target.viewportSize()?.width ?? 1440) < 820) {
    // Hearth is the phone home; the explorer is a dock tab.
    await target.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  }
  await target.getByRole("navigation", { name: "Files", exact: true }).getByRole("button", { name: "Start here", exact: true }).waitFor();

}

const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await seedPage(page);
  const before = {};
  for (const path of ["Knowledge.md", "Projects/Glacier.md"]) {
    before[path] = await page.evaluate(async (name) => new TextDecoder().decode((await window.pkmSpike.store.read(name)).bytes), path);
  }

  await page.getByRole("button", { name: "Tags", exact: true }).click();
  const tags = page.getByRole("navigation", { name: "Tags", exact: true });
  await tags.locator('[data-tag="research"]').waitFor();
  assert.equal(await tags.locator('[data-tag="research"] [data-tag-link="research/source"]').count(), 1,
    "the nested source tag is listed under research");
  await tags.locator('[data-tag-link="research"]').click();
  const listed = (path) => page.locator(`.base-view tr[data-path="${path}"] .base-open`);
  await listed("Projects/Glacier.md").waitFor();
  assert.equal(await page.locator(".base-view tr[data-path]").count() >= 2, true,
    "a parent tag lists notes carrying it and its descendants");
  await listed("Similar A.md").click();
  await page.getByRole("tab", { name: "Similar A", selected: true }).waitFor();
  const similar = page.getByRole("group", { name: "Similar notes" });
  const alike = similar.locator('[data-note-path="Similar B.md"] .ctx-score');
  await alike.waitFor();
  assert.match(await alike.innerText(), /^9\d%$/, "a note with nearly the same words is found, with its score");
  await tags.locator('[data-tag-link="research"]').click();
  await listed("Knowledge.md").click();
  await page.getByRole("tab", { name: "Knowledge", selected: true }).waitFor();

  assert.equal(await tags.locator("[data-rename-tag]").count(), 0,
    "the Tags view lists and browses tags but has no Rename button");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Vault" }).click();
  const tool = page.getByRole("region", { name: "Vault maintenance" });
  await tool.getByRole("button", { name: "Rename tag…" }).click();
  await tool.getByLabel("From", { exact: true }).fill("research");
  await tool.getByLabel("To", { exact: true }).fill("notes");
  await tool.getByRole("button", { name: "Preview rename" }).click();
  await tool.locator(".tag-rename-preview li").first().waitFor();
  assert.equal(await tool.locator(".tag-rename-preview li").count(), 4,
    "the preview lists the notes and nested notes before writing");
  await tool.getByRole("button", { name: /Rename 4 notes/ }).click();
  await tool.locator("[data-rename-status]").waitFor();
  assert.match(await tool.locator("[data-rename-status]").innerText(), /Saved under [a-z0-9-]+ for recovery/,
    "the batch reports a recovery id");
  await page.getByRole("button", { name: "Close settings" }).click();

  for (const [path, expected] of [
    ["Knowledge.md", before["Knowledge.md"].replace("research/source", "notes/source")],
    ["Projects/Glacier.md", before["Projects/Glacier.md"].replace("research", "notes")],
    ["Similar A.md", before["Similar A.md"] ?? ""],
  ]) {
    if (!expected) continue;
    const actual = await page.evaluate(async (name) => new TextDecoder().decode((await window.pkmSpike.store.read(name)).bytes), path);
    if (path !== "Similar A.md") assert.equal(actual, expected, `${path}: only tag bytes changed`);
  }

  await navigationDeepSearch(page);
  const search = page.getByRole("region", { name: "Deep search" });
  await search.getByRole("button", { name: "Meaning", exact: true }).click();
  await search.getByRole("region", { name: "Search by meaning" }).waitFor();
  await search.getByRole("button", { name: "Words and meaning", exact: true }).click();
  await search.getByLabel("Search notes", { exact: true }).fill("crystal");
  await search.locator(".deep-hit").first().waitFor();
  // The renamed tag filters the search too.
  await search.getByLabel("Search notes", { exact: true }).fill("#notes/source");
  await search.locator('.deep-hit[title="Knowledge.md"]').waitFor();
  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);

  const evidence = join(root, "test-results", "ui-tags-search");
  await mkdir(evidence, { recursive: true });
  for (const [width, height] of [[1440, 900], [412, 915]]) {
    for (const theme of ["light", "dark"]) {
      for (const density of ["comfortable", "compact"]) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: theme, hasTouch: width < 500 });
        const shot = await context.newPage();
        await shot.addInitScript(({ theme, density }) => {
          if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify({ mode: theme, density }));
        }, { theme, density });
        await seedPage(shot);
        await shot.getByRole("button", { name: "Tags", exact: true }).click();
        const tagNav = shot.getByRole("navigation", { name: "Tags", exact: true });
        await tagNav.locator('[data-tag="research"]').waitFor();
        const name = `${width}x${height}-${theme}-${density}`;
        await shot.locator(".explorer").screenshot({ path: join(evidence, `${name}-tags.png`), animations: "disabled" });
        await tagNav.locator('[data-tag-link="research"]').click();
        await shot.locator(".base-view tr[data-path]").first().waitFor();
        await shot.screenshot({ path: join(evidence, `${name}-tag-list.png`), animations: "disabled" });
        if (width < 500) {
          // Phone uses the full-screen Search panel rather than Deep search.
          await shot.getByRole("button", { name: "Search", exact: true }).first().click();
          await shot.locator(".mobile-search").waitFor();
          await shot.locator(".mobile-search").screenshot({ path: join(evidence, `${name}-search.png`), animations: "disabled" });
        } else {
          await shot.getByRole("button", { name: "Deep search" }).first().click();
          const searchPanel = shot.getByRole("region", { name: "Deep search" });
          await searchPanel.getByLabel("Search notes", { exact: true }).fill("crystal");
          await searchPanel.locator(".deep-hit").first().waitFor();
          await searchPanel.screenshot({ path: join(evidence, `${name}-search.png`), animations: "disabled" });
        }
        await context.close();
      }
    }
  }
  console.log("web tags/search scenarios passed");
} finally {
  await page.close();
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(temp, { recursive: true, force: true });
}

async function navigationDeepSearch(target) {
  await target.locator(".deep-open").click();
}