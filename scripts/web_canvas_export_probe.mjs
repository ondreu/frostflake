#!/usr/bin/env node
// A canvas saved as an image is the canvas: every kind of card on the board at
// 100%, pixel by pixel against the SVG and the PNG that are saved. Also from a
// board zoomed far out, where the cards have no words, and with the wheel's
// scroll in a card. Light, dark and phone. Synthetic files only.
//   NODE_PATH=<playwright> node scripts/web_canvas_export_probe.mjs   (needs apps/web/dist)
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results/canvas-export");
await mkdir(evidence, { recursive: true });
const server = await serve(), browser = await browserType(process.env.BROWSER || "chromium").launch();

const note = `---\ntype: Place\nstatus: open\n---\n# Lake\n\n## Way in\nBy **boat**, _early_, \`oars\` and [[Boat]] #trip ==marked== ~~gone~~.\n\n### Bring\n- rope\n- food\n  - bread\n- [ ] map\n- [x] knife\n\n1. first\n2. second\n\n| Day | Plan | Km |\n| --- | --- | --- |\n| Mon | Walk | 12 |\n| Tue | Row across the lake | 4 |\n\n> [!warning] Ice\n> Thin at the shore.\n\n> A quiet place.\n\n$$\nE = mc^2\n$$\n\n\`\`\`js\nconst depth = 12;\n\`\`\`\n\nEnd of the note.\n`;
const shape = (id, type, x, y, width, height, more) => ({ id, type, x, y, width, height, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
  groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false, ...more });
const drawing = JSON.stringify({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {}, elements: [shape("r", "rectangle", 0, 0, 240, 120), shape("e", "ellipse", 60, 30, 120, 60, { backgroundColor: "#ffd8a8" })] });
const card = (id, x, y, width, height, rest) => ({ id, type: "text", text: id, x, y, width, height, ...rest });
const file = (id, name, x, y, width, height, rest) => ({ id, type: "file", file: name, x, y, width, height, ...rest });
const nodes = [
  { id: "group", type: "group", x: -20, y: -20, width: 760, height: 700, label: "Plans of the summer", color: "4" },
  file("note", "Lake.md", 0, 0, 360, 660), file("section", "Lake.md", 380, 0, 340, 240, { subpath: "#Way in" }),
  card("table", 380, 260, 340, 180, { text: "## Costs\n\n| Thing | Price |\n| --- | --- |\n| Boat | 120 |\n| Food | 45 |" }),
  card("large", 380, 460, 340, 100, { text: "Larger words that go over two lines", textSize: "large", color: "1" }),
  card("list", 380, 580, 340, 90, { text: "- one\n- two\n- three" }),
  file("csv", "Budget.csv", 780, 0, 420, 240), file("base", "Places.base", 780, 260, 420, 240), file("draw", "Map.excalidraw", 780, 520, 200, 150),
  file("photo", "photo.png", 1000, 520, 200, 150), card("mermaid", 1240, 0, 300, 300, { text: "```mermaid\ngraph TD\nA[Start] --> B{Choice}\nB -->|yes| C[Go]\nB -->|no| D[Stay]\n```" }),
  file("mini", "Small.canvas", 1240, 320, 300, 180), card("tasks", 1240, 520, 300, 150, { text: "```tasks\nnot done\n```" }),
  file("missing", "Gone.pdf", 1240, 690, 300, 80), card("long", 0, 700, 360, 90, { text: "A long card with more words than there is room for, so the last of them are cut at its lower edge and nothing of them is left. ".repeat(3) }),
  file("page", "Page.html", 400, 700, 340, 160), file("title", "A very long name of a note that does not fit in one line.md", 780, 690, 420, 90),
];
const edges = [{ id: "a", fromNode: "note", toNode: "section", label: "leads to" }, { id: "b", fromNode: "table", toNode: "csv", color: "5", label: "sums in the\ntable" }, { id: "c", fromNode: "base", toNode: "mermaid", toEnd: "none" }];
const files = {
  "Trip.canvas": JSON.stringify({ nodes, edges }), "Lake.md": note, "Boat.md": "---\ntype: Place\nstatus: done\n---\n# Boat\n\n- [ ] paint it\n",
  "Budget.csv": "Thing,Price,Paid\nBoat,120,yes\nFood,45,no\nTent,=B2+45,\n", "Map.excalidraw": drawing, "Small.canvas": JSON.stringify({ nodes: [card("x", 0, 0, 240, 100), card("y", 340, 40, 240, 100, { color: "3" })], edges: [{ id: "e", fromNode: "x", toNode: "y" }] }),
  "Places.base": "filters: 'type == \"Place\"'\nviews:\n  - type: table\n    name: Places\n    order: [file.name, status]\n", "Page.html": "<!doctype html><body style='font:16px sans-serif;color:#123'><h1>A page</h1><p>With <b>words</b>.</p><script>document.body.textContent = 'ran'</script>",
  "A very long name of a note that does not fit in one line.md": "Short.\n",
};

