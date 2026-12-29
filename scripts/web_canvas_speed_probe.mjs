#!/usr/bin/env node
// A canvas of 300 cards, a third of them pictures, in the built web app: how
// much of the page the browser works out again for one step of a zoom, for one
// step of a drag, and for a picture that comes into a card. Counted and not
// timed, so that a busy machine says the same as an idle one. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_speed_probe.mjs [--dist DIR]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { dist: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(options.dist ?? process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const CARDS = 300, ACROSS = 20;
const board = { nodes: [], edges: [] };
for (let at = 0; at < CARDS; at += 1) {
  const place = { id: `n${at}`, x: (at % ACROSS) * 440, y: Math.floor(at / ACROSS) * 320, width: 320, height: 220 };
  board.nodes.push(at % 3 === 2 ? { ...place, type: "file", file: `Pictures/p${at % 12}.svg` }
    : { ...place, type: "text", text: `# Card ${at}\n\nA few **words** on this card.\n\n- one\n- two` });
  if (at % 3 === 1) board.edges.push({ id: `e${at}`, fromNode: `n${at - 1}`, toNode: `n${at}` });
}
const files = { "Big.canvas": JSON.stringify(board) };
for (let at = 2; at < 12; at += 3) files[`Pictures/p${at}.svg`] = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440"><rect width="640" height="440" fill="hsl(${at * 30} 50% 60%)"/></svg>`;

for (const phone of [false, true]) {
  const name = phone ? "phone" : "desktop";
  const page = await browser.newPage(phone ? { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error("page error", error.message); });
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  await page.locator('[data-explorer-note="Big.canvas"]').click();
  await page.locator('.canvas-node[data-id="n0"]').waitFor();
  await page.waitForTimeout(1500);
  const session = await page.context().newCDPSession(page);
  /** How many elements had their style worked out while `act` ran in the page, for each of `steps`. */
  async function restyled(steps, act, arg) {
    const events = [];
    const take = ({ value }) => events.push(...value);
    session.on("Tracing.dataCollected", take);
    await session.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline"] } });
    await page.evaluate(act, arg);
    const ended = new Promise((done) => session.once("Tracing.tracingComplete", done));
    await session.send("Tracing.end");
    await ended;
    session.off("Tracing.dataCollected", take);
    return Math.round(events.filter((event) => event.name === "UpdateLayoutTree").reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0) / steps);
  }
  const total = await page.evaluate(() => document.querySelectorAll(".canvas-frame *").length);
  console.log(`${name}: ${total} elements on the board`);

  await check(`${name}: an element that comes into a card is a matter of that card`, async () => {
    const count = await restyled(5, async () => {
      const card = document.querySelector('.canvas-node[data-id="n2"] .canvas-card');
      card.append(document.createElement("i"));
      await new Promise(requestAnimationFrame);
      for (let step = 0; step < 4; step += 1) {
        const added = document.createElement("i");
        card.append(added);
        await new Promise(requestAnimationFrame);
        added.remove();
        await new Promise(requestAnimationFrame);
      }
    });
    console.log(`  ${count} elements for each`);
    assert.ok(count < total / 5, `${count} of ${total} elements`);
  });
  await check(`${name}: a step of a zoom is a matter of the board, not of each card`, async () => {
    const count = await restyled(12, async () => {
      const frame = document.querySelector(".canvas-frame"), box = frame.getBoundingClientRect();
      for (let step = 0; step < 12; step += 1) {
        frame.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: step < 6 ? -8 : 8, ctrlKey: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
        await new Promise(requestAnimationFrame);
      }
      await new Promise((done) => setTimeout(done, 400));
    });
    console.log(`  ${count} elements for each step`);
    assert.ok(count < total / 20, `${count} of ${total} elements`);
  });
  await check(`${name}: frames slower than the rest do not make the board rest between two steps of a zoom`, async () => {
    const rests = await page.evaluate(async () => {
      const frame = document.querySelector(".canvas-frame"), box = frame.getBoundingClientRect();
      let rests = 0;
      const watch = new MutationObserver(() => { if (!frame.hasAttribute("data-moving")) rests += 1; });
      watch.observe(frame, { attributes: true, attributeFilter: ["data-moving"] });
      for (let step = 0; step < 6; step += 1) {
        frame.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: step < 3 ? -4 : 4, ctrlKey: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
        // A frame that takes 180 ms; what was due meanwhile runs before the next.
        for (const until = performance.now() + 180; performance.now() < until;);
        await new Promise((done) => setTimeout(done));
        await new Promise(requestAnimationFrame);
      }
      const during = rests;
      await new Promise((done) => setTimeout(done, 500));
      return { during, after: rests };
    });
    assert.deepEqual(rests, { during: 0, after: 1 });
  });
  await check(`${name}: the lines of a drag do not stand among the cards, and a step of it is a matter of the card`, async () => {
    let guides = 0;
    const count = await restyled(30, async () => {
      const frame = document.querySelector(".canvas-frame"), card = document.querySelector('.canvas-node[data-id="n6"]'), box = card.getBoundingClientRect();
      const at = { x: box.x + box.width / 2, y: box.y + 3 };
      const send = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
        button: type === "pointermove" ? -1 : 0, buttons: 1, clientX: x, clientY: y }));
      frame.setPointerCapture = frame.releasePointerCapture = () => {};
      send(card, "pointerdown", at.x, at.y);
      window.guidesSeen = 0;
      for (let step = 0; step < 30; step += 1) {
        // Three moves of a fast mouse for each picture.
        for (let part = 0; part < 3; part += 1) send(frame, "pointermove", at.x + 5 + step + part / 3, at.y + step % 7);
        await new Promise(requestAnimationFrame);
        window.guidesSeen = Math.max(window.guidesSeen, document.querySelectorAll(".canvas-guide:not([d=''])").length);
      }
      window.guidesAmongCards = document.querySelectorAll(".canvas-plane .canvas-guide:not([d='']), .canvas-plane marker").length;
      send(frame, "pointercancel", at.x, at.y);
    });
    guides = await page.evaluate(() => window.guidesSeen);
    console.log(`  ${count} elements for each step, ${guides} guides`);
    assert.ok(guides > 0, "the drag showed what the card stands in line with");
    assert.equal(await page.evaluate(() => window.guidesAmongCards), 0, "WebKit draws all of the board again for a long line or an SVG marker in it");
    assert.ok(count < total / 10, `${count} of ${total} elements`);
  });
  await check(`${name}: a zoom does not have the board painted for the outline of a chosen card at each step, and at rest its size is right`, async () => {
    const place = await page.evaluate(() => {
      const box = document.querySelector(".canvas-frame").getBoundingClientRect(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const far = (at) => Math.hypot(at.x + at.width / 2 - middle.x, at.y + at.height / 2 - middle.y);
      const at = [...document.querySelectorAll(".canvas-node.text")].map((card) => card.getBoundingClientRect()).sort((one, other) => far(one) - far(other))[0];
      return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    });
    if (phone) await page.touchscreen.tap(place.x, place.y); else await page.mouse.click(place.x, place.y);
    await page.locator(".canvas-node.selected").waitFor();
    await page.waitForTimeout(500);
    const seen = await page.evaluate(async () => {
      const frame = document.querySelector(".canvas-frame"), box = frame.getBoundingClientRect(), card = frame.querySelector(".canvas-node.selected");
      const sizes = new Set();
      const watch = new MutationObserver(() => sizes.add(card.style.getPropertyValue("--inv")));
      watch.observe(card, { attributes: true, attributeFilter: ["style"] });
      for (let step = 0; step < 24; step += 1) {
        frame.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -4, ctrlKey: true, clientX: box.x + 20, clientY: box.y + 20 }));
        await new Promise(requestAnimationFrame);
      }
      const moving = sizes.size;
      await new Promise((done) => setTimeout(done, 500));
      return { moving, inv: Number(card.style.getPropertyValue("--inv")), scale: card.getBoundingClientRect().width / card.offsetWidth };
    });
    console.log(`  ${seen.moving} sizes in 24 steps`);
    assert.ok(seen.moving >= 1 && seen.moving <= 8, `${seen.moving} sizes in 24 steps`);
    assert.ok(Math.abs(seen.inv * seen.scale - 1) < 0.01, `at rest ${seen.inv} for a zoom of ${seen.scale}`);
  });
  await page.close();
}

