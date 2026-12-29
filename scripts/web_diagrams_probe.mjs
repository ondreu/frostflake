#!/usr/bin/env node
// The diagram editor on a synthetic vault in the built web app: every kind of
// diagram can be started, changed and added to without its source; a flowchart
// with a decision is built from nothing; words are typed where they stand;
// boxes, cards, messages, tasks, points, bars and slices are dragged; an edit
// changes only that diagram's bytes, also with accented text, emoji and CRLF; a name Mermaid cannot read is refused in place; deleting one
// of two parallel arrows deletes that one; typed source saves itself, survives
// Escape and a change made elsewhere; a mistake keeps the last picture.
// Desktop 1440x900 and phone 412x915, light and dark; screenshots go to test-results/diagrams-probe/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_diagrams_probe.mjs [--store indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" }, store: { type: "string", default: "opfs" } },
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "diagrams-probe");
await mkdir(evidence, { recursive: true });
const browserType = createRequire(join(root, "apps/web/package.json"))("playwright")[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${options.store}`;
const browser = await browserType.launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

const other = "```mermaid\nsequenceDiagram\n  Pumpa->>Ventil: otevři\n```\n";
const notes = {
  "Accents.md": `# Čerpadlo 🚰\n\n\`\`\`mermaid\nflowchart LR\n  A[Čerpadlo šířka 😀] --> B[Konec]\n  %% poznámka\n\`\`\`\n\nZa diagramem: žluťoučký.\n\n${other}`,
  "Windows.md": "# Šroub\r\n\r\n```mermaid\r\nflowchart LR\r\n  A[Šroub] --> B[Konec]\r\n  B --> C\r\n```\r\n\r\nZa diagramem.\r\n",
};
const flow = "# Tok\n\nŘádek.\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Konec]\n  A -.->|možná| B\n```\n\nZa.\n";
Object.assign(notes, {
  "Label.md": flow, "Name.md": flow, "Parallel.md": flow, "Escape.md": flow, "Outside.md": flow, "Mistake.md": flow, "Finger.md": flow, "Kinds.md": flow,
  "First.md": flow, "Save.md": flow, "Insert.md": "# Vložit\n\nTop line\n\n```mermaid\nflowchart LR\n  X[Existing] --> Y\n```\n",
});
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  // The byte-order mark and invalid bytes must not be hidden by the decoder.
  return found ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes) : null;
}, path);

/** The note's text once `accept` holds, or its last text after ten seconds. */
async function until(page, path, accept) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const text = await read(page, path);
    if (accept(text) || Date.now() >= deadline) return text;
    await page.waitForTimeout(100);
  }
}
async function openNote(page, path, phone) {
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  // The start page may still take the place of a note opened too early.
  for (let tries = 0; tries < 5; tries += 1) {
    await page.locator(`[data-explorer-note="${path}"]`).click();
    if (await page.locator("figure.mermaid svg.pele").first().waitFor({ timeout: 5000 }).then(() => true, () => false)) return;
    if (phone && await dock.count()) await dock.click();
  }
  await page.locator("figure.mermaid svg.pele").first().waitFor({ timeout: 20000 });
}
async function openEditor(page, path, phone) {
  await openNote(page, path, phone);
  const figure = page.locator("figure.mermaid").first();
  await figure.hover();
  await figure.locator(".diagram-options summary").click();
  await figure.locator("[data-mermaid-visual]").click();
  await page.locator(".mermaid-editor").waitFor();
}
/** The list and the source are behind a button. */
const openPanel = async (page) => { if (!await page.locator('[data-mermaid-mode="source"]').isVisible()) await page.locator("[data-mermaid-panel]").click(); };
const typeSource = async (page, from, to) => {
  await openPanel(page);
  await page.locator('[data-mermaid-mode="source"]').click();
  const field = page.locator("textarea[data-mermaid-source]");
  // It can be typed in once the note's text is there.
  await page.locator("textarea[data-mermaid-source]:not([readonly])").waitFor();
  await field.fill((await field.inputValue()).replace(from, to));
  return field;
};

const field = (page, name) => page.locator(`.mermaid-card [data-mermaid-field="${name}"]`).first();
const onPicture = (page, id) => page.locator(`.mermaid-svg [data-id="${id}"]`).first();
const row = (page, id) => page.locator(`[data-mermaid-node="${id}"] > .mermaid-row`);
async function typeInto(page, name, text) {
  await field(page, name).fill(text, { timeout: 5000 });
  await field(page, name).press("Enter");
}

