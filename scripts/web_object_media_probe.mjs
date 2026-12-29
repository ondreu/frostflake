// How objects look, in the built web app (apps/web/dist), at 1440x900 and
// 412x915, in light and dark:
//   - an empty cover and picture show only a quiet "Add";
//   - a cover is a colour, a ready-made one, a picture of the vault, an upload
//     or an address, and nothing but that property's line changes in the note;
//   - the picture stands above the title, and a lost one says so;
//   - a gallery draws png, jpg and webp, and the text of a note as it reads;
//   - the Files gallery shows each file and not its "file" property, in a vault
//     whose Files.base was made before it had a picture, too;
//   - a list of 1,000 notes can be seen to its end and holds few pictures;
//   - a tag lists the notes that have it, wherever it is clicked;
//   - a pinned note has its object's icon.
// Screenshots go to SHOTS (or a temporary folder).
//
//   node scripts/web_object_media_probe.mjs [--phone-only|--desktop-only] [--theme=light|dark]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";
import { openScreen } from "./web_phone.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = process.env.DIST ?? join(root, "apps/web/dist");
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const viewports = [
  ...(args.includes("--phone-only") ? [] : [{ name: "desktop", width: 1440, height: 900, phone: false }]),
  ...(args.includes("--desktop-only") ? [] : [{ name: "phone", width: 412, height: 915, phone: true }]),
];
const wantedTheme = args.find((arg) => arg.startsWith("--theme="))?.slice(8);
const themes = wantedTheme ? [wantedTheme] : ["light", "dark"];
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "object-media-"));
await mkdir(shots, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const PLAIN = "---\r\ntype: Book\r\ncover:\r\nstatus: To read\r\n---\r\n# Plain words\r\n\r\nIt **begins** with a [[Dune]] link and ==marks==.\r\n\r\n- [ ] read it\r\n\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n";
/** What a vault made before December 25 has: no `image`, and `file` among the columns. */
const OLD_FILES_BASE = "filters: 'type == \"File\" && file.ext == \"md\"'\nviews:\n  - type: cards\n    name: All files\n    frostflake:\n      render: gallery\n    order:\n      - file.name\n      - file\n    sort:\n      - property: file.name\n        direction: ASC\n";
const FILES = [
  { path: "Books/Dune.md", source: "---\ntype: Book\ncover: \"[[dune.jpg]]\"\nstatus: Reading\ntags: [sf]\n---\n# Dune\n\nA desert planet. #reading\n" },
  { path: "Books/Shore.md", source: "---\ntype: Book\ncover: \"[[shore.webp]]\"\n---\n# Shore\n" },
  { path: "Books/Plain words.md", source: PLAIN },
  { path: "People/Ada Berg.md", source: "---\ntype: Person\nphoto: \"[[ada.png]]\"\ncover: frostflake:aurora\ntags: [reading, work/lab]\n---\n# Ada Berg\n\nRuns the lab.\n" },
  { path: "People/Lost.md", source: "---\ntype: Person\nphoto: \"[[gone.png]]\"\n---\n# Lost\n" },
  { path: "Notes/Log.md", source: "---\ntype: Note\n---\n# Log\n\n#reading/now today\n" },
  { path: "Views/Files.base", source: OLD_FILES_BASE },
  ...["dune.jpg", "shore.webp", "ada.png"].map((name) => ({ path: `Files/${name}.md`, source: `---\ntype: File\nfile: "[[Attachments/${name}]]"\n---\n` })),
  { path: "Files/plan.docx.md", source: "---\ntype: File\nfile: \"[[Attachments/plan.docx]]\"\n---\n" },
  { path: "Attachments/plan.docx", source: "not really" },
];
const MANY = Array.from({ length: 1000 }, (_, index) => ({ path: `Recipes/Recipe ${String(index).padStart(4, "0")}.md`,
  source: `---\ntype: Recipe\ncover: ${index % 2 ? "" : `"[[many${index % 3}.jpg]]"`}\n---\n# Recipe ${index}\n\nStir **well**, number ${index}.\n` }));
const PICTURES = [
  { paths: ["Attachments/dune.jpg"], type: "image/jpeg", width: 1000, height: 1500, from: "#b4572b", to: "#f0c060", word: "Dune" },
  { paths: ["Attachments/shore.webp"], type: "image/webp", width: 1600, height: 900, from: "#16324f", to: "#5fb7cf", word: "Shore" },
  { paths: ["Attachments/ada.png"], type: "image/png", width: 600, height: 600, from: "#cfdde4", to: "#8ea4b3", face: true },
  { paths: ["Attachments/many0.jpg", "Attachments/many1.jpg", "Attachments/many2.jpg"], type: "image/jpeg", width: 1600, height: 1000, from: "#6a8d52", to: "#e6d9a2", word: "Soup" },
];

const text = (page, path) => page.evaluate(async (at) => {
  const bytes = await window.pkmSpike.store.readBytes(at);
  return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}, path);
async function until(what, check, timeout = 12_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 80));
  }
}

