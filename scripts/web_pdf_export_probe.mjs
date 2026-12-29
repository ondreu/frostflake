#!/usr/bin/env node
// "Export to PDF" on a synthetic vault in the built web app: the pages in the
// preview, breaks added, moved (pointer and keys) and removed, every option,
// and the saved file as another reader sees it (PDF.js): its words, links,
// bookmarks, page sizes and fonts. The note's bytes stay as they were.
// Desktop 1440x900 and phone 412x915, light and dark; pictures and the PDFs go
// to test-results/pdf-export/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_pdf_export_probe.mjs [--browser webkit]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { files, sample } from "./pdf_export_vault.mjs";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, scale: { type: "string", default: "1" }, only: { type: "string", default: "" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "pdf-export");
await mkdir(evidence, { recursive: true });
const load = createRequire(join(root, "apps/web/package.json"));
const pdfjs = await import(pathToFileURL(load.resolve("pdfjs-dist/legacy/build/pdf.mjs")));
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await load("playwright")[options.browser].launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

async function start({ phone = false, dark = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: Number(options.scale), colorScheme: dark ? "dark" : "light",
    locale: "en-GB", acceptDownloads: true, ...(phone && options.browser !== "firefox" && { hasTouch: true, isMobile: true }) });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error" && !/favicon|404/.test(message.text())) errors.push(message.text()); });
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (entries) => {
    for (const [path, value] of Object.entries(entries)) {
      let bytes;
      if (typeof value === "string") bytes = new TextEncoder().encode(value);
      else {
        // A drawn landscape as a photo, and a round badge with clear corners.
        const canvas = Object.assign(document.createElement("canvas"), value), pen = canvas.getContext("2d");
        if (value.photo) {
          const sky = pen.createLinearGradient(0, 0, 0, value.height);
          sky.addColorStop(0, "#9fc6dc"); sky.addColorStop(.6, "#f4e3d0"); sky.addColorStop(1, "#dfeaf0");
          pen.fillStyle = sky; pen.fillRect(0, 0, value.width, value.height);
          for (const [level, color] of [[.52, "#8fa9ba"], [.64, "#5f7f94"], [.78, "#35566b"]]) {
            pen.fillStyle = color; pen.beginPath(); pen.moveTo(0, value.height);
            for (let x = 0; x <= value.width; x += 8) pen.lineTo(x, value.height * (level + .07 * Math.sin(x / 97 + level * 9) + .035 * Math.sin(x / 31 + level * 20)));
            pen.lineTo(value.width, value.height); pen.fill();
          }
          for (let dot = 0; dot < 60000; dot++) { pen.fillStyle = `rgba(255,255,255,${Math.random() * .12})`; pen.fillRect(Math.random() * value.width, Math.random() * value.height, 2, 2); }
        } else { pen.fillStyle = "#326E83"; pen.beginPath(); pen.arc(value.width / 2, value.height / 2, value.width / 2 - 4, 0, 7); pen.fill(); }
        const blob = await new Promise((done) => canvas.toBlob(done, value.photo ? "image/jpeg" : "image/png", .88));
        bytes = new Uint8Array(await blob.arrayBuffer());
      }
      await window.pkmSpike.store.put(path, bytes);
    }
  }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  return { page, errors, phone, close: () => context.close() };
}