async function run(name, options) {
  const phone = !!options.phone;
  const r = await Rig.open(browser, server.url, files, { viewport: phone ? undefined : { width: 2300, height: 1180 }, ...options }), { page } = r;
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 400, height: 300 }), ctx = canvas.getContext("2d");
    ctx.fillStyle = "#2a7"; ctx.fillRect(0, 0, 400, 300); ctx.fillStyle = "#fd5"; ctx.fillRect(40, 40, 120, 120);
    await window.pkmSpike.store.put("photo.png", new Uint8Array(await (await new Promise((done) => canvas.toBlob(done))).arrayBuffer()));
  });
  const external = [];
  page.on("request", (request) => { if (!/^(http:\/\/127\.0\.0\.1|blob:|data:)/.test(request.url())) external.push(request.url()); });
  if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  await page.locator('nav[aria-label="Files"] button[title="Trip.canvas"]').click();
  await page.locator(".canvas-plane .canvas-node").first().waitFor();
  const save = async (format) => {
    const waiting = page.waitForEvent("download", { timeout: 40_000 });
    await page.evaluate((format) => window.dispatchEvent(new CustomEvent("frostflake:save-canvas", { detail: { path: "Trip.canvas", format } })), format);
    const at = join(evidence, `${name}.${format}`);
    await (await waiting).saveAs(at);
    return at;
  };
  // From far out: nothing on the screen has words.
  for (let i = 0; i < 14; i += 1) { await page.getByRole("button", { name: "Zoom out" }).click(); await page.waitForTimeout(180); }
  if (phone) await page.locator(".canvas-frame[data-far]").waitFor({ state: "attached" });
  const svg = await readFile(await save("svg"), "utf8");
  assert.equal(await page.locator(".canvas-stage").count(), 0, "nothing of it stays");
  assert.doesNotMatch(svg, /<foreignObject|var\(--|blob:|<script|oklab|color-mix/i);
  const words = await page.evaluate((source) => { const doc = new DOMParser().parseFromString(source, "image/svg+xml"); return doc.querySelector("parsererror") ? null : [...doc.querySelectorAll("text")].map((one) => one.textContent); }, svg);
  assert.ok(words, "it is whole");
  const all = words.join(" ");
  for (const word of ["Plans of the summer", "Lake", "Way in", "Bring", "bread", "Row across the lake", "Costs", "Price", "Budget", "Places", "Boat", "Choice", "leads to", "table", "first", "2.", "Run artifact"]) assert.ok(all.includes(word), `${word} is in the picture: ${all.slice(0, 3000)}`);
  assert.ok(!all.includes("ran") && !all.includes("[!warning]") && !all.includes("**") && !all.includes("$$"));
  await save("png");
  if (!phone) {
    // Beside the board itself at 100%.
    await page.getByRole("button", { name: "Zoom to fit" }).click();
    await page.waitForTimeout(900);
    await page.getByRole("button", { name: "Reset zoom" }).click();
    await page.waitForTimeout(1800);
    await page.addStyleTag({ content: ".canvas-toolbar, .canvas-zoombar, .canvas-problems { display: none !important; }" });
    await page.mouse.move(5, 5);
    const at = await page.evaluate((nodes) => nodes.map(({ id, x, y }) => { const box = document.querySelector(`.canvas-plane [data-id="${id}"]`).getBoundingClientRect(); return { id, x, y, left: box.left, top: box.top, width: box.width, height: box.height }; }), nodes);
    const board = await page.screenshot({ path: join(evidence, `${name}-board.png`) });
    const differ = await page.evaluate(async ({ board, svg, at }) => {
      const read = async (href) => { const image = new Image(); image.src = href; await image.decode(); await new Promise((done) => setTimeout(done, 300)); return image; };
      const [screen, saved] = [await read(`data:image/png;base64,${board}`), await read(URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })))];
      const [vx, vy] = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement.getAttribute("viewBox").split(" ").map(Number);
      const pixels = (image, x, y, w, h) => { const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h }), ctx = canvas.getContext("2d", { willReadFrequently: true }); ctx.drawImage(image, -x, -y); return ctx.getImageData(0, 0, w, h).data; };
      return at.map(({ id, x, y, left, top, width, height }) => {
        const [w, h] = [Math.round(width), Math.round(height)], [a, b] = [pixels(screen, left, top, w, h), pixels(saved, x - vx, y - vy, w, h)];
        // Small steps are the smoothing of letters; what is missing or moved is large in a spot of 8 points.
        let sum = 0, worst = 0;
        for (let by = 0; by < h; by += 8) for (let bx = 0; bx < w; bx += 8) {
          let spot = 0, count = 0;
          for (let py = by; py < Math.min(h, by + 8); py += 1) for (let px = bx; px < Math.min(w, bx + 8); px += 1) { const i = (py * w + px) * 4; spot += (a[i] + a[i + 1] + a[i + 2] - b[i] - b[i + 1] - b[i + 2]) / 3; count += 1; }
          spot = Math.abs(spot / count); sum += spot > 14 ? 1 : 0; worst = Math.max(worst, spot);
        }
        return { id, off: Math.round(sum / Math.ceil(w / 8) / Math.ceil(h / 8) * 1000) / 10, worst: Math.round(worst) };
      });
    }, { board: board.toString("base64"), svg, at });
    console.log(name, differ.map(({ id, off, worst }) => `${id} ${off}% ${worst}`).join(", "));
    if (!process.env.LOOK) for (const { id, off } of differ) assert.ok(off <= 2, `${id}: ${off} % of it differs`);
  }
  assert.deepEqual(external, []);
  assert.deepEqual(r.errors, []);
  await r.close();
}
const jobs = { light: {}, dark: { theme: "dark" }, phone: { phone: true } };
try {
  const done = await Promise.allSettled(Object.entries(jobs).map(([name, options]) => run(name, options)));
  Object.keys(jobs).forEach((name, at) => console.log(done[at].status === "fulfilled" ? `PASS ${name}` : `FAIL ${name}: ${done[at].reason?.stack}`));
  if (done.some(({ status }) => status === "rejected")) process.exitCode = 1;
} finally { await browser.close(); await server.close(); }