// The Linux app's WebKit keeps the board as one layer, painted at 100% and enlarged. What it says of itself
// is enough to have this browser draw the board the same way, and to see where everything stands.
await check("the one layer of the Linux app enlarges nothing at rest, and stands on whole pixels", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30_000);
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "vendor", { get: () => "Apple Computer, Inc." }));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.locator('[data-explorer-note="Big.canvas"]').click();
  await page.locator('.canvas-node[data-id="n0"]').waitFor();
  await page.waitForTimeout(800);
  // The last one stops on the very step for which a long zoom out had the board painted again; a zoom in never has it.
  const steps = [[0, 0, 30], [0, 0, -6], [24, 16, 0], [0, 0, -9], [0, 0, 25], [0, 0, -44], [0, 0, 400, true]];
  for (const [x, y, zoom, until] of steps) {
    const seen = await page.evaluate(async ([x, y, zoom, until]) => {
      const frame = document.querySelector(".canvas-frame"), box = frame.getBoundingClientRect(), layer = frame.querySelector(".canvas-plane").parentElement;
      const card = frame.querySelector('.canvas-node[data-id="n0"]'), wide = () => card.getBoundingClientRect().width;
      const painted = layer.firstElementChild.style.transform;
      let again = false;
      const before = { wide: wide(), left: card.getBoundingClientRect().left };
      const wheel = (deltaX, deltaY, ctrlKey) => frame.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY, ctrlKey, clientX: box.x + 501, clientY: box.y + 307 }));
      for (let step = 0; step < Math.max(1, Math.abs(zoom)); step += 1) {
        if (zoom) wheel(0, Math.sign(zoom) * 7, true); else wheel(x, y, false);
        await new Promise(requestAnimationFrame);
        if (until && layer.firstElementChild.style.transform !== painted) { again = true; break; }
      }
      const during = wide();
      await new Promise((done) => setTimeout(done, 500));
      const read = (element) => new DOMMatrix(getComputedStyle(element).transform);
      const [camera, plane] = [read(layer), read(layer.firstElementChild)];
      return { again, before, during, after: { wide: wide(), left: card.getBoundingClientRect().left }, layer: getComputedStyle(layer).willChange, camera: camera.a, at: [camera.e, camera.f, plane.e, plane.f] };
    }, [x, y, zoom, until]);
    assert.equal(seen.again, Boolean(until), "a long zoom has the board painted again on the way");
    assert.equal(seen.layer, "transform");
    assert.equal(seen.camera, 1, "at rest the layer is not enlarged");
    for (const at of seen.at) assert.ok(Math.abs(at - Math.round(at)) < 1e-6, `on a whole pixel: ${seen.at}`);
    assert.ok(Math.abs(seen.during - seen.after.wide) < 0.01, "a card is as large while the board moves as at rest");
    if (zoom) assert.ok(Math.sign(seen.before.wide - seen.after.wide) === Math.sign(zoom), "it zoomed");
    else assert.ok(Math.abs(seen.before.left - seen.after.left - x) < 0.01, "it went where it was moved");
  }
  await page.close();
});
await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log("canvas speed: ok");
