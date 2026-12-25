#!/usr/bin/env node
// The graph's look on a desktop and a phone, light and dark: colors by folder
// and tag, the legend, the Customize panel beside the graph, Fit, zoom at the
// pointer, saved choices, and reduced motion.
//
//   node scripts/web_graph_look_probe.mjs [--shots DIR] [--walk]
//
// --walk only takes pictures, so an older bundle can be looked at too.
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, walk: { type: "boolean", default: false } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

const topics = {
  Garden: ["Tomatoes", "Compost", "Watering plan", "Seed list", "Raised beds", "Spring sowing", "Herbs", "Pruning"],
  Work: ["Weekly review", "Roadmap", "Team notes", "Budget", "Hiring", "Launch checklist", "Customer calls", "Retrospective", "Metrics"],
  Reading: ["Deep Work", "The Overstory", "Thinking in Systems", "Reading list", "Quotes", "How Buildings Learn"],
  Recipes: ["Sourdough", "Pumpkin soup", "Tomato sauce", "Kimchi", "Weeknight dinners"],
  Travel: ["Lisbon", "Packing list", "Night trains", "Tatra hike"],
};
const files = {};
const names = Object.entries(topics).flatMap(([folder, list]) => list.map((name) => ({ folder, name })));
names.forEach(({ folder, name }, index) => {
  const own = topics[folder];
  const links = [own[0], own[(index * 3 + 1) % own.length], own[(index * 5 + 2) % own.length]];
  if (index % 5 === 0) links.push(names[(index * 7 + 11) % names.length].name);
  files[`${folder}/${name}.md`] = `---\ntags: [${index % 2 ? "idea" : "active"}]\n---\n# ${name}\n\n${[...new Set(links)].filter((link) => link !== name).map((link) => `[[${link}]]`).join(" and ")}\n`;
});
files["Home.md"] = `# Home\n\n${["Tomatoes", "Weekly review", "Deep Work", "Sourdough", "Lisbon", "Someday"].map((link) => `[[${link}]]`).join(" ")}\n`;
files["Loose thought.md"] = "# Loose thought\n\nNot linked anywhere.\n";

const browser = await playwright.chromium.launch();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };

