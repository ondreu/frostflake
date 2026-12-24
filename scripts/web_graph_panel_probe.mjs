#!/usr/bin/env node
// Browser probe for the Graph toolbar, the Graph-opened second editor and the
// comment rail. Runs both viewports in one browser; CI calls it once per
// browser from web_checks.sh.
//
//   node scripts/web_graph_panel_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--store opfs|indexeddb]
//
// Set FROSTFLAKE_TEST_DIST to probe a bundle outside apps/web/dist. Locally a
// browser executable can be supplied with FF_CHROMIUM_PATH / FF_FIREFOX_PATH.
import { exampleNotebook } from "./example_notes.mjs";
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  screenshots: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
assert.ok(["opfs", "indexeddb"].includes(values.store), "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `graph-panel-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${values.store}`;
const executablePath = values.browser === "chromium" ? process.env.FF_CHROMIUM_PATH : process.env.FF_FIREFOX_PATH;
const browser = await playwright[values.browser].launch(executablePath ? { executablePath } : {});
const results = [];
const problems = [];
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance,
  `${message}: ${a.toFixed(1)} vs ${b.toFixed(1)} (tolerance ${tolerance})`);
const shot = async (page, name) => {
  if (values.screenshots) await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}.png`) });
};
const settle = (page) => page.waitForTimeout(250);
async function attempt(label, fn) {
  try {
    const detail = await fn();
    results.push(`PASS ${label}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    problems.push(`FAIL ${label}: ${error.message}`);
  }
}

const FILES = {
  "Graph center.md": "# Graph center\n\nLinks to [[Leaf A]] and [[Leaf B]].\n",
  "Leaf A.md": "# Leaf A\n\nBack to [[Graph center]].\n",
  "Leaf B.md": "# Leaf B\n\nBack to [[Graph center]].\n",
  "Commented.md": "# Commented\n\nFirst line with %%a note comment%% after it.\n\nSecond paragraph for layout.\n",
};
const rect = (page, selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, cy: r.y + r.height / 2 };
}, selector);