async function openExport({ page, phone }, path) {
  if (phone) {
    const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    if (await dock.count()) await dock.click();
  }
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(".preview .unit").first().waitFor();
  if (phone) { await page.locator('.phone-shell button[aria-label="More"]:visible').last().tap(); await page.getByText("Export to PDF…").tap(); }
  else { await page.locator("details.note-options > summary, details:has([data-export-pdf]) > summary").first().click(); await page.locator("[data-export-pdf]").click(); }
  await pages(page);
}
/** Waits for the pages and says how many there are. */
async function pages(page) {
  await page.locator('.pdf-scroll[aria-busy="false"] .pdf-sheet').first().waitFor({ timeout: 40000 });
  await page.waitForTimeout(250);
  return page.locator("[data-pdf-page-view]").count();
}
async function save(page, name) {
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.locator("[data-pdf-save]").click()]);
  const file = join(evidence, name);
  await download.saveAs(file);
  await page.locator("[data-pdf-status]").filter({ hasText: "downloads" }).waitFor();
  return { file, called: download.suggestedFilename(), ...await inspect(file) };
}
async function inspect(file) {
  const bytes = await readFile(file), pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const text = [], links = [], sizes = [];
  for (let index = 1; index <= pdf.numPages; index++) {
    const page = await pdf.getPage(index);
    text.push((await page.getTextContent()).items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join(""));
    links.push(...(await page.getAnnotations()).map((link) => ({ page: index, url: link.unsafeUrl ?? link.url, dest: link.dest })));
    sizes.push(page.view.slice(2).map(Math.round));
  }
  const outline = (nodes) => (nodes ?? []).flatMap((node) => [node.title, ...outline(node.items)]);
  return { size: bytes.length, count: pdf.numPages, text, links, sizes, outline: outline(await pdf.getOutline()), title: (await pdf.getMetadata()).info.Title };
}
const read = (page, path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
const wanted = (name) => !options.only || name.includes(options.only);

async function whole() {
  const at = await start();
  const { page } = at;
  await check("the whole note: words, links, bookmarks and pages", async () => {
    await openExport(at, "Field guide.md");
    await shot(page, "desktop-light");
    const seen = await page.locator("[data-pdf-page-view]").count(), pdf = await save(page, "sample.pdf");
    console.log(`  ${pdf.count} pages, ${pdf.size} bytes`);
    assert.equal(pdf.called, "Field guide to a frozen lake.pdf");
    assert.equal(pdf.title, "Field guide to a frozen lake");
    assert.equal(pdf.count, seen, "as many pages as in the preview");
    assert.ok(pdf.sizes.every(([width, height]) => width === 595 && height === 842), "A4");
    const words = pdf.text.join("\n");
    for (const part of ["Příliš žluťoučký kůň", "first bearing layer", "return thickness * 10", "Reading ice", "🧊", "氷", "Never walk alone"]) assert.ok(words.includes(part), `can be copied: ${part}`);
    assert.ok(pdf.links.some((link) => link.url?.startsWith("https://example.org/ice")), "a web link");
    assert.ok(pdf.links.filter((link) => link.dest).length >= 3, "links inside the document and footnotes");
    for (const heading of ["Reading ice", "What to carry", "Load table"]) assert.ok(pdf.outline.includes(heading), `bookmark ${heading}`);
    assert.equal(await read(page, "Field guide.md"), sample, "the note is as it was");
  });
  await check("no errors in the page", async () => assert.deepEqual(at.errors, []));
  await at.close();
}

/** The words at the top and the end of each page of the preview. */
const ends = (page) => page.evaluate(() => [...document.querySelectorAll("[data-pdf-page-view]")].map((view) => {
  const slices = [...view.querySelectorAll(".pdf-slice")];
  return slices.map((slice) => slice.innerText.trim()).join(" | ");
}));
const gap = (page, index) => page.locator(`[data-pdf-gap="${index}"]`);

async function breaks() {
  const at = await start();
  const { page } = at;
  await check("a break is added by a click between two blocks, moved with the keys, and removed", async () => {
    await openExport(at, "Long.md");
    const before = await pages(page);
    const second = page.locator('[data-pdf-page-view="0"] h2').first(), box = await second.boundingBox();
    await page.mouse.move(box.x + 60, box.y - 6);
    await page.locator(".pdf-spot").waitFor();
    await shot(page, "desktop-add");
    await page.mouse.click(box.x + 60, box.y - 6);
    await gap(page, 0).and(page.locator('[data-by="break"]')).waitFor();
    assert.equal(await pages(page), before + 1);
    assert.ok(!(await ends(page))[0].includes("Part 1"), "the heading went to the second page");
    await gap(page, 0).locator(".pdf-grab").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);
    assert.match((await ends(page))[0], /Part 1/, "two steps further down");
    assert.ok(await gap(page, 0).locator(".pdf-grab").evaluate((element) => element === document.activeElement), "the keys stay with the break");
    await shot(page, "desktop-moved");
    await page.keyboard.press("Delete");
    await gap(page, 0).and(page.locator('[data-by="full"]')).waitFor();
    assert.equal(await pages(page), before);
  });
  await check("the end of a page is dragged up, stays after closing, and comes with the PDF", async () => {
    const grab = gap(page, 0).locator(".pdf-grab");
    await grab.scrollIntoViewIfNeeded();
    const from = await grab.boundingBox();
    await page.mouse.move(from.x + 20, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y - 330, { steps: 6 });
    await shot(page, "desktop-drag");
    await page.mouse.up();
    await gap(page, 0).and(page.locator('[data-by="break"]')).waitFor();
    const shown = await ends(page);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await openExport(at, "Long.md");
    assert.deepEqual((await ends(page)).slice(0, 2), shown.slice(0, 2));
    const pdf = await save(page, "long.pdf"), last = shown[0].split(/\s+/).slice(-3).join(" ");
    assert.equal(pdf.count, await page.locator("[data-pdf-page-view]").count());
    assert.ok(pdf.text[0].replace(/\s+/g, " ").replace(/ \d$/, "").trim().length > 50 && last, "words on the first page");
    // Another text size keeps the break at its words.
    const word = pdf.text[1].trim().slice(0, 24);
    await page.locator('[data-pdf-option="text:small"]').click();
    await page.waitForTimeout(500);
    await pages(page);
    // Smaller lines start elsewhere: the page ends at the line start nearest to the words.
    const small = (await save(page, "long-small.pdf")).text, joint = small[0].replace(/\s*1\s*$/, "").slice(-120) + small[1].trim().slice(0, 120);
    assert.ok(joint.replace(/\s+/g, " ").includes(word), `the break is still near “${word}”`);
    await page.locator("[data-pdf-reset]").click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-by="break"]').count(), 0);
    await page.locator('[data-pdf-option="text:normal"]').click();
  });
  await check("a page break written in the note is followed, and can be left out", async () => {
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await openExport(at, "Breaks.md");
    assert.equal(await pages(page), 2);
    await page.locator("[data-pdf-remove]").click();
    await page.waitForTimeout(200);
    assert.equal(await pages(page), 1);
    assert.equal(await read(page, "Breaks.md"), files["Breaks.md"]);
  });
  await check("cover, paper, margins and numbers", async () => {
    await page.locator('[data-pdf-option="title:cover"]').click();
    await page.locator('[data-pdf-option="margins:narrow"]').click();
    await page.getByLabel("Paper").selectOption("letter");
    await page.getByRole("switch", { name: "Page numbers" }).click();
    await page.waitForTimeout(500);
    await shot(page, "desktop-cover");
    const pdf = await save(page, "cover.pdf");
    assert.equal(pdf.count, 2);
    assert.deepEqual(pdf.sizes[0], [612, 792]);
    assert.match(pdf.text[0], /Breaks/);
    assert.ok(!/\d/.test(pdf.text[1]), "no number");
  });
  await check("no errors in the page (breaks)", async () => assert.deepEqual(at.errors, []));
  await at.close();
}