async function run({ name, width, height, dark = false, still = false }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light",
    reducedMotion: still ? "reduce" : "no-preference", hasTouch: phone });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (step) => values.shots ? page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }) : undefined;
  try {
    await page.goto(url);
    await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
    await page.evaluate(async (entries) => {
      for (const [path, text] of Object.entries(entries)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    }, files);
    await page.reload();
    await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
    const openGraph = async () => {
      if (phone) await openScreen(page, "Flake");
      else await page.getByRole("button", { name: "Flake", exact: true }).first().click();
      await page.locator(".graph-node").first().waitFor({ timeout: 20000 });
    };
    await openGraph();
    const graph = page.locator("section.glacier-graph");
    const vault = graph.getByRole("button", { name: "Whole vault" });
    if (await vault.getAttribute("aria-pressed") !== "true") await vault.click();
    await page.waitForFunction(() => document.querySelectorAll(".graph-node[cx]").length >= 34, null, { timeout: 20000 });
    await page.waitForTimeout(still ? 1500 : 6000);
    await shot("vault");
    if (values.walk) return;

    const stage = await graph.locator(".graph-stage").boundingBox();
    const places = () => page.evaluate(() => [...document.querySelectorAll(".graph-node")].map((node) => {
      const box = node.getBoundingClientRect();
      return { id: node.dataset.id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }));
    const inside = (list, box) => list.every(({ x, y }) => x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height);
    ok(inside(await places(), stage), `${name}: every note is in view by itself`);
    const foot = await graph.locator(".graph-legend").boundingBox();
    ok((await places()).every(({ y }) => y < foot.y), `${name}: the legend covers no note`);
    ok(stage.height > height * (phone ? 0.55 : 0.7), `${name}: the graph takes the page (${stage.height})`);

    // Color: every folder has its own, and the canvas really shows them.
    const legend = graph.getByRole("group", { name: "Color groups" });
    assert.deepEqual((await legend.getByRole("button").allTextContents()).sort(), Object.keys(topics).sort()); checks += 1;
    const shown = await page.evaluate(() => {
      const canvas = document.querySelector(".graph-canvas");
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const seen = new Set();
      for (let at = 0; at < data.length; at += 4) if (data[at + 3] === 255) seen.add(`${data[at]},${data[at + 1]},${data[at + 2]}`);
      return [...document.querySelectorAll(".graph-legend button i")].map((dot) =>
        seen.has(getComputedStyle(dot).backgroundColor.match(/\d+/g).slice(0, 3).join(",")));
    });
    assert.deepEqual(shown, shown.map(() => true), `${name}: each legend color is drawn`); checks += 1;
    await legend.getByRole("button", { name: "Garden" }).click();
    ok(await legend.getByRole("button", { name: "Garden", pressed: true }).count() === 1, `${name}: a group can be picked`);
    await page.waitForTimeout(100);
    await shot("group");
    await legend.getByRole("button", { name: "Garden" }).click();

    // Names never leave the letters under one another; zoom stays under the pointer.
    if (!phone) {
      const target = (await places()).find(({ id }) => id === "Home.md");
      await page.mouse.move(target.x, target.y);
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(700);
      const after = (await places()).find(({ id }) => id === "Home.md");
      ok(Math.hypot(after.x - target.x, after.y - target.y) < 6, `${name}: the note under the pointer stays (${JSON.stringify([target, after])})`);
      await shot("hover");
      await graph.getByRole("button", { name: "Fit graph" }).click();
      await page.mouse.move(stage.x + 4, stage.y + 4);
      await page.waitForTimeout(900);
      ok(inside(await places(), stage), `${name}: Fit shows every note again`);
    }

    // The picture never flashes: neither when the pointer crosses the graph nor when it rests on a note.
    if (!phone) {
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        const small = Object.assign(document.createElement("canvas"), { width: 96, height: 60 });
        const ctx = small.getContext("2d", { willReadFrequently: true });
        let last = null;
        window.changes = [];
        const look = () => {
          ctx.clearRect(0, 0, 96, 60);
          ctx.drawImage(document.querySelector(".graph-canvas"), 0, 0, 96, 60);
          const { data } = ctx.getImageData(0, 0, 96, 60);
          if (last) { let sum = 0; for (let at = 3; at < data.length; at += 4) sum += Math.abs(data[at] - last[at]); window.changes.push(sum / 5760); }
          last = data;
          window.looking = requestAnimationFrame(look);
        };
        look();
      });
      const all = await places();
      for (const { x, y } of all.slice(0, 14)) await page.mouse.move(x, y, { steps: 3 });
      ok(await page.locator(".graph-node.dim").count() === 0, `${name}: a pointer on its way lights nothing`);
      for (const { x, y } of all.slice(0, 5)) { await page.mouse.move(x, y); await page.waitForTimeout(260); }
      ok(await page.locator(".graph-node.dim").count() > 0, `${name}: a note lights up once the pointer rests on it`);
      await shot("rest");
      await page.mouse.move(stage.x + 4, stage.y + 4);
      await page.waitForTimeout(700);
      const most = await page.evaluate(() => { cancelAnimationFrame(window.looking); return Math.max(...window.changes); });
      console.log(`${name}: the largest change between two frames is ${most.toFixed(2)}`);
      // Before the change this was 14.5; it is about 1 now, and a slow machine gets some room.
      ok(most < 3, `${name}: the picture changes little by little (${most})`);
    }

    // The panel stands beside the graph (under it on a phone), and the graph stays in view.
    await graph.getByRole("button", { name: "Customize" }).click();
    const panel = graph.getByRole("region", { name: "Customize Flake" });
    await page.waitForTimeout(500);
    const small = await graph.locator(".graph-stage").boundingBox();
    const box = await panel.boundingBox();
    ok(phone ? box.y >= small.y + small.height - 1 : box.x >= small.x + small.width - 1, `${name}: the panel does not cover the graph`);
    ok(box.y + box.height <= height + 1, `${name}: the panel ends inside the window`);
    ok(small.height > 200 && small.width > 300, `${name}: the graph stays usable (${small.width}x${small.height})`);
    ok(inside(await places(), small), `${name}: every note moved into the smaller space`);
    await shot("customize");
    const span = async () => { const list = await page.evaluate(() => [...document.querySelectorAll(".graph-node")].map((node) => [Number(node.dataset.x), Number(node.dataset.y)]));
      return Math.max(...list.map(([x]) => x)) - Math.min(...list.map(([x]) => x)); };
    const before = await span();
    await panel.getByRole("slider", { name: "Repulsion" }).fill("300");
    await page.waitForTimeout(still ? 1500 : 3500);
    const wide = await span();
    ok(wide > before * 1.1, `${name}: more repulsion spreads the notes (${before} -> ${wide})`);
    await panel.getByRole("checkbox", { name: "Notes not created yet" }).uncheck();
    await page.locator(".graph-node.ghost").waitFor({ state: "detached" });
    await panel.getByRole("checkbox", { name: "Notes without links" }).uncheck();
    await page.locator('.graph-node[data-id="Loose thought.md"]').waitFor({ state: "detached" });
    await panel.getByRole("button", { name: "Tag", exact: true }).click();
    assert.deepEqual((await legend.getByRole("button").allTextContents()).sort(), ["active", "idea"]); checks += 1;
    await panel.getByRole("checkbox", { name: "Arrows on links" }).check();
    await page.waitForTimeout(still ? 1200 : 3000);
    await shot("tags");
    if (!phone) {
      const words = await page.evaluate(() => new Promise((done) => {
        const seen = []; const { fillText } = CanvasRenderingContext2D.prototype;
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) { if (this.canvas.className === "graph-canvas" && this.globalAlpha > 0.05) seen.push(text); return fillText.call(this, text, ...args); };
        document.querySelector(".graph-stage").dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true, clientX: 600, clientY: 500 }));
        setTimeout(() => { CanvasRenderingContext2D.prototype.fillText = fillText; done(seen); }, 700);
      }));
      ok(words.includes("active") && !words.includes("Garden"), `${name}: the areas have the names of the new groups (${[...new Set(words)]})`);
    }
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: nothing scrolls sideways`);

    // As a snowflake: every note is in view, on one of six arms.
    await panel.getByRole("button", { name: "Snowflake", exact: true }).click();
    assert.equal(await panel.getByRole("slider", { name: "Repulsion" }).count(), 0, "nothing pushes notes that have a place");
    await page.waitForTimeout(still ? 1500 : 5000);
    await shot("flake");
    ok(await panel.getByRole("button", { name: "Snowflake", exact: true, pressed: true }).count() === 1, `${name}: the shape can be picked`);
    ok(inside(await places(), await graph.locator(".graph-stage").boundingBox()), `${name}: the whole snowflake is in view`);
    const arms = await page.evaluate(() => {
      const list = [...document.querySelectorAll(".graph-node")].map((node) => [Number(node.dataset.x), Number(node.dataset.y)]);
      const far = Math.max(...list.map(([x, y]) => Math.hypot(x, y)));
      return new Set(list.filter(([x, y]) => Math.hypot(x, y) > far / 3).map(([x, y]) => (Math.round((Math.atan2(y, x) + Math.PI / 2) / (Math.PI / 3)) + 6) % 6)).size;
    });
    ok(arms >= 5, `${name}: the notes stand on the arms (${arms})`);

    await panel.getByRole("button", { name: "Free", exact: true }).click();

    // The choices are kept, and one button brings the usual look back.
    await page.reload();
    await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
    if (!await page.locator("section.glacier-graph").isVisible().catch(() => false)) await openGraph();
    await legend.getByRole("button", { name: "idea" }).waitFor();
    await graph.getByRole("button", { name: "Customize" }).click();
    ok(await panel.getByRole("slider", { name: "Repulsion" }).inputValue() === "300", `${name}: the choices are kept`);
    await panel.getByRole("button", { name: "Back to the usual look" }).click();
    await legend.getByRole("button", { name: "Garden" }).waitFor();
    ok(await panel.getByRole("slider", { name: "Repulsion" }).inputValue() === "100", `${name}: the usual look returns`);
    await panel.press("Escape").catch(() => undefined);

    if (still) {
      // The finished layout appears at once; how long it takes depends on the machine.
      let first = await places();
      for (let tries = 0; tries < 20; tries += 1) {
        await page.waitForTimeout(700);
        const next = await places();
        if (JSON.stringify(next) === JSON.stringify(first)) break;
        first = next;
      }
      await page.waitForTimeout(700);
      assert.deepEqual(await places(), first, `${name}: nothing moves with reduced motion`); checks += 1;

      // At rest nothing is drawn, and a new theme is still seen by itself.
      await page.mouse.move(1, 1);
      await page.waitForTimeout(2000);
      await page.evaluate(() => {
        window.drawn = 0;
        const { clearRect } = CanvasRenderingContext2D.prototype;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) { window.drawn += 1; return clearRect.apply(this, args); };
      });
      await page.waitForTimeout(1600);
      ok(await page.evaluate(() => window.drawn) === 0, `${name}: a graph at rest is not drawn again`);
      const paper = () => page.evaluate(() => getComputedStyle(document.querySelector(".graph-canvas")).getPropertyValue("--color-text"));
      const old = await paper();
      await page.emulateMedia({ colorScheme: dark ? "light" : "dark" });
      await page.waitForTimeout(1800);
      ok(await paper() !== old, `${name}: the theme changed`);
      ok(await page.evaluate(() => {
        const canvas = document.querySelector(".graph-canvas");
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        const seen = new Set();
        for (let at = 0; at < data.length; at += 4) if (data[at + 3] === 255) seen.add(`${data[at]},${data[at + 1]},${data[at + 2]}`);
        return window.drawn > 0 && [...document.querySelectorAll(".graph-legend button i")].every((dot) =>
          seen.has(getComputedStyle(dot).backgroundColor.match(/\d+/g).slice(0, 3).join(",")));
      }), `${name}: the graph wears the new theme`);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

try {
  await Promise.all([
    run({ name: "desktop-light", width: 1440, height: 900 }),
    run({ name: "desktop-dark", width: 1440, height: 900, dark: true, still: true }),
    run({ name: "phone-light", width: 412, height: 915, still: true }),
    run({ name: "phone-dark", width: 360, height: 740, dark: true }),
  ]);
  console.log(`graph look: ${checks} checks passed`);
} finally {
  await browser.close();
  server.close();
}