/** The scenarios of the editor; each has its own note. */
async function scenarios(page, name, phone) {
  const shot = (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) });
  await check(`${name}: a box picked on the picture gets another text where it stands, written once`, async () => {
    await openEditor(page, "Label.md", phone);
    await onPicture(page, "B").dblclick({ timeout: 5000 });
    await page.locator("[data-mermaid-typing]").press("End");
    await page.keyboard.type(" směny", { delay: 40 });
    await page.keyboard.press("Enter");
    const text = await until(page, "Label.md", (value) => value.includes("směny"));
    await onPicture(page, "B").filter({ hasText: "směny" }).waitFor({ timeout: 5000 });
    await shot("label");
    assert.equal(text, flow.replace("[Konec]", "[Konec směny]"));
  });
  await check(`${name}: a name Mermaid cannot read is refused in place`, async () => {
    await openEditor(page, "Name.md", phone);
    await openPanel(page);
    await row(page, "B").click({ timeout: 5000 });
    await page.locator(".mermaid-card summary").click();
    await typeInto(page, "id", "my node");
    await page.getByRole("alert").filter({ hasText: "without spaces" }).waitFor({ timeout: 2000 });
    assert.equal(await read(page, "Name.md"), flow, "nothing was written");
    await typeInto(page, "id", "konec-1");
    const text = await until(page, "Name.md", (value) => value !== flow);
    assert.equal(text, flow.replace("B[Konec]", "konec-1[Konec]").replace("| B\n", "| konec-1\n"));
  });
  await check(`${name}: deleting the second of two parallel arrows keeps the first`, async () => {
    await openEditor(page, "Parallel.md", phone);
    await openPanel(page);
    await page.locator('[data-mermaid-edge="A-B"] > .mermaid-row').nth(1).click({ timeout: 5000 });
    await page.locator('[data-mermaid-remove="arrow"]').click();
    const text = await until(page, "Parallel.md", (value) => value !== flow);
    assert.equal(text, flow.replace("  A -.->|možná| B\n", ""));
  });
  await check(`${name}: a flowchart with a decision is built without the source`, async () => {
    await openNote(page, "Insert.md", phone);
    await page.getByText("Top line").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/mermaid", { delay: 40 });
    await page.locator('[role="listbox"], .slash-menu').first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Enter");
    await page.locator('[data-mermaid-template="flowchart"] svg').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await shot("choose");
    await page.locator('[data-mermaid-template="flowchart"]').click();
    await onPicture(page, "C").click({ timeout: 10000 });
    await page.locator("[data-mermaid-plus]").click();
    await page.locator("[data-mermaid-typing]").waitFor({ timeout: 5000 });
    // The new box is ready for typing.
    await page.keyboard.type("Celebrate");
    await page.keyboard.press("Enter");
    await onPicture(page, "n1").filter({ hasText: "Celebrate" }).waitFor({ timeout: 5000 });
    await page.locator("[data-mermaid-shapes]").click();
    await page.locator('[data-mermaid-bar] [data-mermaid-shape="stadium"]').click();
    await until(page, "Insert.md", (value) => value.includes("([Celebrate])"));
    await page.waitForTimeout(400);
    // The "+" dragged to a box connects to it; the new arrow is ready for typing.
    await drag(page, await middle(page.locator("[data-mermaid-plus]")), await middle(onPicture(page, "A")));
    await page.locator("[data-mermaid-typing]").waitFor({ timeout: 5000 });
    await page.keyboard.type("again");
    await page.keyboard.press("Enter");
    const text = await until(page, "Insert.md", (value) => value.includes("again"));
    await page.waitForTimeout(400);
    await shot("flowchart");
    assert.match(text, /  D --> B\n  C --> n1\(\[Celebrate\]\)\n  n1 -->\|again\| A\n```\n/);
    assert.ok(text.endsWith("```mermaid\nflowchart LR\n  X[Existing] --> Y\n```\n"), "the diagram below is as it was");
  });
  await check(`${name}: a diagram is saved as PNG and SVG, from the note and from the editor`, async () => {
    const saved = async (where, type) => {
      await where.locator("summary").click();
      if (type === "png") await shot(`save-${await where.evaluate((item) => item.closest(".mermaid-editor") ? "editor" : "note")}`);
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), where.locator(`[data-mermaid-save="${type}"]`).click()]);
      const parts = [];
      for await (const part of await file.createReadStream()) parts.push(part);
      return { name: file.suggestedFilename(), bytes: Buffer.concat(parts) };
    };
    await openNote(page, "Save.md", phone);
    await page.locator("figure.mermaid").first().hover();
    const inNote = page.locator("figure.mermaid .diagram-options").first();
    const svg = await saved(inNote, "svg");
    assert.equal(svg.name, "diagram.svg");
    const source = svg.bytes.toString("utf8");
    assert.match(source, /^<svg [^]*možná[^]*<\/svg>$/);
    assert.doesNotMatch(source, /var\(/, "it needs nothing from the app");
    const png = await saved(inNote, "png");
    await openEditor(page, "Save.md", phone);
    const again = await saved(page.locator("[data-mermaid-export]"), "png");
    for (const file of [png, again]) {
      assert.equal(file.name, "diagram.png");
      assert.equal(file.bytes.subarray(1, 4).toString("latin1"), "PNG");
      assert.ok(file.bytes.readUInt32BE(16) > 400, `${file.bytes.readUInt32BE(16)} px wide`);
    }
    if (name === "desktop-dark") await writeFile(join(evidence, "saved.png"), png.bytes);
    assert.equal(await read(page, "Save.md"), flow, "the note is as it was");
  });
  await check(`${name}: the kinds of diagram wait until the diagram is read, and Back returns to it`, async () => {
    await openNote(page, "Name.md", phone);
    const before = await read(page, "Name.md");
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      const model = host.mermaidModel.bind(host);
      host.mermaidModel = async (...args) => { await new Promise((done) => setTimeout(done, 1500)); return model(...args); };
    });
    const figure = page.locator("figure.mermaid").first();
    await figure.hover();
    await figure.locator(".diagram-options summary").click();
    await figure.locator("[data-mermaid-visual]").click();
    await page.locator("[data-mermaid-gallery]").click();
    await page.locator("[data-mermaid-gallery-back]").click();
    await page.locator('[data-mermaid-kind="flowchart"]').waitFor({ timeout: 5000 });
    assert.equal(await read(page, "Name.md"), before, "the note is as it was");
  });
  await check(`${name}: a first flowchart takes a few words and Tab`, async () => {
    await openEditor(page, "First.md", phone);
    await page.locator("[data-mermaid-gallery]").click();
    await page.locator('[data-mermaid-template="flowchart"]').click();
    await page.locator("[data-mermaid-clear]").click();
    const type = page.locator("[data-mermaid-typing]");
    for (const [index, word] of ["Order", "Pack", "Ship"].entries()) {
      await type.waitFor({ timeout: 5000 });
      await page.keyboard.type(word);
      await page.keyboard.press(index < 2 ? "Tab" : "Enter");
      await onPicture(page, "n1").or(onPicture(page, "A")).filter({ hasText: word }).or(onPicture(page, "n2").filter({ hasText: word })).first().waitFor({ timeout: 5000 });
      if (index === 0) await shot("tab");
    }
    // An arrow asks where it starts and where it goes.
    await page.locator('[data-mermaid-add="arrow"]').click();
    await shot("arrow");
    await onPicture(page, "n2").click();
    await onPicture(page, "A").click();
    await type.waitFor({ timeout: 5000 });
    await page.keyboard.type("again");
    await page.keyboard.press("Enter");
    const text = await until(page, "First.md", (value) => value.includes("again"));
    assert.equal(text, flow.slice(0, flow.indexOf("flowchart")) + "flowchart TD\n  A([Order])\n  A --> n1[Pack]\n  n1 --> n2[Ship]\n  n2 -->|again| A\n```\n\nZa.\n");
  });
  await check(`${name}: typed source saves itself, and Escape keeps it`, async () => {
    await openEditor(page, "Escape.md", phone);
    await typeSource(page, "Konec", "Hotovo");
    assert.equal(await until(page, "Escape.md", (value) => value !== flow), flow.replace("Konec", "Hotovo"));
    await (await typeSource(page, "Hotovo", "Pryč")).press("Escape");
    await page.locator(".mermaid-editor").waitFor({ state: "detached" });
    assert.equal(await until(page, "Escape.md", (value) => value.includes("Pryč")), flow.replace("Konec", "Pryč"));
  });
  await check(`${name}: a mistake in the source keeps the last picture and says so`, async () => {
    await openEditor(page, "Mistake.md", phone);
    await onPicture(page, "B").waitFor({ timeout: 5000 });
    await typeSource(page, "B[Konec]", "B[Konec");
    await page.locator("[data-mermaid-broken]").waitFor({ timeout: 5000 });
    await shot("mistake");
    assert.ok(await onPicture(page, "B").isVisible(), "the last picture stays");
    assert.equal(await until(page, "Mistake.md", (value) => value !== flow), flow.replace("B[Konec]", "B[Konec"), "the text is saved all the same");
  });
  await check(`${name}: source typed over a change made elsewhere waits for a choice`, async () => {
    await openEditor(page, "Outside.md", phone);
    const outside = flow.replace("Start", "Jinde");
    await page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), ["Outside.md", outside]);
    await typeSource(page, "Konec", "Moje");
    await page.locator("[data-mermaid-keep]").waitFor({ timeout: 5000 });
    await shot("changed-elsewhere");
    assert.equal(await read(page, "Outside.md"), outside, "the other change is not overwritten");
    assert.match(await page.locator("textarea[data-mermaid-source]").inputValue(), /Moje/);
    await page.locator("[data-mermaid-keep]").click();
    const text = await until(page, "Outside.md", (value) => value !== outside);
    assert.equal(text, flow.replace("Konec", "Moje"));
  });
  if (phone && options.browser === "chromium") await check(`${name}: a finger picks a box, then drags it onto another`, async () => {
    await openEditor(page, "Finger.md", phone);
    const [from, to] = [await middle(onPicture(page, "B")), await middle(onPicture(page, "A"))];
    await page.touchscreen.tap(from.x, from.y);
    await page.locator("[data-mermaid-bar]").waitFor({ timeout: 5000 });
    await shot("picked");
    const touch = await page.context().newCDPSession(page);
    const send = (type, spot) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: spot ? [spot] : [] });
    await send("touchStart", from);
    for (const part of [.25, .5, .75, 1]) await send("touchMove", { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
    await page.waitForTimeout(150);
    await shot("finger");
    await send("touchEnd");
    const text = await until(page, "Finger.md", (value) => value !== flow);
    assert.equal(text, flow.replace("| B\n", "| B\n  B --> A\n"));
  });
}