async function open(browser, viewport, theme, files) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: theme,
    hasTouch: viewport.phone, isMobile: viewport.phone, deviceScaleFactor: 2, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/?store=indexeddb`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async ({ plan, pictures }) => {
    const encoder = new TextEncoder();
    for (const file of plan) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
    for (const item of pictures) {
      const canvas = new OffscreenCanvas(item.width, item.height);
      const draw = canvas.getContext("2d");
      const { width, height } = item;
      const shade = draw.createLinearGradient(0, 0, width, height);
      shade.addColorStop(0, item.from); shade.addColorStop(1, item.to);
      draw.fillStyle = shade; draw.fillRect(0, 0, width, height);
      if (item.face) {
        draw.fillStyle = "#f0cfb4"; draw.beginPath(); draw.arc(width / 2, height * 0.42, width * 0.22, 0, 7); draw.fill();
        draw.fillStyle = "#33465a"; draw.beginPath(); draw.ellipse(width / 2, height * 1.02, width * 0.4, height * 0.34, 0, 0, 7); draw.fill();
      } else {
        draw.fillStyle = "#ffffff"; draw.font = `600 ${width / 8}px sans-serif`; draw.textAlign = "center"; draw.fillText(item.word, width / 2, height * 0.54);
      }
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: item.type, quality: 0.9 })).arrayBuffer());
      for (const path of item.paths) await window.pkmSpike.store.put(path, bytes);
    }
  }, { plan: [...await exampleNotebook(page, today), ...files], pictures: PICTURES });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  return { context, page, errors };
}

const failures = [];
const browser = await chromium.launch();

async function scenario(viewport, theme) {
  const label = `${viewport.name}-${theme}`;
  const { phone } = viewport;
  const { context, page, errors } = await open(browser, viewport, theme, FILES);
  const shot = async (name) => { await page.waitForTimeout(300); await page.screenshot({ path: join(shots, `${label}-${name}.png`) }); };
  const check = async (name, run) => {
    try { await run(); console.log(`ok   ${label}: ${name}`); }
    catch (error) {
      failures.push(`${label}: ${name}`);
      console.error(`FAIL ${label}: ${name}\n     ${String(error?.message ?? error).split("\n").slice(0, 6).join("\n     ")}`);
      await page.screenshot({ path: join(shots, `${label}-FAIL-${name.replace(/\W+/g, "-").slice(0, 40)}.png`) }).catch(() => {});
      await page.keyboard.press("Escape").catch(() => {});
    }
  };
  const list = async (row) => { if (phone) await openScreen(page, "Objects"); await page.locator(`[data-object-row="${row}"]`).click(); await page.locator(".base-view [data-path]").first().waitFor(); };
  const note = async (type, path) => { await list(`type:${type}`); await page.locator(`[data-note-path="${path}"]`).first().click(); await page.locator(".doc-scroll .preview .unit").first().waitFor(); };
  const media = page.locator("[data-note-media]");
  /** What is not there yet is offered beside the type. */
  const offers = page.locator(".note-type-line");
  const card = (path) => page.locator(`.bv-card[data-path="${path}"]`);
  const drawn = (image) => until("the picture", () => image.evaluate((node) => node.complete && node.naturalWidth).catch(() => 0));
  /** The note as it should be: only the cover's line is another (and the day the app keeps). */
  const onlyCover = async (line) => {
    const wanted = PLAIN.replace("cover:\r\n", `${line}\r\n`);
    await until(line, async () => (await text(page, "Books/Plain words.md")).replace(/updated: [^\r\n]*\r\n/, "") === wanted).catch(async () => assert.equal(await text(page, "Books/Plain words.md"), wanted));
  };
  const change = async (way) => {
    await page.locator(':is([data-add-media="cover"], [data-change-media="cover"])').first().click();
    await page.locator(`[data-media-way="${way}"]`).click();
  };

  await check("an empty cover shows only a quiet Add", async () => {
    await note("Book", "Books/Plain words.md");
    await offers.locator('[data-add-media="cover"]').waitFor();
    assert.match(await offers.innerText(), /Add cover/);
    assert.equal(await media.locator("img, [data-media]").count(), 0, "nothing is drawn for it");
    assert.equal(await page.locator('.obj-row[data-key="cover"]').count(), 0, "it is not offered twice");
    await shot("empty");
  });
  await check("a cover is a ready-made one, a colour, a picture, an upload or an address, and only its line changes", async () => {
    await change("ready");
    await shot("pick-ready");
    await page.locator('[data-pick-ready="dawn"]').click();
    await onlyCover('cover: "frostflake:dawn"');
    await media.locator('.note-cover [data-ready="dawn"]').waitFor();
    await change("color");
    await page.locator('[data-pick-color="#a596dc"]').click();
    await onlyCover('cover: "#a596dc"');
    await change("vault");
    await page.locator('[data-pick-picture="Attachments/shore.webp"]').waitFor();
    await shot("pick-picture");
    await page.getByRole("searchbox", { name: "Find a picture" }).fill("shor");
    await until("only the picture searched for", async () => await page.locator("[data-pick-picture]").count() === 1);
    await page.locator('[data-pick-picture="Attachments/shore.webp"]').click();
    await onlyCover('cover: "[[shore.webp]]"');
    await drawn(media.locator("img.note-cover-face"));
    await shot("cover");
    await change("vault");
    const bytes = Buffer.from(await page.evaluate(async () => [...await window.pkmSpike.store.readBytes("Attachments/ada.png")]));
    await page.locator('.media-picker input[type="file"]:not([capture])').setInputFiles({ name: "My upload.png", mimeType: "image/png", buffer: bytes });
    await onlyCover('cover: "[[My upload.png]]"');
    assert.deepEqual(Buffer.from(await page.evaluate(async () => [...await window.pkmSpike.store.readBytes("Attachments/My upload.png")])), bytes, "the upload is kept byte for byte");
    await change("url");
    await page.getByLabel("Address of a picture").fill(`${origin}/icon-192.png`);
    await page.locator(".media-address").getByRole("button", { name: "Use" }).click();
    await onlyCover(`cover: ${origin}/icon-192.png`).catch(async () => onlyCover(`cover: "${origin}/icon-192.png"`));
    await drawn(media.locator("img.note-cover-face"));
    await media.locator('[data-change-media="cover"]').click();
    await page.locator("[data-remove-media]").click();
    await until("a note without a cover", async () => (await text(page, "Books/Plain words.md")).replace(/updated: [^\r\n]*\r\n/, "") === PLAIN.replace("cover:\r\n", ""));
    await offers.locator('[data-add-media="cover"]').waitFor();
    if (!phone) {
      await page.getByRole("button", { name: /^Undo/ }).first().click();
      await onlyCover(`cover: "${origin}/icon-192.png"`);
      await media.locator('[data-change-media="cover"]').click();
      await page.locator("[data-remove-media]").click();
      await offers.locator('[data-add-media="cover"]').waitFor();
    }
  });
  if (!phone) await check("a cover's cell in a table opens the same picker", async () => {
    await list("type:Book");
    await page.getByRole("tab", { name: "All books" }).click();
    const cell = page.locator('tr[data-path="Books/Dune.md"] td').filter({ has: page.locator(".media-value") });
    const box = await cell.boundingBox();
    await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
    await page.locator(".media-picker").waitFor();
    await shot("cell");
    await page.locator('[data-media-way="ready"]').click();
    await page.locator('[data-pick-ready="ember"]').click();
    await until("the cover", async () => /^cover: "?frostflake:ember"?$/m.test(await text(page, "Books/Dune.md")));
    await page.getByRole("button", { name: "Undo" }).last().click();
    await until("the cover before", async () => (await text(page, "Books/Dune.md")).includes('cover: "[[dune.jpg]]"'));
    await page.getByRole("tab", { name: "Gallery" }).click();
    await note("Book", "Books/Plain words.md");
  });
  await check("an object's property can be emptied", async () => {
    await page.locator('.obj-row[data-key="status"] .obj-value').click();
    await page.getByRole("button", { name: /^Clear$/ }).or(page.getByRole("menuitem", { name: /^Clear$/ })).or(page.getByRole("option", { name: /^Clear$/ })).first().click();
    await until("a note without a status", async () => !/^status:/m.test(await text(page, "Books/Plain words.md")));
  });
  await check("the picture stands above the title, over the cover; a lost one says so", async () => {
    await note("Person", "People/Ada Berg.md");
    const photo = media.locator('[data-picture="photo"]');
    await drawn(photo.locator("img"));
    const [face, cover, title] = [await photo.boundingBox(), await media.locator(".note-cover").boundingBox(), await page.locator(".doc-scroll h1").first().boundingBox()];
    assert.ok(face.y < cover.y + cover.height && face.y + face.height > cover.y + cover.height, "it overlaps the cover's edge");
    assert.ok(face.y + face.height <= title.y, "it stands above the title");
    await shot("person");
    await photo.click();
    await page.locator("dialog[open] .media-picker").waitFor();
    assert.equal(await page.locator('[data-media-way="color"]').count(), 0, "a photo is no colour");
    await page.keyboard.press("Escape");
    await note("Person", "People/Lost.md");
    await media.getByText("This picture was not found.").waitFor();
  });
  await check("a gallery draws png, jpg and webp, and a note's text as it reads", async () => {
    await list("type:Book");
    await drawn(card("Books/Dune.md").locator("img.bv-cover"));
    await drawn(card("Books/Shore.md").locator("img.bv-cover"));
    const words = card("Books/Plain words.md").locator(".bv-page");
    await words.locator("strong", { hasText: "begins" }).waitFor();
    assert.equal(await words.locator("table td").count(), 2);
    assert.equal(await words.locator("mark").innerText(), "marks");
    assert.ok(!await card("Books/Plain words.md").locator("img.bv-cover").count());
    assert.doesNotMatch(await words.innerText(), /\*\*|==|\[\[|\|/);
    await shot("gallery");
  });
  await check("the Files gallery shows each file and hides the file property", async () => {
    await list("files");
    for (const name of ["dune.jpg", "shore.webp", "ada.png"]) await drawn(card(`Files/${name}.md`).locator("img.bv-cover"));
    await card("Files/plan.docx.md").waitFor();
    assert.equal(await page.locator(".bv-card .bv-props .bv-prop").count(), 0, "no file property under any of them");
    assert.equal(await text(page, "Views/Files.base"), OLD_FILES_BASE, "the view's file is as it was");
    await shot("files");
  });
  await check("a tag lists its notes wherever it is clicked", async () => {
    const lists = async (tag, ...paths) => {
      await (phone ? page.locator(".phone-title", { hasText: `#${tag}` }).last() : page.locator(".base-view h1", { hasText: `#${tag}` })).waitFor();
      await until(`the notes with #${tag}`, async () => JSON.stringify((await page.locator(".base-view tr[data-path]").evaluateAll((rows) => rows.map((row) => row.dataset.path))).sort()) === JSON.stringify(paths.sort()));
      assert.equal(await page.locator("dialog[open]").count(), 0, "nothing opened for editing");
    };
    await note("Book", "Books/Dune.md");
    await page.locator('.ProseMirror [data-open-tag="reading"]').click();
    await lists("reading", "Books/Dune.md", "Notes/Log.md", "People/Ada Berg.md");
    await shot("tag");
    await page.locator('td [data-open-tag="work/lab"]').first().click();
    await lists("work/lab", "People/Ada Berg.md");
    await note("Book", "Books/Dune.md");
    await page.locator('.note-tags [data-open-tag="sf"]').click();
    await lists("sf", "Books/Dune.md");
    await note("Person", "People/Ada Berg.md");
    await page.locator('.note-tags [data-open-tag="reading"]').click();
    await lists("reading", "Books/Dune.md", "Notes/Log.md", "People/Ada Berg.md");
    if (phone) return;
    await page.locator('[data-tag-link="sf"]').click();
    await lists("sf", "Books/Dune.md");
    await page.locator('[data-tag-link="sf"][aria-current="true"]').waitFor();
  });
  if (!phone) await check("a pinned note has its object's icon", async () => {
    await note("Person", "People/Ada Berg.md");
    const own = await page.locator('[data-object-row="type:Person"] svg.icon').first().evaluate((icon) => [icon.innerHTML, icon.dataset.typeColor]);
    await page.getByRole("button", { name: /^Pin/ }).first().click();
    const pin = page.locator(".pin-row button.row svg.icon");
    await pin.waitFor();
    assert.deepEqual(await pin.evaluate((icon) => [icon.innerHTML, icon.dataset.typeColor]), own);
    await shot("pinned");
  });
  await check("no page errors", async () => assert.deepEqual(errors, []));
  await context.close();
}

