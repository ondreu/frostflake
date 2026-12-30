#!/usr/bin/env node
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, resolve, sep } from "node:path";
import { choosePhoneHome, openPhoneSettings, toDock } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const browserType = require("playwright")[values.browser];
assert.ok(browserType, `Unknown browser ${values.browser}`);

const dist = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const name = new URL(request.url, "http://localhost").pathname;
  const path = resolve(dist, `.${name === "/" ? "/index.html" : name}`);
  if (!path.startsWith(dist + sep) || !(await stat(path).catch(() => null))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

function pdf() {
  const drawing = "0 0 0 rg 10 10 30 30 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 60] /Contents 4 0 R >>",
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = source.length;
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = source.length;
  source += "xref\n0 5\n0000000000 65535 f \n";
  for (const offset of offsets) source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(source + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

function audio() {
  const samples = 1600;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

const files = [
  ["Roadmap.md", Buffer.from("# Roadmap\n\nBody.\n")],
  ["Index.md", Buffer.from("See [[Roadmap]], [[Roadmap|shown]] and [[Roadmap#Roadmap]].\n")],
  ["Alpha.md", Buffer.from("---\ntype: Note\n---\n\n# Original\n\nSee [[Beta]].\n\n- [/] Active sample #task\n")],
  ["Beta.md", Buffer.from("---\ntype: Note\n---\n\n# Linked note\n\nSee [[Alpha]].\n\nOpen [[Standalone.pdf]] or [[Standalone.wav]].\n")],
  ["Example.base", Buffer.from("views:\n  - type: table\n    name: Table\n")],
  ["Canvas.canvas", Buffer.from('{"nodes":[],"edges":[]}')],
  ["Table.csv", Buffer.from("Column\nValue\n")],
  ["Sample.pdf", pdf()],
  ["Sound.wav", audio()],
  ["Standalone.pdf", pdf()],
  ["Standalone.wav", audio()],
  ["PDF Wrapper.md", Buffer.from('---\ntype: File\nfile: "[[Sample.pdf]]"\n---\n\n# PDF document\n')],
  ["Audio Wrapper.md", Buffer.from('---\ntype: File\nfile: "[[Sound.wav]]"\n---\n\n# Audio document\n')],
].map(([path, bytes]) => [path, Array.from(bytes)]);

async function seed(page) {
  await page.goto(`${origin}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store.kind === "opfs");
  const sketch = await page.evaluate(async (fixtures) => {
    const { core, store, host } = window.pkmSpike;
    for (const { path, source } of await core.seedPlan("2026-12-20", true, false)) {
      await store.put(path, new TextEncoder().encode(source));
    }
    for (const [path, bytes] of fixtures) await store.put(path, new Uint8Array(bytes));
    const drawing = await host.createDrawing("Sketch.excalidraw.md");
    const note = await host.readNote("Alpha.md");
    const start = new TextEncoder().encode(note.source.slice(0, note.source.indexOf("Original"))).length;
    await host.editNote({ path: note.path, revision: note.revision,
      patches: [{ startByte: start, endByte: start + "Original".length, replacement: "Current" }] });
    return drawing.path;
  }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store.kind === "opfs");
  return sketch;
}

async function chooseFile(page, title, path, shown = path) {
  await page.keyboard.press("Control+K");
  const search = page.getByRole("dialog", { name: "Go to file" }).getByRole("combobox");
  await search.fill(title);
  await page.getByRole("dialog", { name: "Go to file" }).locator(`[role="option"][title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${shown}"]`).waitFor({ state: "attached" });
}

async function rename(page, path, title, commit) {
  await page.locator(`.note-header[data-path="${path}"] [data-document-title]`).click();
  const input = page.getByRole("textbox", { name: "Title", exact: true });
  await input.fill(title);
  if (commit === "blur") await input.blur();
  else await input.press(commit);
}

/** Example.base in the list of views in the main area. */
const inList = (page) => page.locator('.base-view button.base-open[title="Example.base"]');

const browser = await browserType.launch({ executablePath: process.env.FROSTFLAKE_PROBE_BROWSER || undefined });
const failures = [];
try {
  for (const [width, height] of [[1440, 900], [412, 915]]) {
    for (const mode of ["light", "dark"]) {
      const phone = width === 412;
      const label = `OPFS ${width}x${height} ${mode}`;
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: mode, hasTouch: phone });
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await context.addInitScript((theme) => {
        if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify({ mode: theme }));
      }, mode);
      async function check(name, run) {
        try {
          await run();
          console.log(`PASS ${label} ${name}`);
        } catch (error) {
          failures.push(`${label} ${name}: ${error.message}`);
          console.error(`FAIL ${failures.at(-1)}`);
        }
      }
      try {
        await check("6 Welcome shows three ways to begin and four others, with one short line each", async () => {
          await page.goto(origin);
          const choices = page.locator(".welcome-choice");
          await choices.last().waitFor();
          assert.equal(await choices.count(), 7);
          assert.deepEqual(await choices.locator("small").allTextContents(),
            ["People, projects, books, each with its own list.", "A notebook that shows how the app works, to try things in.", "Your own folders, with nothing set up for you.",
              "Open an existing Markdown folder.", "Your notes are on another device already. Bring them here.",
              "Your notes on a computer that is not yours. Nothing stays on it.", "See a preview before anything is copied."]);
          assert.equal(await page.locator(".welcome-head p, .quiet-welcome footer, .welcome-hint").count(), 0);
        });

        const sketch = await seed(page);
        await check("1 compact spacing applies without an explicit preference", async () => {
          await page.locator('html[data-density="compact"]').waitFor();
          assert.equal(await page.locator("html").getAttribute("data-theme"), mode);
          await page.evaluate(() => {
            const saved = JSON.parse(localStorage.getItem("pkm-settings"));
            localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, density: "comfortable" }));
          });
          await page.reload();
          await page.locator('html[data-density="comfortable"]').waitFor();
        });

        await check("2 bases are reachable without a pinned strip", async () => {
          await page.locator(phone ? ".phone-shell" : ".glacier-shell").waitFor();
          assert.equal(await page.locator('.bases-nav, .side-pinned button[title="Example.base"]').count(), 0);
          if (phone) await page.locator(".phone-dock").getByRole("button", { name: "Objects", exact: true }).click();
          const objects = page.getByRole("navigation", { name: "Objects", exact: true });

          await objects.locator('[data-object-row="views"]').click();
          await inList(page).waitFor();
          if (!phone) await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
          else {
            await page.locator(".phone-pill").getByRole("button", { name: "Back", exact: true }).click();
            await page.locator(".phone-dock").getByRole("button", { name: "Home", exact: true }).click();
          }
        });

        await check("3 one setting controls Home and new desktop tabs", async () => {
          // The phone starts on Quick access and keeps its own choice of home page.
          if (phone) { await page.locator(".phone-quick:visible").waitFor(); await choosePhoneHome(page, "Hearth"); }
          await page.locator(".hearth:visible").waitFor();
          assert.equal(await page.locator(".quick-access:visible, .phone-quick:visible").count(), 0);
          if (!phone) {
            await page.getByRole("button", { name: "New tab", exact: true }).click();
            await page.getByRole("tab", { name: "Hearth", selected: true }).waitFor();
            await page.getByRole("button", { name: "Settings", exact: true }).first().click();
          } else await openPhoneSettings(page);
          const settings = page.getByRole(phone ? "dialog" : "region", { name: "Settings" });
          await settings.getByRole("button", { name: "Workspace", exact: true }).click();
          await settings.getByRole("group", { name: "Home page", exact: true }).getByRole("button", { name: "Quick access" }).click();
          await settings.getByRole("button", { name: "Close settings" }).first().click();
          if (!phone) await page.getByRole("button", { name: "New tab", exact: true }).click();
          await page.locator(phone ? ".phone-quick:visible" : ".quick-access:visible").waitFor();
          assert.equal(await page.locator(".hearth:visible").count(), 0);
          assert.equal(await page.getByRole("button", { name: "Hearth", exact: true }).count(), 0);
        });

        await check("4 note links and Back/Forward stay in the current tab", async () => {
          await chooseFile(page, "Alpha", "Alpha.md");
          await page.locator(".preview .wikilink").getByText("Beta", { exact: true }).click();
          await page.locator('.note-header[data-path="Beta.md"]:visible').waitFor();
          if (phone) await page.goBack();
          else await page.locator(".document-navigation").getByRole("button", { name: "Back" }).click();
          await page.locator('.note-header[data-path="Alpha.md"]:visible').waitFor();
          await page.keyboard.press("Alt+ArrowRight");
          await page.locator('.note-header[data-path="Beta.md"]:visible').waitFor();
          await page.evaluate(() => window.dispatchEvent(new MouseEvent("mouseup", { button: 3, cancelable: true })));
          await page.locator('.note-header[data-path="Alpha.md"]:visible').waitFor();
          if (!phone) {
            const objects = page.getByRole("navigation", { name: "Objects", exact: true });

            await objects.locator('[data-object-row="views"]').click();
            await inList(page).click();
            await page.locator('[data-workspace-tab="file:Example.base"][data-active=true]').waitFor();
            // Back leads to the list of views, then to the note it was opened from.
            await page.keyboard.press("Alt+ArrowLeft");
            await inList(page).waitFor();
            await page.keyboard.press("Alt+ArrowLeft");
            await page.locator('.note-header[data-path="Alpha.md"]:visible').waitFor();
          }
        });

        await check("9 a saved version renders read-only and restores through the existing action", async () => {
          if (!(await page.locator('.note-header[data-path="Alpha.md"]:visible').count())) await chooseFile(page, "Alpha", "Alpha.md");
          if (phone) await page.locator(".phone-pill").getByRole("button", { name: "More", exact: true }).click();
          else await page.getByLabel("View options", { exact: true }).click();
          await page.getByRole(phone ? "menuitem" : "button", { name: "Version history", exact: true }).click();
          const dialog = page.getByRole("dialog", { name: "Version history" });
          const version = dialog.locator(".history-timeline button").first();
          await version.waitFor();
          const preview = dialog.locator(".history-preview");
          await preview.getByRole("heading", { name: "Original", exact: true }).waitFor();
          assert.equal(await preview.locator('[contenteditable="true"]').count(), 0);
          await preview.getByRole("button", { name: "Show differences" }).click();
          await preview.getByRole("list", { name: "Differences" }).waitFor();
          await preview.getByRole("button", { name: "Restore as new version" }).click();
          await preview.getByRole("button", { name: "Yes, restore this version" }).click();
          await dialog.waitFor({ state: "hidden" });
          assert.match(await page.evaluate(() => window.pkmSpike.host.readNote("Alpha.md").then((note) => note.source)), /# Original/);
        });

        await check("5b the title heading is the one title; editing it renames the note on leave", async () => {
          const paths = () => page.evaluate(() => window.pkmSpike.store.list());
          const until = async (test, what) => {
            for (let i = 0; i < 40; i += 1) { if (test(await paths())) return; await page.waitForTimeout(250); }
            assert.fail(what);
          };
          const retitle = async (text) => {
            const heading = page.locator(".preview h1:visible").first();
            await heading.click({ clickCount: 3 });
            await page.keyboard.type(text);
          };
          const leave = () => page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
          await chooseFile(page, "Roadmap", "Roadmap.md");
          // One title: the page heading is hidden while the body's H1 is the title.
          assert.equal(await page.locator('.note-header[data-path="Roadmap.md"] h1:visible').count(), 0);
          // Typed and left at once, inside the editor's save debounce.
          await retitle("Plan 2026");
          await leave();
          await until((list) => list.includes("Plan 2026.md") && !list.includes("Roadmap.md"), "the note was not renamed after leaving its title");
          // The file moves first and its inbound links are rewritten after it.
          const readIndex = () => page.evaluate(() => window.pkmSpike.host.readNote("Index.md").then((note) => note.source));
          let index = await readIndex();
          for (let i = 0; i < 40 && index.includes("[[Roadmap"); i += 1) { await page.waitForTimeout(250); index = await readIndex(); }
          assert.match(index, /\[\[Plan 2026\]\]/);
          assert.doesNotMatch(index, /\[\[Roadmap/);
          const moved = await page.evaluate(() => window.pkmSpike.host.readNote("Plan 2026.md").then((note) => note.source));
          assert.match(moved, /^# Plan 2026\n\nBody\.\n$/);
          // Typed away, saved, typed back, left: nothing is renamed.
          await page.locator('.note-header[data-path="Plan 2026.md"]').waitFor({ state: "attached" });
          await retitle("Temp 2026");
          await page.waitForTimeout(1800);
          await retitle("Plan 2026");
          await leave();
          await page.waitForTimeout(3500);
          const after = await paths();
          assert.ok(after.includes("Plan 2026.md") && !after.includes("Temp 2026.md"), `typed back: ${after.join(", ")}`);
        });

        await check("5 inline title handles Escape, collision, blur and link updates", async () => {
          if (!(await page.locator('.note-header[data-path="Alpha.md"]:visible').count())) await chooseFile(page, "Alpha", "Alpha.md");
          await rename(page, "Alpha.md", "Cancelled", "Escape");
          await rename(page, "Alpha.md", "Beta", "Enter");
          const collision = page.locator(".document-title-error");
          await collision.waitFor();
          assert.equal(await collision.textContent(), "A file with that name already exists.");
          const input = page.getByRole("textbox", { name: "Title", exact: true });
          await input.fill("Renamed Alpha");
          await input.blur();
          await page.locator('.note-header[data-path="Renamed Alpha.md"]:visible').waitFor();
          const source = await page.evaluate(() => window.pkmSpike.host.readNote("Beta.md").then((note) => note.source));
          assert.match(source, /See \[\[Renamed Alpha(?:\|[^\]]+)?\]\]\.\n/);
          if (!phone) {
            for (const [title, path, next] of [
              ["Canvas", "Canvas.canvas", "Moved canvas"],
              ["Table", "Table.csv", "Moved table"],
              ["Sketch", sketch, "Moved drawing"],
              ["PDF Wrapper", "PDF Wrapper.md", "Moved PDF wrapper"],
            ]) {
              await chooseFile(page, title, path);
              await rename(page, path, next, "Enter");
              const destination = path.replace(/[^/]+?(?=\.(?:excalidraw\.)?[^./]+$)/, next);
              await page.locator(`.note-header[data-path="${destination}"]:visible`).waitFor();
              const [old, moved] = await page.evaluate(async ([from, to]) => {
                const paths = await window.pkmSpike.store.list();
                return [paths.includes(from), paths.includes(to)];
              }, [path, destination]);
              assert.deepEqual([old, moved], [false, true]);
            }
            const objects = page.getByRole("navigation", { name: "Objects", exact: true });

            await objects.locator('[data-object-row="views"]').click();
            // The rows come late: a name typed before them must not be lost.
            await page.evaluate(() => {
              const { host } = window.pkmSpike;
              const query = host.askBase;
              window.rowsLater = new Promise((show) => {
                host.askBase = async (...asked) => {
                  await new Promise((done) => setTimeout(done, 1200));
                  host.askBase = query;
                  setTimeout(show, 300);
                  return query.apply(host, asked);
                };
              });
            });
            await inList(page).click();
            await page.locator(".base-view-loading [data-document-title]").click();
            const baseTitle = page.getByRole("textbox", { name: "Title", exact: true });
            await baseTitle.fill("Moved base");
            await page.evaluate(() => window.rowsLater);
            await page.locator(".base-view .bv-total").waitFor();
            await baseTitle.press("Enter");
            await page.locator(".base-title").getByText("Moved base", { exact: true }).waitFor();
          }
        });

        await check("7 and 8 themed options, in-progress checkboxes and board cards", async () => {
          const switcher = page.getByRole("dialog", { name: "Go to file" });
          if (await switcher.isVisible()) await page.keyboard.press("Escape");
          const title = page.locator(".document-title-edit input");
          if (await title.count()) await title.press("Escape");
          if (phone) {
            await toDock(page);
            await page.locator(".phone-dock").getByRole("button", { name: /^Tasks/ }).click();
          } else {
            await page.locator(".sidebar-shortcuts").getByRole("button", { name: /^Tasks/ }).click();
          }
          const tasks = page.locator(".tasks-view:visible");
          await tasks.waitFor();
          const progress = tasks.getByRole("checkbox", { name: /Active sample.*In progress/ });
          await progress.waitFor().catch(async (error) => {
            throw new Error(`${error.message}
Tasks: ${await tasks.innerText()}`);
          });
          assert.equal(await tasks.getByRole("checkbox", { name: /Active sample.*In progress/ }).getAttribute("aria-checked"), "mixed");
          const colors = await page.evaluate(() => {
            const select = document.createElement("select");
            const option = new Option("Theme");
            select.append(option);
            const sample = document.createElement("span");
            sample.style.backgroundColor = "var(--color-surface)";
            document.body.append(select, sample);
            try {
              return [getComputedStyle(option).backgroundColor, getComputedStyle(sample).backgroundColor];
            } finally { select.remove(); sample.remove(); }
          });
          assert.equal(colors[0], colors[1]);
          if (!phone) {
            await tasks.getByRole("button", { name: "Board", exact: true }).click();
            const card = tasks.locator(".tcard").getByText(/Active sample/);
            await card.waitFor();
            assert.equal(await tasks.locator(".tcard select").count(), 0);
            await card.dragTo(tasks.getByRole("region", { name: "Done", exact: true }));
            await tasks.getByRole("region", { name: "Done", exact: true }).getByText(/Active sample/).waitFor();
          }
        });

        await check("10 PDF and audio open from links and inside File wrappers", async () => {
          if (phone) await page.locator(".phone-dock").getByRole("button", { name: "Home", exact: true }).click();
          const paths = await page.evaluate(() => window.pkmSpike.store.list());
          const wrapper = paths.includes("Moved PDF wrapper.md") ? "Moved PDF wrapper" : "PDF Wrapper";
          await chooseFile(page, wrapper, `${wrapper}.md`);
          const canvas = page.locator(".file-object-preview canvas[data-pdf-page]"); // drawn, not only there
          await canvas.waitFor();
          assert.equal(await canvas.evaluate((surface) => surface.getContext("2d").getImageData(40, 60, 1, 1).data[0]), 0);
          await chooseFile(page, "Audio Wrapper", "Audio Wrapper.md");
          const player = page.locator(".file-object-preview .sound-row");
          await player.waitFor();
          await page.waitForFunction(() => document.querySelector(".file-object-preview audio")?.duration > 0);
          await page.evaluate(() => {
            const audio = document.querySelector(".file-object-preview audio");
            if (!(audio instanceof HTMLAudioElement)) throw new Error("Missing audio player");
            return audio.play();
          });
          await chooseFile(page, "Beta", "Beta.md");
          await page.locator(".preview").getByText("Standalone.pdf", { exact: true }).click();
          await page.locator(".att-view .annotate-page canvas:visible").first().waitFor();
          await page.keyboard.press("Alt+ArrowLeft");
          await page.locator('.note-header[data-path="Beta.md"]:visible').waitFor();
          await page.locator(".preview").getByText("Standalone.wav", { exact: true }).click();
          await page.waitForFunction(() => document.querySelector(".att-view audio")?.duration > 0);
        });

        assert.deepEqual(errors, [], `${label} page errors`);
      } finally {
        await context.close();
      }
    }
  }
  assert.deepEqual(failures, [], "Shell fixes probe failures");
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