/** What each gesture on the picture writes. Every diagram is alone in the same note. */
const words = (page, value) => page.locator(".mermaid-svg text").filter({ hasText: value }).first();
const middle = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}
const between = (page, a, b) => async () => drag(page, await middle(a), await middle(b));
const by = (page, spot, x, y) => async () => { const from = await middle(spot); await drag(page, from, { x: from.x + x, y: from.y + y }); };
const gestures = (page) => [
  ["a box dropped on another is connected", "flowchart LR\n  A[Start] --> B[End]\n", between(page, onPicture(page, "B"), onPicture(page, "A")), "  A[Start] --> B[End]\n", "  A[Start] --> B[End]\n  B --> A\n"],
  ["a box dropped on a group is in it", "flowchart LR\n  subgraph g[Home]\n    A[Start]\n  end\n  B[End]\n", async () => { const group = await page.locator('.mermaid-svg .pele-cluster').first().boundingBox(); await drag(page, await middle(onPicture(page, "B")), { x: group.x + 6, y: group.y + group.height - 6 }); }, "    A[Start]\n  end\n  B[End]\n", "    A[Start]\n    B[End]\n  end\n"],
  ["an arrow's end moves to another box", "flowchart LR\n  A[Start] --> B[End]\n  C[Other]\n", async () => { const at = await middle(onPicture(page, "L_A_B_0").locator(".mermaid-hit").first()); await page.mouse.click(at.x, at.y); await page.locator('[data-mermaid-end="to"]').waitFor(); await drag(page, await middle(page.locator('[data-mermaid-end="to"]')), await middle(onPicture(page, "C"))); }, "  A[Start] --> B[End]\n  C[Other]\n", "  A[Start] --> C\n  B[End]\n  C[Other]\n"],
  ["an arrow is named where it runs", "flowchart LR\n  A[Start] --> B[End]\n", async () => { const at = await middle(onPicture(page, "L_A_B_0").locator(".mermaid-hit").first()); await page.mouse.dblclick(at.x, at.y); await page.keyboard.type("hotovo"); await page.keyboard.press("Enter"); }, "A[Start] --> B", "A[Start] -->|hotovo| B"],
  ["a message moves above another", "sequenceDiagram\n  Anna->>Shop: One\n  Shop->>Anna: Two\n", async () => { const at = await middle(words(page, "One")); await drag(page, await middle(words(page, "Two")), { x: at.x, y: at.y - 5 }); }, "  Anna->>Shop: One\n  Shop->>Anna: Two\n", "  Shop->>Anna: Two\n  Anna->>Shop: One\n"],
  ["a card moves to another column", "kanban\n  todo[To do]\n    c1[Paint]\n  done[Done]\n    c2[Measure]\n", between(page, words(page, "Paint"), words(page, "Measure")), null, /todo\[To do\]\n  done\[Done\]\n(    c1\[Paint\]\n    c2\[Measure\]|    c2\[Measure\]\n    c1\[Paint\])\n/],
  ["an idea moves under another", "mindmap\n  Root\n    A\n    B\n", between(page, words(page, /^A$/), words(page, /^B$/)), "    A\n    B\n", "    B\n      A\n"],
  ["the top of a bar is its number", "xychart-beta\n  x-axis [Jan, Feb]\n  y-axis 0 --> 100\n  bar [40, 80]\n", async () => { const box = await page.locator(".mermaid-svg .pele-bars rect").first().boundingBox(); await drag(page, { x: box.x + 20, y: box.y + 3 }, { x: box.x + 20, y: box.y + 3 - box.height / 2 }); }, "[40, 80]", /\[(5[89]|6[012]), 80\]/],
  ["a slice gives to its neighbour", "pie\n  \"A\" : 50\n  \"B\" : 30\n  \"C\" : 20\n", async () => { await page.locator('.mermaid-svg .pele-slice[data-id="A"]').click(); await by(page, page.locator('[data-mermaid-dot^="slice"]'), -60, -10)(); }, null, /"A" : (5[5-9]|60)\n  "B" : 2[0-5]\n  "C" : 20\n/],
  ["a point moves on both scales", "quadrantChart\n  x-axis Low --> High\n  y-axis Low --> High\n  Shed: [0.5, 0.5]\n", by(page, page.locator('.mermaid-svg .pele-point[data-id="Shed"]'), 60, -60), null, /Shed: \[0\.(5[5-9]|[67]\d*), 0\.(5[5-9]|[67]\d*)\]\n/],
  ["a task moves in time", "gantt\n  dateFormat YYYY-MM-DD\n  One :a1, 2027-01-04, 10d\n  Two :a2, after a1, 10d\n", async () => { const bar = onPicture(page, "a2"); const box = await bar.boundingBox(); await by(page, bar, box.width / 2, 0)(); }, "after a1", /2027-01-(1[89]|20)/],
  ["the end of a task is how long it takes", "gantt\n  dateFormat YYYY-MM-DD\n  One :a1, 2027-01-04, 10d\n  Two :a2, after a1, 10d\n", async () => { const at = await middle(onPicture(page, "a1")); await page.mouse.click(at.x, at.y); const box = await onPicture(page, "a1").boundingBox(); await by(page, page.locator('[data-mermaid-dot^="length"]'), -box.width / 2, 0)(); }, "2027-01-04, 10d", /2027-01-04, [456]d/],
  ["a face of a journey is its score", "journey\n  Pay: 2: Me\n  Read: 5: Me\n", async () => { const faces = page.locator(".mermaid-svg .pele-face"); await drag(page, await middle(faces.first()), { x: (await middle(faces.first())).x, y: (await middle(faces.last())).y }); }, "Pay: 2", "Pay: 5"],
  ["a title is typed where it stands", "timeline\n  title Our story\n  2024 : Idea\n", async () => { await words(page, "Our story").dblclick(); await page.keyboard.type("Naše firma 🚀"); await page.keyboard.press("Enter"); }, "Our story", "Naše firma 🚀"],
  ["a field of a class is typed where it stands", "classDiagram\n  class Animal {\n    +String name\n  }\n", async () => { await words(page, "name").dblclick(); await page.keyboard.type("+int age"); await page.keyboard.press("Enter"); }, "+String name", "+int age"],
];
async function drags(page, name, share, of) {
  const wrap = (body) => `# Tok\n\nŘádek.\n\n\`\`\`mermaid\n${body}\`\`\`\n\nZa.\n`;
  for (const [what, body, act, from, to] of gestures(page).filter((_, index) => index % of === share)) await check(`${name}: ${what}`, async () => {
    page.setDefaultTimeout(6000);
    const before = wrap(body);
    await page.evaluate((text) => window.pkmSpike.store.put("Drag.md", new TextEncoder().encode(text)), before);
    await openEditor(page, "Drag.md", false);
    await page.locator(".mermaid-svg svg").waitFor();
    await page.waitForTimeout(400);
    await act();
    const text = await until(page, "Drag.md", (value) => value !== before);
    if (typeof to === "string") assert.equal(text, before.replace(from, to));
    else {
      assert.match(text, to);
      const changed = body.split("\n").filter((line) => !text.includes(line));
      assert.ok(changed.length <= 2, `only what was dragged changes: ${changed}`);
      assert.ok(text.startsWith(before.slice(0, before.indexOf("mermaid") + 7)) && text.endsWith("```\n\nZa.\n"));
    }
  });
  await page.close();
}