/** One large gallery is enough: it is the same code at every size and in every theme. */
async function many() {
  const { context, page, errors } = await open(browser, { width: 1440, height: 900, phone: false }, "light", MANY);
  try {
    await page.locator('[data-object-row="type:Recipe"]').click();
    await page.locator("img.bv-cover").first().waitFor();
    // Only the cards near the view are drawn: scroll from the first to the last and note each.
    const seen = await page.evaluate(async () => {
      let box = document.querySelector(".bv-card");
      while (box && !(box.scrollHeight > box.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      const paths = new Set();
      for (let still = 0; still < 100;) {
        const waiting = document.querySelector(".bv-card.bv-wait");
        for (const card of document.querySelectorAll(".bv-card[data-path]")) paths.add(card.dataset.path);
        const before = box.scrollTop;
        if (!waiting) box.scrollTop += box.clientHeight / 2;
        await new Promise((done) => setTimeout(done, 20));
        still = box.scrollTop === before ? still + 1 : 0;
      }
      box.scrollTop = 0;
      return paths.size;
    });
    assert.equal(seen, 1000, "every one of them can be seen");
    const frames = await page.evaluate(async () => {
      let box = document.querySelector(".bv-card");
      while (box && !(box.scrollHeight > box.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      const times = [];
      let last = performance.now();
      for (let step = 1; step <= 200; step += 1) {
        box.scrollTop = box.scrollHeight * step / 200;
        await new Promise(requestAnimationFrame);
        times.push(performance.now() - last);
        last = performance.now();
      }
      return times.sort((a, b) => a - b)[100];
    });
    await page.locator(".bv-card").last().scrollIntoViewIfNeeded();
    await until("the pictures at the end", () => page.locator('.bv-card[data-path="Recipes/Recipe 0998.md"] img.bv-cover').count());
    const held = await page.locator("img.bv-cover").count();
    console.log(`     1,000 cards: ${Math.round(frames)} ms a frame while scrolling, ${held} pictures held`);
    assert.ok(held < 60, `${held} pictures are held`);
    // Generous: a shared machine. What it guards against is a second a frame.
    assert.ok(frames < 250, `${frames} ms a frame`);
    assert.deepEqual(errors, []);
    console.log("ok   a gallery of 1,000 notes");
  } catch (error) {
    failures.push("a gallery of 1,000 notes");
    console.error(`FAIL a gallery of 1,000 notes\n     ${error.message}`);
    await page.screenshot({ path: join(shots, "FAIL-many.png") }).catch(() => {});
  }
  await context.close();
}

try {
  for (const viewport of viewports) for (const theme of themes) await scenario(viewport, theme);
  if (!args.includes("--phone-only")) await many();
} finally {
  await browser.close();
  server.close();
}
console.log(`screenshots: ${shots}`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n")}`); process.exit(1); }
console.log("object media scenarios passed");
