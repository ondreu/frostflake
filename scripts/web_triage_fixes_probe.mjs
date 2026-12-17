#!/usr/bin/env node
// Real-renderer assertions for the 17 triaged Dana findings and the five
// PR #65 rework blockers, on a synthetic OPFS vault only. No real disk,
// account, token or user data is touched. Screenshots land in evidence/.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(root, "apps/web");
const require = createRequire(join(webRoot, "package.json"));
const { chromium } = require("playwright");
const dist = join(webRoot, "dist");
const evidence = join(root, "evidence");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const route = new URL(request.url, "http://localhost").pathname;
  const path = join(dist, route.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const verdict = [];
const measure = [];
const check = (name, fn) => {
  try { fn(); verdict.push({ name, ok: true }); }
  catch (error) { verdict.push({ name, ok: false, detail: String(error.message ?? error) }); }
};
const seed = (page) => page.evaluate(async () => {
  const bytes = (text) => new TextEncoder().encode(text);
  await window.pkmSpike.store.put("Projects/Seed.md", bytes("# Seed\n\nA folder that already exists.\n"));
  await window.pkmSpike.store.put("Notes/Atlas.md", bytes("# Atlas\n\n| Item | Count |\n| --- | --- |\n| Apples | 12 |\n| Pears | 8 |\n\n=SUM(B2:B3)\n"));
});
try {
  const syncSource = await readFile(join(root, "packages/ui/src/sync-setup.tsx"), "utf8");
  const labelClass = /<label className="([^"]*)">\s*\{t\("sync\.restore\.words"/.exec(syncSource)?.[1] ?? "";
  const uiCss = await readFile(join(root, "packages/ui/src/ui.css"), "utf8");
  for (const [shell, viewport, theme, density] of [
    ["desktop", { width: 1440, height: 900 }, "light", "comfortable"],
    ["desktop", { width: 1440, height: 900 }, "dark", "compact"],
    ["phone", { width: 412, height: 915 }, "light", "comfortable"],
    ["phone", { width: 412, height: 915 }, "dark", "compact"],
  ]) {
    const label = `${shell}-${theme}-${density}`;
    // Welcome copy is checked in its own context so its localStorage vault
    // cannot change which store the spike page opens.
    const copyContext = await browser.newContext({ viewport });
    const copyPage = await copyContext.newPage();
    await copyPage.goto(url.replace("?store=opfs", ""));
    await copyPage.getByRole("button", { name: "Create a notebook" }).click();
    await copyPage.locator("form.welcome-card").waitFor({ timeout: 15000 });
    const formCopy = await copyPage.evaluate(() => {
      const card = document.querySelector("form.welcome-card");
      return { text: card?.innerText ?? "", buttons: [...(card?.querySelectorAll("button") ?? [])].map((b) => b.textContent.trim()) };
    });
    await copyContext.close();
    check(`${label}: welcome form uses notebook words`, () => {
      assert.ok(formCopy.buttons.includes("Create notebook"), "Create notebook button present");
      assert.ok(!formCopy.buttons.includes("Create vault"), "no Create vault button");
      assert.ok(!/Markdown files/.test(formCopy.text), "no Markdown files helper");
      assert.ok(!/The vault is kept/.test(formCopy.text), "no vault-storage sentence");
    });
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await seed(page);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await page.evaluate(([t, d]) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.dataset.density = d;
    }, [theme, density]);
    const explorerDock = async () => {
      const dock = page.getByRole("navigation", { name: "Main" });
      const explorer = dock.getByRole("button", { name: "Explorer" });
      if (await explorer.count()) {
        await explorer.click();
        await page.locator(".phone-list").waitFor({ timeout: 8000 }).catch(() => {});
      }
    };
    await explorerDock();
    const tree = await page.evaluate(() => {
      const visible = [...document.querySelectorAll("button")].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && /New folder here/.test(b.textContent ?? "");
      });
      const sub = document.querySelector(".tree-new-folder");
      return { visibleCount: visible.length, subDisplay: sub ? getComputedStyle(sub).display : "absent" };
    });
    check(`${label}: Explorer has no permanent New folder here row`, () => {
      assert.equal(tree.visibleCount, 0, "no always-visible new-folder row");
      assert.ok(tree.subDisplay === "none" || tree.subDisplay === "absent", "subfolder action hidden at rest");
    });
    // R5-16: measured CSS/DOM geometry from the production stylesheet.
    const kit = await page.evaluate(([marker, css]) => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
      const form = document.createElement("form");
      form.className = "sync-setup restore-kit";
      const field = document.createElement("label");
      field.className = marker;
      field.textContent = "Recovery words";
      const textarea = document.createElement("textarea");
      textarea.value = "alpha beta gamma";
      field.appendChild(textarea);
      const hint = document.createElement("span");
      hint.className = "instruction";
      hint.textContent = "All 24 words, separated by spaces.";
      field.appendChild(hint);
      const grid = document.createElement("ol");
      grid.className = "kit-words";
      for (let i = 0; i < 4; i += 1) {
        const item = document.createElement("li");
        item.textContent = `word ${i + 1}`;
        grid.appendChild(item);
      }
      form.append(field, grid);
      document.body.appendChild(form);
      const result = {
        marker,
        labelColumns: getComputedStyle(field).gridTemplateColumns,
        wordColumns: getComputedStyle(grid).gridTemplateColumns,
        formWidth: Math.round(form.getBoundingClientRect().width),
        textareaWidth: Math.round(textarea.getBoundingClientRect().width),
        labelHeight: Math.round(field.getBoundingClientRect().height),
        rows: field.querySelectorAll("input,textarea,span").length,
      };
      form.remove();
      style.remove();
      return result;
    }, [labelClass, uiCss]);
    measure.push({ config: label, kind: "R5-16", ...kit });
    check(`${label}: Recovery words field is a full-width single row`, () => {
      assert.notEqual(labelClass, "kit-words", "the words label must not claim the word-grid class");
      assert.ok(kit.wordColumns.split(/\s+/).length >= 3, "the 24-word grid keeps several columns");
      assert.notEqual(kit.labelColumns, kit.wordColumns, "the typed-words label must not use the word grid");
      assert.doesNotMatch(kit.labelColumns, /\s/, `one computed column, got "${kit.labelColumns}"`);
      assert.ok(kit.textareaWidth >= kit.formWidth * 0.8,
        `textarea ${kit.textareaWidth}px must fill most of the ${kit.formWidth}px form`);
    });
    const css = await page.evaluate(() => {
      const rules = [];
      for (const sheet of document.styleSheets) {
        try { for (const rule of sheet.cssRules) if (rule.selectorText) rules.push([rule.selectorText, rule.style.cssText]); }
        catch { /* cross-origin sheet */ }
      }
      const decl = (needle) => rules.filter(([sel]) => sel.includes(needle)).map(([, body]) => body).join(" ");
      const shell = document.createElement("div");
      shell.className = "phone-shell";
      const preview = document.createElement("div");
      preview.className = "preview";
      const details = document.createElement("details");
      details.className = "phone-properties";
      const summary = document.createElement("summary");
      details.appendChild(summary);
      preview.appendChild(details);
      shell.appendChild(preview);
      document.body.appendChild(shell);
      const marker = getComputedStyle(summary, "::after").content;
      shell.remove();
      return { gridSelect: decl(".grid-filter select"), menuRow: decl(".hearth-card-actions__menu button,"), marker };
    });
    check(`${label}: measured CSS contracts`, () => {
      assert.match(css.gridSelect, /min-width: 132px/, "filter select is wide enough for All columns");
      assert.match(css.menuRow, /justify-content: flex-start/, "menu rows are left aligned");
      assert.ok(css.marker && css.marker !== "none", "Properties summary has a visible marker");
    });
    if (shell === "phone") {
      const bar = await page.evaluate(() => {
        const el = document.querySelector(".format-bar");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { overflowX: cs.overflowX, wrap: cs.flexWrap, client: el.clientWidth, scroll: el.scrollWidth };
      });
      if (bar) check(`${label}: format bar fits or wraps`, () => {
        assert.notEqual(bar.overflowX, "auto", "no bare clipped scroller");
        assert.ok(bar.scroll <= bar.client + 2, `no clipped buttons (${bar.scroll} vs ${bar.client})`);
      });
      const hint = await page.evaluate(() => /Ctrl K/.test(document.body.innerText));
      check(`${label}: no Ctrl K hint on phone`, () => assert.equal(hint, false));
    }
    // R5-15 (behavioural): one visible moved-to-trash message. Run before a
    // note is opened: the phone layout unmounts the Explorer tree in note view.
    await explorerDock();
    await page.locator('.tree-row[data-drop-folder="Notes"]').first().dispatchEvent("click");
    await page.locator('.tree-row[data-open-path="Notes/Atlas.md"]').first().waitFor({ state: "attached", timeout: 15000 });
    const target = page.locator('.tree-file:has(.tree-row[data-open-path="Notes/Atlas.md"]) .tree-delete');
    try {
      const count = await target.count();
      if (count === 0) {
        const diag = await page.evaluate(() => ({
          trees: document.querySelectorAll(".tree").length,
          files: document.querySelectorAll(".tree-file").length,
          openPaths: [...document.querySelectorAll(".tree-row[data-open-path]")].map((el) => el.getAttribute("data-open-path")).slice(0, 10),
          explorer: document.querySelector(".explorer")?.innerText?.slice(0, 300) ?? "no explorer",
        }));
        check(`${label}: seeded note row is reachable`, () => assert.fail(JSON.stringify(diag)));
      } else {
        // The phone list can keep a row off-screen; dispatch the control's
        // click so the same Explorer delete path is exercised.
        await target.first().dispatchEvent("click");
      }
      await page.locator(".explorer-trash-notice").waitFor({ timeout: 15000 });
      const notice = await page.locator(".explorer-trash-notice").textContent();
      const exactStatuses = await page.evaluate(() => [...document.querySelectorAll("p,span,button,[role=status]")]
        .filter((el) => el.children.length === 0 && /^moved to trash\.?$/i.test((el.textContent ?? "").trim())).length);
      const duplicateBars = await page.evaluate(() => [...document.querySelectorAll("button")]
        .filter((el) => /^moved to trash\s*·\s*undo$/i.test((el.textContent ?? "").trim())).length);
      measure.push({ config: label, kind: "R5-15", notice: notice?.trim(), exactStatusMessages: exactStatuses, duplicateUndoBars: duplicateBars });
      check(`${label}: one visible moved-to-trash message`, () => {
        assert.equal(notice?.trim(), "Undo", "the notice control is a plain Undo action");
        assert.doesNotMatch((notice ?? "").toLowerCase(), /moved to trash/, "the notice must not repeat the status");
        assert.ok(exactStatuses <= 1, `${exactStatuses} separate moved-to-trash status messages`);
        assert.equal(duplicateBars, 0, "the editor must not add a second Moved to Trash · Undo bar");
      });
    } catch (error) {
      check(`${label}: one visible moved-to-trash message`, () => assert.fail(String(error.message ?? error).slice(0, 300)));
    }
    // R5-8 (behavioural): create a subfolder from the on-demand form.
    await explorerDock();
    // The folder list comes from the Explorer's loaded listings: wait for the
    // seeded folder row before opening the form, then for its option.
    try {
      await page.locator('.tree-row[data-drop-folder="Projects"]').first().waitFor({ state: "attached", timeout: 20000 });
    } catch {
      const diag = await page.evaluate(() => ({
        rows: document.querySelectorAll(".tree-row").length,
        explorer: document.querySelector(".explorer")?.innerText?.slice(0, 200) ?? "no explorer",
        body: document.body.innerText.slice(0, 200),
      }));
      check(`${label}: seeded folder visible in Explorer`, () => assert.fail(JSON.stringify(diag)));
    }
    const newFolder = page.locator(".explorer-actions").getByRole("button", { name: "New folder", exact: true });
    try {
      await newFolder.click();
      const folderForm = page.locator("form.explorer-new-folder");
      const chooser = folderForm.getByLabel("Create in", { exact: true });
      const chooserCount = await chooser.count();
      check(`${label}: the on-demand form offers a parent chooser`, () => assert.equal(chooserCount, 1, "Create in control exists"));
      const options = await chooser.locator("option").allTextContents();
      check(`${label}: an existing folder can be chosen as the parent`, () =>
        assert.ok(options.includes("Projects"), `Projects missing from ${JSON.stringify(options)}`));
      await chooser.selectOption({ label: "Projects" });
      await folderForm.getByLabel("Folder name", { exact: true }).fill("Ideas");
      await folderForm.getByRole("button", { name: "Create folder" }).click();
      await page.locator('.note-header[data-path="Projects/Ideas/New note.md"]').waitFor({ timeout: 20000 });
      check(`${label}: the subfolder was created inside its parent`, () => assert.ok(true, "Projects/Ideas/New note.md opened"));
    } catch (error) {
      check(`${label}: subfolder creation flow`, () => assert.fail(String(error.message ?? error).slice(0, 300)));
    }
    await explorerDock();
    const shot = join(evidence, `triage-${label}.png`);
    await page.screenshot({ path: shot });
    verdict.push({ name: `${label}: screenshot`, ok: true, path: shot });
    await context.close();
  }
  console.log(JSON.stringify({ verdict, measure }, null, 2));
  if (verdict.some((entry) => !entry.ok)) process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
