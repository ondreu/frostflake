// A picture, a PDF and a sheet in the Explorer: renamed, moved, deleted and
// brought back, with every link, property and canvas card that leads to them.
//
//   node scripts/web_file_ops_probe.mjs [--dist apps/web/dist] [--shots DIR] [--only WORDS]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const dist = resolve(option("--dist") ?? process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shots = option("--shots") && resolve(option("--shots"));
const only = option("--only");
if (shots) await mkdir(shots, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
// Bytes that are no UTF-8, as real pictures are: a red and a blue pixel row.
const png = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64")];
const pdf = [...Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1")];
const canvas = JSON.stringify({ nodes: [{ id: "a", type: "file", file: "Assets/My photo.png", x: 0, y: 0, width: 200, height: 200 }], edges: [] });
const seed = {
  "Trip.md": '---\nfile: "[[Assets/My photo.png]]"\n---\n# Trip\n\n![[My photo.png|200]]\n\n![view](Assets/My%20photo.png)\n\n[ticket](Assets/Ticket.pdf) `![[My photo.png]]`\n\n![[Costs.csv]]\n',
  "Board.canvas": canvas,
  "Assets/My photo.png": png,
  "Assets/Taken.png": [1, 255, 2],
  "Assets/Ticket.pdf": pdf,
  "Costs.csv": "Thing,Price\nBed,4\n",
  "Archive/Old.md": "# Old\n",
};
const failures = [];
let passed = 0;
async function open(store) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  context.setDefaultTimeout(5000);
  await context.addInitScript((values) => { if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify(values)); }, { home: "quick" });
  const page = await context.newPage();
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error(`FAIL page error: ${error.message}`); });
  await page.goto(`${origin}/?store=${store}`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, typeof text === "string" ? new TextEncoder().encode(text) : new Uint8Array(text)); }, seed);
  await page.reload();
  await page.locator('[data-explorer-folder="Assets"]').click();
  await page.locator('[data-explorer-note="Trip.md"]').waitFor({ timeout: 30000 });
  return page;
}
async function check(name, run, store = "opfs") {
  if (only && !name.includes(only)) return;
  let page;
  try { page = await open(store); await run(page); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${String(error.message ?? error).split("\n").slice(0, 6).join(" | ")}`); if (shots) await page?.screenshot({ path: join(shots, `FAIL-${failures.length}.png`) }).catch(() => {}); }
  finally { await page?.context().close(); }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" }); };
const openNote = async (page, path) => { await page.locator(`[data-explorer-note="${path}"]`).click(); await page.locator(".ProseMirror:visible").first().waitFor(); };
const bytes = (page, path) => page.evaluate(async (at) => { const value = await window.pkmSpike.store.readBytes(at); return value && [...value]; }, path);
const text = async (page, path) => { const value = await bytes(page, path); return value && Buffer.from(value).toString("utf8"); };
const until = async (get, what) => { let last; for (let n = 0; n < 60; n++) { last = await get(); if (last) return last; await new Promise((done) => setTimeout(done, 80)); } assert.fail(what); };
const row = (page, path) => page.locator(`[data-explorer-note="${path}"]`);
const undo = (page) => page.locator("[data-explorer-undo]").click();
async function command(page, path, id) {
  await row(page, path).click({ button: "right" });
  await page.locator(`[data-explorer-command="${id}"]`).click();
}
async function rename(page, path, name) {
  await command(page, path, "rename");
  const input = page.locator("[data-explorer-inline]");
  await input.fill(name);
  await input.press("Enter");
}
/** Everything the probe wrote is what it was, byte for byte. */
async function asBefore(page) {
  for (const [path, value] of Object.entries(seed)) {
    const wanted = typeof value === "string" ? [...Buffer.from(value)] : value;
    await until(async () => JSON.stringify(await bytes(page, path)) === JSON.stringify(wanted), `${path} is what it was`);
  }
}
const photo = "Assets/My photo.png", moved = "Assets/Sea view.png";

await Promise.all([
  ...["opfs", "indexeddb"].map((store) => check(`a renamed picture keeps its links, cards and properties (${store})`, async (page) => {
    await rename(page, photo, "Sea view");
    await row(page, moved).waitFor();
    assert.equal(await text(page, "Trip.md"), seed["Trip.md"].replaceAll("My photo", "Sea view").replaceAll("My%20photo", "Sea%20view").replace("`![[Sea view.png]]`", "`![[My photo.png]]`"));
    assert.equal(await text(page, "Board.canvas"), canvas.replace("My photo", "Sea view"));
    assert.deepEqual(await bytes(page, moved), png);
    assert.equal(await bytes(page, photo), null);
    await openNote(page, "Trip.md");
    await until(() => page.locator(".ProseMirror:visible img:not(.ProseMirror-separator)").evaluateAll((all) => all.length >= 2 && all.every((img) => img.naturalWidth === 2)), "both pictures are shown");
    await shot(page, `renamed-${store}`);
    assert.match(await page.locator("[data-explorer-undo]").textContent(), /Undo rename(?! folder)/);
    await undo(page);
    await row(page, photo).waitFor();
    await asBefore(page);
  }, store)),
  ...["opfs", "indexeddb"].map((store) => check(`a file never lands on a folder, in a file or beside its folder in another case (${store})`, async (page) => {
    const result = await page.evaluate(async () => {
      const { host, store } = window.pkmSpike;
      const put = (path, value) => store.put(path, new TextEncoder().encode(value));
      const card = (file) => JSON.stringify({ nodes: [{ id: "a", type: "file", file, x: 0, y: 0, width: 9, height: 9 }], edges: [] });
      const said = async (run) => { try { return await run(); } catch (error) { return `refused: ${error.message}`; } };
      const collisions = async (to) => (await host.planFolder({ kind: "move", path: "Costs.csv", new_path: to })).collisions;
      await put("New", "a file"); await put("Costs.csv", "a,b\n"); await put("Photos/a.md", "a\n");
      await put("Self.canvas", card("Self.canvas"));
      await put(".trash/Photos", "from another app"); await put(".trash/b.png", "b");
      await put(".trash-meta/b.png.json", JSON.stringify({ original_path: "New/b.png", deleted_at_ms: 1 }));
      const inFile = await collisions("New/Deep/Costs.csv"), otherCase = await collisions("photos/Sub/Costs.csv"), fine = await collisions("Fresh/Deep/Costs.csv");
      const { revision } = await store.read("Self.canvas");
      await host.moveNote("Self.canvas", revision, "Fresh/Moved.canvas");
      const restored = (await host.restoreFromTrash(".trash/Photos")).path;
      const refused = await said(() => host.restoreFromTrash(".trash/b.png"));
      const read = async (path) => { const value = await store.readBytes(path); return value && new TextDecoder().decode(value); };
      return { inFile, otherCase, fine, restored, refused, kept: await read(".trash/b.png"), file: await read("New"), self: await read("Self.canvas"), moved: await read("Fresh/Moved.canvas") === card("Fresh/Moved.canvas") };
    });
    assert.match(result.refused, /^refused: .*New is in the place/);
    assert.deepEqual({ ...result, refused: "" }, { inFile: ["New"], otherCase: ["Photos"], fine: [], restored: "Photos (2)", refused: "", kept: "b", file: "a file", self: null, moved: true });
  }, store)),
  check("the tab of an open picture follows its new name and closes when it is deleted", async (page) => {
    await row(page, photo).click();
    const tab = (path) => page.locator(`[data-workspace-tab="file:${path}"]`);
    await tab(photo).waitFor();
    await rename(page, photo, "Sea view");
    await tab(moved).waitFor();
    await until(() => page.locator(".att-view img").evaluate((img) => img.naturalWidth === 2), "the picture is still shown");
    await shot(page, "open-renamed");
    await row(page, moved).focus();
    await page.keyboard.press("Delete");
    await tab(moved).waitFor({ state: "detached" });
    assert.equal(await page.locator(".att-view").count(), 0);
    await shot(page, "open-deleted");
  }),
  ...["opfs", "indexeddb"].map((store) => check(`a deleted picture and PDF are in the Trash and come back (${store})`, async (page) => {
    for (const [path, value] of [[photo, png], ["Assets/Ticket.pdf", pdf]]) {
      await command(page, path, "delete");
      await row(page, path).waitFor({ state: "detached" });
      const entry = await until(() => page.evaluate(async (at) => (await window.pkmSpike.host.listTrash()).find((item) => item.originalPath === at), path), "the Trash lists it");
      assert.deepEqual(await bytes(page, entry.trashPath), value);
      assert.match(await page.locator("[data-explorer-undo]").textContent(), /Undo delete(?! folder)/);
      await undo(page);
      await row(page, path).waitFor();
      await command(page, path, "delete");
      await row(page, path).waitFor({ state: "detached" });
      const restored = await page.evaluate(async (at) => {
        const found = (await window.pkmSpike.host.listTrash()).find((item) => item.originalPath === at);
        return window.pkmSpike.host.restoreFromTrash(found.trashPath);
      }, path);
      assert.equal(restored.path, path);
      await page.reload();
      await row(page, path).waitFor();
    }
    await asBefore(page);
  }, store)),
  check("a PDF dragged to a folder takes its links along", async (page) => {
    await row(page, "Assets/Ticket.pdf").dragTo(page.locator('[data-explorer-folder="Archive"]'));
    await row(page, "Archive/Ticket.pdf").waitFor();
    assert.match(await text(page, "Trip.md"), /\[ticket\]\(Archive\/Ticket\.pdf\)/);
    await undo(page);
    await row(page, "Assets/Ticket.pdf").waitFor();
    await asBefore(page);
  }),
  check("a name that is taken is refused beside the name, and nothing changes", async (page) => {
    await rename(page, photo, "Taken");
    await page.getByText(/already exists/).first().waitFor();
    await shot(page, "taken");
    assert.deepEqual(await bytes(page, photo), png);
    await page.keyboard.press("Escape");
    await asBefore(page);
  }),
  check("a renamed sheet keeps the notes that show it", async (page) => {
    await rename(page, "Costs.csv", "Prices");
    await row(page, "Prices.csv").waitFor();
    assert.equal(await text(page, "Trip.md"), seed["Trip.md"].replace("![[Costs.csv]]", "![[Prices.csv]]"));
    await undo(page);
    await row(page, "Costs.csv").waitFor();
    await asBefore(page);
  }),
  check("a sheet can move to a folder that is yet to be made", async (page) => {
    await page.evaluate(async () => {
      const { host } = window.pkmSpike;
      await host.moveNote("Costs.csv", (await host.readNote("Costs.csv")).revision, "New/Deep/Costs.csv");
    });
    assert.equal(await text(page, "New/Deep/Costs.csv"), seed["Costs.csv"]);
  }),
]);
await browser.close();
server.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