async function seed(page, phone = false) {
  if (values.dark) await page.addInitScript(() => {
    try { localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" })); }
    catch { /* Private mode: the default theme stays. */ }
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (entries) => {
    for (const [path, text] of Object.entries(entries)) {
      await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    }
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  if (!phone) await page.locator('[data-open-path="Graph center.md"]').first().waitFor({ timeout: 20000 });
}
async function phoneExplorer(page) {
  await page.locator('nav[aria-label="Main"] button').filter({ hasText: "Explorer" }).first().click();
  await page.locator('nav[aria-label="Files"]').waitFor({ timeout: 20000 });
}
async function openNote(page, path, phone = false) {
  if (phone) await phoneExplorer(page);
  await page.locator(`[data-open-path="${path}"]`).first().click();
  const opened = phone ? `.phone-doc .note-header[data-path="${path}"]`
    : `.workspace-tab[data-tab-path="${path}"][data-active="true"]`;
  await page.locator(opened).first().waitFor({ state: phone ? "attached" : "visible", timeout: 20000 });
  if (!phone) await page.locator(".preview").first().waitFor({ timeout: 20000 });
  await settle(page);
}
async function openGraph(page, phone = false) {
  if (phone) await openScreen(page, "Flake");
  else await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  await page.locator(".graph-tools").waitFor({ timeout: 20000 });
  await page.locator(".graph-node").first().waitFor({ timeout: 20000 });
  await settle(page);
}
async function clickNode(page, name) {
  const node = page.getByRole("button", { name: `Open ${name}` }).first();
  await node.waitFor({ timeout: 20000 });
  // Graph nodes keep moving under the force simulation; a real click cannot
  // wait for a stable box. Dispatch the click the component already handles.
  await node.evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await settle(page);
}
function toolbarAssertions(bar, children, label) {
  assert.ok(bar, `${label}: graph toolbar must be visible`);
  assert.ok(Number(children.length) >= 4, `${label}: toolbar controls missing: ${JSON.stringify(children)}`);
  for (const child of children) {
    assert.ok(child.x >= bar.x - 1 && child.right <= bar.right + 1,
      `${label}: toolbar control ${child.label ?? child.cls} escapes the bar: ${JSON.stringify(child)} vs ${JSON.stringify(bar)}`);
  }
  const customize = children.find((child) => child.cls?.includes("graph-customize"));
  assert.ok(customize?.icon, `${label}: the Customize icon is missing`);
  near(customize.icon.y, customize.y + (customize.h - customize.icon.h) / 2, 2,
    `${label}: the Customize icon must be centred in its button`);
  const status = bar.status ?? [];
  assert.equal(status.length, 1, `${label}: the note count must be in the toolbar`);
}

try {
  for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 412, height: 915 }]) {
    const label = `${values.browser}/${viewport.name}`;
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await attempt(`${label} toolbar`, async () => {
        await seed(page, viewport.name === "phone");
        await openGraph(page, viewport.name === "phone");
        const bar = await page.evaluate(() => {
          const el = document.querySelector(".graph-tools");
          if (!el) return null;
          const b = el.getBoundingClientRect();
          const kids = Array.from(el.querySelectorAll(":scope > *")).map((child) => {
            const r = child.getBoundingClientRect();
            const svg = child.querySelector("svg")?.getBoundingClientRect() ?? null;
            return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, cy: r.y + r.height / 2,
              cls: String(child.className), label: child.getAttribute("aria-label"),
              icon: svg ? { y: svg.y, h: svg.height } : null };
          });
          const status = Array.from(el.querySelectorAll(".base-count")).map((s) => {
            const r = s.getBoundingClientRect();
            return { cls: String(s.className), cy: r.y + r.height / 2 };
          });
          return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, scrollW: el.scrollWidth, clientW: el.clientWidth, kids, status };
        });
        toolbarAssertions(bar, bar?.kids ?? [], label);
        assert.ok(bar.scrollW <= bar.clientW + 1, `${label}: toolbar overflows horizontally: ${bar.scrollW} > ${bar.clientW}`);
        await shot(page, `${viewport.name}-graph`);
        return "geometry, wrap and alignment";
      });

      if (viewport.name === "desktop") {
        await attempt(`${label} graph note panel`, async () => {
          await seed(page);
          await openNote(page, "Graph center.md");
          await openGraph(page);
          // docs/design/side-panel.md: a peeked note takes the peek width, which
          // is remembered apart from the normal width.
          const normal = await rect(page, ".right-col");
          await clickNode(page, "Leaf A");
          assert.ok(await page.locator(".beside-editor").count(), `${label}: graph node must open the second editor`);
          const peek = Number(await page.locator('[aria-label="Resize context panel"]').getAttribute("aria-valuenow"));
          const right = await rect(page, ".right-col");
          assert.ok(peek >= 360 && right.w > normal.w,
            `${label}: graph-opened note must widen the side panel to the peek width (${normal.w.toFixed(1)} -> ${right.w.toFixed(1)}, peek ${peek})`);
          near(right.w, peek, 1, `${label}: the panel shows the peek width`);
          await shot(page, `${viewport.name}-beside`);
          await page.getByRole("tab", { name: "Graph center" }).click();
          await settle(page);
          assert.equal(await page.locator(".beside-editor").count(), 0,
            `${label}: switching the main tab must return the side panel to Context`);
          assert.ok(await page.locator('[aria-label="Backlinks"]').count(),
            `${label}: Context view must return with the main note`);
          near((await rect(page, ".right-col")).w, normal.w, 1, `${label}: the normal width returns with Context`);
          // A peek width set by hand is the user's choice and is kept for the next peek.
          await page.getByRole("tab", { name: "Flake", exact: true }).click();
          await settle(page);
          await clickNode(page, "Leaf A");
          const grip = page.locator('[aria-label="Resize context panel"]');
          await grip.focus();
          await grip.press("Home");
          await settle(page);
          const manual = await rect(page, ".right-col");
          await page.getByRole("tab", { name: "Graph center" }).click();
          await settle(page);
          await page.getByRole("tab", { name: "Flake", exact: true }).click();
          await settle(page);
          await clickNode(page, "Leaf B");
          const kept = await rect(page, ".right-col");
          near(kept.w, manual.w, 1, `${label}: hand-resized peek width must be kept`);
          const max = peek;
          return `peek ${max}px, normal restored, manual peek ${manual.w.toFixed(1)}px kept`;
        });
      } else {
        await attempt(`${label} graph note panel`, async () => {
          await seed(page, true);
          await openGraph(page, true);
          await clickNode(page, "Leaf A");
          assert.ok(await page.locator(".phone-doc .note-header[data-path='Leaf A.md']").count(),
            `${label}: a graph node must open the note in the main view`);
          assert.equal(await page.locator(".beside-editor").count(), 0,
            `${label}: there is no second editor panel on a phone`);
          return "note opened in the main view, no second editor";
        });
      }

      if (viewport.name === "desktop") {
        await attempt(`${label} comment column`, async () => {
          await seed(page);
          await openNote(page, "Graph center.md");
          const plain = await rect(page, ".preview");
          await openNote(page, "Commented.md");
          await page.locator(".comment-rail [data-comment-card], .comment-marker").first().waitFor({ timeout: 20000 });
          await settle(page);
          const withComments = await rect(page, ".preview");
          const rail = await rect(page, ".comment-rail");
          const scroll = await rect(page, ".doc-scroll");
          assert.ok(withComments, `${label}: comment note preview missing`);
          near(withComments.x, plain.x, 4, `${label}: comments must not shift the text column`);
          assert.ok(plain.w - withComments.w >= -4 && plain.w - withComments.w <= 130,
            `${label}: comments must not narrow the text column by more than the rail needs (${plain.w.toFixed(1)} -> ${withComments.w.toFixed(1)})`);
          let placement = "marker + sheet fallback";
          if (rail) {
            assert.ok(rail.w >= 120, `${label}: rail must not squeeze cards into a sliver (${rail.w.toFixed(1)}px)`);
            assert.ok(rail.right <= scroll.right + 1,
              `${label}: comment rail must stay inside the document pane (${rail.right} > ${scroll.right})`);
            assert.ok(rail.x >= withComments.right - 4,
              `${label}: comment rail must sit beside, not over, the text column`);
            placement = `rail ${rail.w.toFixed(1)}px`;
          } else {
            const marker = page.locator(".comment-marker").first();
            assert.ok(await marker.count(), `${label}: narrow margin needs a comment marker`);
            await marker.click();
            await page.locator(".comment-sheet[role='dialog']").waitFor({ timeout: 20000 });
          }
          await shot(page, `${viewport.name}-comments`);
          return `text column ${plain.w.toFixed(1)}px -> ${withComments.w.toFixed(1)}px; ${placement}`;
        });
        await attempt(`${label} properties beside the graph`, async () => {
          // The panel's own rules for lists and forms once spread the rows of a note opened in it.
          await seed(page);
          await page.evaluate(async (all) => {
            for (const { path, source } of all) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
          }, await exampleNotebook(page, "2026-12-22"));
          await page.reload();
          await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
          const rows = (root) => page.evaluate((at) => {
            const tops = [...document.querySelectorAll(`${at} .obj-row`)].map((row) => row.getBoundingClientRect().y);
            return tops.slice(1).map((top, index) => Math.round(top - tops[index]));
          }, root);
          await openGraph(page);
          await page.locator('.graph-node[data-id="People/Ada Example.md"]').evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
          await page.locator(".beside-editor .obj-row").nth(3).waitFor({ timeout: 20000 });
          await settle(page);
          const side = await rows(".beside-editor");
          await shot(page, `${viewport.name}-beside-properties`);
          await page.getByRole("button", { name: "Open in workspace" }).click();
          await page.locator(".beside-editor").waitFor({ state: "detached" });
          await page.locator(".preview .obj-row").nth(3).waitFor({ timeout: 20000 });
          await settle(page);
          assert.deepEqual(side, await rows(".preview"), `${label}: the rows stand as close as in the main editor`);
          return `rows every ${side[0]}px`;
        });
        await attempt(`${values.browser}/wide desktop rail`, async () => {
          const wide = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
          try {
            await seed(wide);
            await openNote(wide, "Graph center.md");
            const plain = await rect(wide, ".preview");
            await openNote(wide, "Commented.md");
            await wide.locator(".comment-rail [data-comment-card]").first().waitFor({ timeout: 20000 });
            await settle(wide);
            const rail = await rect(wide, ".comment-rail");
            const withComments = await rect(wide, ".preview");
            const scroll = await rect(wide, ".doc-scroll");
            assert.ok(rail?.w >= 200, `${values.browser}/wide: comment rail needs room (${rail?.w.toFixed(1)}px)`);
            near(withComments.w, plain.w, 4, `${values.browser}/wide: comments must not narrow the text column`);
            assert.ok(rail.right <= scroll.right + 1, `${values.browser}/wide: rail escapes the document pane`);
            if (values.screenshots) await wide.screenshot({ path: join(shotDir, `wide-comments-rail${values.dark ? "-dark" : ""}.png`) });
            return `rail ${rail.w.toFixed(1)}px, text ${plain.w.toFixed(1)}px -> ${withComments.w.toFixed(1)}px`;
          } finally { await wide.close(); }
        });
      } else {
        await attempt(`${label} comment column`, async () => {
          await seed(page, true);
          await openNote(page, "Commented.md", true);
          const marker = page.locator(".comment-marker").first();
          await marker.waitFor({ timeout: 20000 });
          assert.equal(await page.locator(".comment-rail").count(), 0,
            `${label}: comments must use the sheet, not a rail`);
          await marker.click();
          await page.locator(".comment-sheet[role='dialog']").waitFor({ timeout: 20000 });
          await shot(page, `${viewport.name}-comment-sheet`);
          return "marker opens a sheet, no rail";
        });
      }
      assert.deepEqual(errors, [], `${label}: page errors`);
    } finally {
      await page.close();
    }
  }
  {
    // The force layout is a separate chunk. When it cannot load (a dropped
    // connection, a navigation mid-load, or a deploy that removed it), the
    // graph says so instead of an uncaught error and a blank stage.
    // The service worker precaches the chunk, and in Firefox a request the
    // worker answers never reaches page.route, so block the worker here.
    const label = `${values.browser}/desktop`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await attempt(`${label} layout chunk fails to load`, async () => {
        await page.route(/graph-force-[^/]*\.js$/, (route) => route.abort());
        await seed(page);
        await page.getByRole("button", { name: "Flake", exact: true }).first().click();
        const alert = page.locator(".graph-engine-failed");
        await page.locator(".graph-node").first().waitFor({ timeout: 20000 }).catch(() => undefined);
        await page.waitForTimeout(1000);
        await shot(page, "desktop-graph-layout-failed");
        await alert.waitFor({ timeout: 20000 });
        assert.match(await alert.innerText(), /could not load/);
        assert.deepEqual(errors, [], `${label}: no uncaught page error`);
        await page.unroute(/graph-force-[^/]*\.js$/);
        await alert.getByRole("button", { name: "Try again" }).click();
        await alert.waitFor({ state: "detached", timeout: 20000 });
        await page.waitForTimeout(1500);
        assert.equal(await alert.count(), 0, `${label}: the retry loaded the layout and it stays loaded`);
        const drawn = await page.evaluate(() => {
          const canvas = document.querySelector(".graph-stage canvas");
          const data = canvas?.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
          return data ? data.some((value, index) => index % 4 === 3 && value > 0) : false;
        });
        assert.ok(drawn, `${label}: the graph is drawn after the retry`);
        return "says so, no page error, Try again recovers";
      });
    } finally {
      await context.close();
    }
  }
  for (const line of [...results, ...problems]) console.log(line);
  if (problems.length) {
    console.error(`FAIL ${values.browser}: ${problems.length} of ${results.length + problems.length} assertions failed`);
    process.exitCode = 1;
  } else console.log(`PASS ${values.browser}: ${results.length} graph-panel assertions`);
} catch (error) {
  for (const line of [...results, ...problems]) console.log(line);
  console.error(`FAIL ${values.browser}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