/** A book of a note: about 150 pages. */
async function book() {
  const at = await start();
  const { page } = at;
  await check("a note of 150 pages is laid out and saved in seconds", async () => {
    const text = `# Book\n\n${Array.from({ length: 1500 }, (_, index) => `${index % 12 ? "" : `## Chapter ${index / 12 + 1}\n\n`}Paragraph ${index}. ${"The wind had packed the snow into long ridges, and between them the ice showed black and even. ".repeat(3)}`).join("\n\n")}\n`;
    await page.evaluate((value) => window.pkmSpike.store.put("Book.md", new TextEncoder().encode(value)), text);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    const began = Date.now();
    await openExport(at, "Book.md");
    const shown = Date.now();
    const pdf = await save(page, "book.pdf"), done = Date.now();
    console.log(`  ${pdf.count} pages: shown after ${shown - began} ms, saved after ${done - shown} ms, ${pdf.size} bytes`);
    assert.ok(pdf.count > 100 && pdf.text.join(" ").includes("Paragraph 1499."));
    assert.ok(shown - began < 20000 && done - shown < 40000);
  });
  await at.close();
}

/** No heading ends a page, no table row or line of code is cut, whatever the paper. */
async function papers() {
  const at = await start();
  const { page } = at;
  await check("on every paper, margin and size: whole rows, no lonely headings, nothing past the edges", async () => {
    await openExport(at, "Field guide.md");
    await page.locator(".pdf-scroll").evaluate((element) => { element.style.height = "20000px"; });
    for (const paper of ["a4", "a5", "letter"]) for (const margins of ["narrow", "wide"]) for (const text of ["small", "large"]) {
      await page.getByLabel("Paper").selectOption(paper);
      await page.locator(`[data-pdf-option="margins:${margins}"]`).click();
      await page.locator(`[data-pdf-option="text:${text}"]`).click();
      await page.waitForTimeout(350);
      const said = await page.evaluate(() => {
        const wrong = [];
        document.querySelectorAll("[data-pdf-page-view]").forEach((view, index, all) => {
          const body = view.querySelector(".pdf-body");
          if (!body) return;
          const box = body.getBoundingClientRect(), slices = [...body.querySelectorAll(".pdf-slice")], last = slices[slices.length - 1];
          if (index < all.length - 1 && last?.querySelector(":scope > [data-kind=heading]")) wrong.push(`${index + 1}: ends with a heading`);
          if (slices.length && last.getBoundingClientRect().bottom > box.bottom + 1) wrong.push(`${index + 1}: runs into the margin by ${last.getBoundingClientRect().bottom - box.bottom}`);
          for (const slice of slices) {
            const edge = slice.getBoundingClientRect();
            for (const part of slice.querySelectorAll("tr, img, svg:not(.icon), h1, h2, h3")) {
              const own = part.getBoundingClientRect();
              if (own.height && own.top < edge.bottom - 1.5 && own.bottom > edge.bottom + 1.5) wrong.push(`${index + 1}: ${part.nodeName} “${part.textContent.slice(0, 20)}” is cut, ${Math.round(edge.bottom - own.top)} of ${Math.round(own.height)}`);
            }
            for (const part of slice.querySelectorAll("*")) { const own = part.getBoundingClientRect(); if (own.right > box.right + 3 && !part.closest("svg, .katex, .sr-only")) { wrong.push(`${index + 1}: ${part.nodeName}.${part.className} is ${Math.round(own.right - box.right)} too wide`); break; } }
          }
        });
        return wrong;
      });
      assert.deepEqual(said, [], `${paper} ${margins} ${text}`);
    }
  });
  await at.close();
}