/** Each kind of diagram: start it, change a part, add one, all without the source. */
async function kinds(page, name, share, of) {
  await openEditor(page, "Kinds.md", false);
  await page.locator("[data-mermaid-gallery]").click();
  await page.locator("[data-mermaid-template]").first().waitFor();
  const all = await page.locator("[data-mermaid-template]").evaluateAll((items) => items.map((item) => item.dataset.mermaidTemplate));
  await check(`${name}: the gallery offers every kind of diagram`, async () => assert.ok(all.length >= 29, `${all.length} kinds`));
  await page.locator("[data-mermaid-gallery-back]").click();
  for (const kind of all.filter((_, index) => index % of === share)) await check(`${name}: ${kind} is started, changed and added to without its source`, async () => {
    const last = await read(page, "Kinds.md");
    await page.locator("[data-mermaid-gallery]").click();
    await page.locator(`[data-mermaid-template="${kind}"]`).click();
    await page.locator(`[data-mermaid-kind="${kind}"] .mermaid-svg svg.pele`).waitFor({ timeout: 10000 });
    // Not the diagram before it, whose own text would pass for this one's.
    const started = await until(page, "Kinds.md", (value) => value !== last);
    await openPanel(page);
    const rows = page.locator(".mermaid-list [data-mermaid-part] > .mermaid-row");
    await rows.last().click();
    const own = page.locator('.mermaid-card [data-mermaid-field]:not([type="checkbox"]):not([type="range"])').first();
    await own.waitFor({ timeout: 5000 });
    if (await own.evaluate((item) => item.nodeName) === "INPUT") {
      const old = await own.inputValue();
      await own.fill(/^\d+$/.test(old) ? "7" : /^"/.test(old) ? '"zz"' : kind === "sankey" ? "zz" : "Zz");
      await own.press("Enter");
      await until(page, "Kinds.md", (value) => /zz|7/i.test(value) && value !== started);
    }
    const before = await read(page, "Kinds.md");
    await page.locator("[data-mermaid-add]:not([aria-pressed]), [data-mermaid-add-inside]").first().click({ timeout: 5000 });
    const after = await until(page, "Kinds.md", (value) => value !== before);
    assert.ok(after.length > before.length, "something was added");
    assert.equal(await page.locator("[data-mermaid-notice], [data-mermaid-broken], [data-mermaid-error]").count(), 0, "nothing was refused and it draws");
    const [head, tail] = [flow.slice(0, flow.indexOf("flowchart")), flow.slice(flow.lastIndexOf("```"))];
    assert.ok(after.startsWith(head) && after.endsWith(tail), "the note around it is as it was");
    if (share === 0) await page.screenshot({ path: join(evidence, `${name}-kind-${kind}.png`) });
  });
  await page.close();
}

async function start(name, phone, dark) {
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light",
    hasTouch: phone,
  });
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, source] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, notes);
  return page;
}

async function run(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const page = await start(name, phone, dark);
  for (const path of ["Accents.md", "Windows.md"]) {
    const source = notes[path];
    await check(`${name}: source typed in ${path} changes only the edited word`, async () => {
      await openEditor(page, path, phone);
      await typeSource(page, "Konec", "Hotovo");
      const text = await until(page, path, (value) => value !== source);
      await page.screenshot({ path: join(evidence, `${name}-${path.replace(".md", "")}.png`) });
      assert.equal(text, source.replace("Konec", "Hotovo"));
    });
  }
  await scenarios(page, name, phone);
  await page.close();
}

await Promise.all([run(false, false), run(false, true), run(true, false), run(true, true)]);
await Promise.all([0, 1, 2, 3].map(async (share) => {
  const name = `kinds-${share + 1}`;
  await kinds(await start(name, false, share % 2 === 1), name, share, 4);
}));
await Promise.all([0, 1, 2, 3].map(async (share) => {
  const name = `drag-${share + 1}`;
  await drags(await start(name, false, share % 2 === 1), name, share, 4);
}));
await browser.close();
server.close();
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Diagrams probe passed.");