async function look() {
  for (const phone of [false, true]) for (const dark of [false, true]) {
    if (!phone && !dark) continue;
    const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`, at = await start({ phone, dark });
    await check(`${name}: opened from the note's menu${phone ? ", a break by touch, options" : ""}`, async () => {
      const { page } = at;
      await openExport(at, "Field guide.md");
      await shot(page, name);
      if (phone) {
        const heading = await page.locator('[data-pdf-page-view="0"] h2').first().boundingBox();
        await page.touchscreen.tap(heading.x + 40, heading.y - 3);
        await page.locator("[data-pdf-add]").waitFor();
        await shot(page, `${name}-add`);
        await page.locator("[data-pdf-add]").tap();
        await page.locator('[data-by="break"]').waitFor();
        await page.locator(".pdf-open-side").tap();
        await page.getByLabel("Paper").waitFor();
        await shot(page, `${name}-options`);
        assert.ok((await save(page, `${name}.pdf`)).count > 4);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".pdf-scroll").scrollWidth <= document.querySelector(".pdf-scroll").clientWidth), "no sideways scrolling");
      assert.deepEqual(at.errors, []);
    });
    await at.close();
  }
}

await Promise.all([["whole", whole], ["breaks", breaks], ["papers", papers], ["book", book], ["look", look]].filter(([name]) => wanted(name)).map(([, run]) => run()));
await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log("All PDF export checks passed.");
