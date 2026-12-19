#!/usr/bin/env node
// Long-session reproduction probe for "A browser file is temporarily
// unavailable" / "Could not refresh the file list" in the production web app.
//
// Playwright Chromium with a persistent profile (OPFS lives on disk), a built
// apps/web/dist served exactly like scripts/web_ui_slice2.mjs. Creates a
// browser notebook with the app's own starter notes through the welcome UI,
// then runs a realistic 12-minute loop: open notes, type into the editor
// (autosave), switch Files/Objects/Hearth/Tasks/Views, create a note, rename
// one, move one by drag, and idle 60 s now and then.
//
// Every host/store rejection is recorded in the PAGE only through an init
// script (never shown in the UI): method, elapsed time, real error name,
// message with paths redacted to their lengths, and a redacted stack. The DOM
// is watched for both user-visible sentences and the first occurrence is
// timestamped. Timers and workers are logged when their callback/URL names a
// sync, snapshot, index, draft or Hearth background job.
//
//   node scripts/web_long_session_probe.mjs --build <sha> --tag <label> \
//        [--minutes 12] [--idle-every 5]
// Needs `npm --prefix apps/web run build` first. Run through
// scripts/run_heavy.sh --exclusive --wait.
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    build: { type: "string", default: "unknown" },
    tag: { type: "string", default: "run" },
    minutes: { type: "string", default: "12" },
    "idle-every": { type: "string", default: "5" },
  },
});
const minutes = Number(options.minutes);
const idleEvery = Number(options["idle-every"]);
if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(idleEvery) || idleEvery <= 0) {
  throw new Error("--minutes and --idle-every must be positive numbers");
}
if (!/^[A-Za-z0-9._-]+$/.test(options.tag)) throw new Error("--tag must be a simple label");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
if (!(await stat(join(dist, "index.html")).catch(() => null))?.isFile()) {
  throw new Error(`no built bundle at ${dist}; run npm --prefix apps/web run build first`);
}
const evidence = join(root, "test-results", "unavailable-repro");
await mkdir(evidence, { recursive: true });
const eventsFile = join(evidence, `${options.tag}.events.jsonl`);
const summaryFile = join(evidence, `${options.tag}.json`);
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;

// Runs inside the page before any app module loads. Nothing here writes to
// the visible DOM: diagnostics stay in window.__ffProbe and the Node log.
const INSTRUMENT = () => {
  const probe = {
    t0: Date.now(), failures: [], calls: [], dom: [], timers: [], workers: [], marks: [],
  };
  window.__ffProbe = probe;
  const cap = (list, item, limit = 500) => { if (list.length < limit) list.push(item); };
  const redact = (text) => String(text ?? "")
    .replace(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+/g, (m) => `<path:${m.length}>`)
    .replace(/https?:\/\/[^\s)"']+/g, (m) => `<url:${m.length}>`)
    .slice(0, 900);
  const elapsed = () => Math.round(performance.now());
  const wrap = (object, site) => {
    if (!object) return;
    const names = new Set();
    let current = object;
    for (let depth = 0; current && depth < 3; depth += 1) {
      for (const name of Object.getOwnPropertyNames(current)) names.add(name);
      current = Object.getPrototypeOf(current);
    }
    for (const name of names) {
      if (name === "constructor" || name.startsWith("__ff")) continue;
      let original;
      try { original = object[name]; } catch { continue; }
      if (typeof original !== "function" || original.__ffWrapped) continue;
      const replacement = async function (...args) {
        const started = performance.now();
        try { return await original.apply(this, args); }
        catch (error) {
          let stack = "";
          try { stack = new Error("call site").stack ?? ""; } catch { /* nothing */ }
          cap(probe.failures, {
            site: `${site}.${name}`, elapsedMs: Math.round(performance.now()),
            name: error?.name ?? (typeof error), message: redact(error?.message ?? String(error)),
            errorStack: redact(error?.stack ?? "").split("\n").slice(0, 8).join(" | "),
            callStack: redact(stack).split("\n").slice(1, 8).join(" | "),
          });
          throw error;
        } finally {
          const ms = Math.round(performance.now() - started);
          cap(probe.calls, { site: `${site}.${name}`, elapsedMs: elapsed(), ms }, 3000);
        }
      };
      replacement.__ffWrapped = true;
      try { object[name] = replacement; } catch { /* non-writable binding */ }
    }
  };
  Object.defineProperty(window, "pkmSpike", {
    configurable: true,
    get: () => probe.spike,
    set: (value) => {
      probe.spike = value;
      if (!value) return;
      wrap(value.store, "store");
      wrap(value.host, "host");
    },
  });

  // Background work: intervals whose callback names a known job, and workers.
  const nativeInterval = window.setInterval.bind(window);
  const backgroundPattern = /sync|snapshot|index|draft|hearth|card|autosave/i;
  window.setInterval = function (callback, ms, ...rest) {
    if (typeof callback === "function" && backgroundPattern.test(String(callback).slice(0, 600))) {
      const wrapped = function (...args) {
        cap(probe.timers, { elapsedMs: elapsed(), ms, snippet: redact(String(callback).slice(0, 160)) }, 200);
        return callback.apply(this, args);
      };
      return nativeInterval(wrapped, ms, ...rest);
    }
    return nativeInterval(callback, ms, ...rest);
  };
  const NativeWorker = window.Worker;
  if (NativeWorker) {
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        cap(probe.workers, { elapsedMs: elapsed(), url: redact(String(args[0])) }, 100);
      }
    };
  }

  // User-visible sentences: record the phrase and its first timestamp only.
  const phrases = ["A browser file is temporarily unavailable", "Could not refresh the file list"];
  const seen = new Set();
  window.setInterval(() => {
    let text = "";
    try { text = document.body?.innerText ?? ""; } catch { return; }
    for (const phrase of phrases) {
      if (!seen.has(phrase) && text.includes(phrase)) {
        seen.add(phrase);
        cap(probe.dom, { elapsedMs: elapsed(), phrase });
      }
    }
    for (const mark of performance.getEntriesByType("mark")) {
      if (!mark.name.startsWith("ff:") || probe.marks.some((m) => m.name === mark.name)) continue;
      cap(probe.marks, { elapsedMs: elapsed(), name: mark.name }, 100);
    }
  }, 250);
};

const summary = {
  build: options.build, tag: options.tag, startedAt: new Date().toISOString(),
  minutes, viewport: "1440x900", store: null, starterFiles: 0,
  durationMs: 0, steps: [], stepFailures: [], failureCounts: {},
  firstDom: {}, domCount: 0, marks: [], workers: [], pageErrors: [], consoleErrors: [],
  sampleFailures: [], stepCycles: 0, idles: 0,
};
const collect = async (page) => {
  const seen = await page.evaluate(() => {
    const probe = window.__ffProbe;
    if (!probe) return { failures: [], dom: [], calls: [], timers: [], workers: [], marks: [] };
    return {
      failures: probe.failures.splice(0), dom: probe.dom.splice(0), calls: probe.calls.splice(0),
      timers: probe.timers.splice(0), workers: probe.workers.splice(0), marks: probe.marks.splice(0),
    };
  });
  if (seen.failures.length || seen.dom.length || seen.timers.length || seen.workers.length || seen.marks.length) {
    await appendFile(eventsFile, `${JSON.stringify({ at: Date.now() - startWall, ...seen })}\n`);
  }
  for (const item of seen.failures) {
    const key = `${item.name}@${item.site}`;
    summary.failureCounts[key] = (summary.failureCounts[key] ?? 0) + 1;
    if (summary.sampleFailures.length < 30) summary.sampleFailures.push(item);
  }
  for (const item of seen.dom) {
    summary.domCount += 1;
    if (!summary.firstDom[item.phrase]) summary.firstDom[item.phrase] = item.elapsedMs;
  }
  for (const item of seen.marks) if (!summary.marks.some((m) => m.name === item.name)) summary.marks.push(item);
  for (const item of seen.workers) if (!summary.workers.some((m) => m.url === item.url)) summary.workers.push(item);
  summary.backgroundTicks = (summary.backgroundTicks ?? 0) + seen.timers.length;
  return seen;
};

let profile;
let context;
const startWall = Date.now();
const step = async (name, fn) => {
  try {
    const detail = await fn();
    summary.steps.push({ name, atMs: Date.now() - startWall, ok: true, detail });
    return true;
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 220);
    summary.stepFailures.push({ name, atMs: Date.now() - startWall, message });
    console.log(`STEP-FAIL ${name}: ${message}`);
    return false;
  }
};
const clickMode = async (page, name) => page.getByRole("group", { name: "Explorer mode" })
  .getByRole("button", { name, exact: true }).dispatchEvent("click");
const clickMain = async (page, name) => {
  const selectors = {
    Hearth: 'button[aria-label="Hearth"]',
    Tasks: "button.tasks-open",
    Views: 'nav[aria-label="Vault"] button:has-text("Bases")',
  };
  const selector = selectors[name];
  if (!selector) throw new Error(`unknown view ${name}`);
  await page.locator(selector).first().dispatchEvent("click");
};
const backToExplorer = async (page) => {
  await page.getByRole("button", { name: "Files", exact: true }).first().dispatchEvent("click");
  await page.locator('nav[aria-label="Files"]').waitFor({ timeout: 6000 });
};
const openNote = async (page, path) => {
  if (path.includes("/")) {
    for (const folder of path.split("/").slice(0, -1)) {
      const row = page.locator(`[data-explorer-folder="${folder}"]`);
      if (await row.count() && await row.getAttribute("aria-expanded") === "false") await row.click({ timeout: 4000 });
    }
  }
  await page.locator(`[data-explorer-note="${path}"]`).click({ timeout: 5000 });
  await page.locator(".doc-scroll:visible").first().waitFor({ timeout: 5000 });
};
const contextMenuOn = async (page, selector) => page.evaluate((target) => {
  const element = document.querySelector(target);
  if (!element) throw new Error("row not found");
  const rect = element.getBoundingClientRect();
  element.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: Math.min(rect.x + 30, innerWidth - 20),
    clientY: Math.min(rect.y + 10, innerHeight - 20),
  }));
}, selector);

try {
  profile = await mkdtemp(join(tmpdir(), "unavailable-repro-"));
  context = await chromium.launchPersistentContext(profile, {
    headless: true, viewport: { width: 1440, height: 900 }, colorScheme: "light",
  });
  await context.addInitScript(INSTRUMENT);
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => summary.pageErrors.push(String(error?.stack ?? error).split("\n").slice(0, 3).join(" | ").slice(0, 400)));
  page.on("console", (message) => {
    if (message.type() === "error") summary.consoleErrors.push(redactNode(message.text()));
  });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Create a notebook" }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name").fill(`Repro ${options.tag}`);
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store), null, { timeout: 30000 });
  const seed = await page.evaluate(() => ({
    kind: window.pkmSpike.store.kind,
    files: (window.__ffProbe?.calls?.length ?? 0),
    paths: null,
  }));
  summary.store = seed.kind;
  const paths = await page.evaluate(async () => {
    const all = await window.pkmSpike.host.listPaths().catch(() => []);
    return all.filter((path) => /\.md$/i.test(path));
  });
  summary.starterFiles = paths.length;
  await collect(page);
  console.log(`SEEDED build=${options.build} tag=${options.tag} store=${seed.kind} files=${paths.length} at=${Date.now() - startWall}ms`);
  // pkmSpike is assigned as soon as the bundle boots; React paints a frame
  // later. Wait for real content before driving any view.
  await page.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 0, null, { timeout: 15000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  await step("nav/explorer", async () => {
    // Desktop shells already open Explorer; phone shells need the dock click.
    if (await page.locator('nav[aria-label="Files"]').count()) return "already open";
    const dock = page.getByRole("navigation", { name: "Main", exact: true });
    if (await dock.count()) await dock.getByRole("button", { name: "Explorer" }).dispatchEvent("click");
    await page.locator('nav[aria-label="Files"]').waitFor({ timeout: 8000 });
    return "explorer";
  });
  const diag = await page.evaluate(() => ({
    text: document.body.innerText.slice(0, 260).replace(/\s+/g, " "),
    navs: Array.from(document.querySelectorAll("nav"), (n) => n.getAttribute("aria-label")).slice(0, 12),
    mainButtons: Array.from(document.querySelectorAll('nav[aria-label="Main"] button'), (b) => b.textContent.trim()).slice(0, 20),
    rows: document.querySelectorAll("[data-explorer-note]").length,
    editors: document.querySelectorAll(".ProseMirror").length,
  }));
  console.log(`DIAG ${JSON.stringify(diag)}`);

  const budget = minutes * 60_000;
  let cycle = 0;
  let idleAt = idleEvery;
  while (Date.now() - startWall < budget) {
    cycle += 1;
    summary.stepCycles = cycle;
    const target = paths[(cycle * 3) % Math.max(1, paths.length)];
    await step(`c${cycle}/back`, () => backToExplorer(page));
    await step(`c${cycle}/open`, () => openNote(page, target ?? "Start here.md"));
    await step(`c${cycle}/type`, async () => {
      const editor = page.locator(".ProseMirror:visible").first();
      await editor.click({ timeout: 4000 });
      await page.keyboard.type(` session ${cycle} `);
      await page.waitForTimeout(1200);
      return "typed";
    });
    await step(`c${cycle}/objects`, async () => { await clickMode(page, "Objects"); return "objects"; });
    await step(`c${cycle}/files`, async () => { await clickMode(page, "Files"); return "files"; });
    if (cycle % 2 === 0) await step(`c${cycle}/hearth`, async () => { await clickMain(page, "Hearth"); return "hearth"; });
    if (cycle % 3 === 0) await step(`c${cycle}/tasks`, async () => { await clickMain(page, "Tasks"); return "tasks"; });
    if (cycle % 4 === 0) await step(`c${cycle}/bases`, async () => { await clickMain(page, "Views"); return "views"; });
    if (cycle % 3 === 1) await step(`c${cycle}/new-note`, async () => {
      try {
        await page.locator('[data-explorer-new]').click({ timeout: 4000 });
        await page.locator('[data-command="newNote"]').click({ timeout: 4000 });
        const input = page.locator("dialog[open] input").first();
        await input.fill(`Probe ${cycle}`, { timeout: 4000 });
        await input.press("Enter");
        await page.waitForTimeout(500);
        return "ui-created";
      } catch {
        // Keep the real host write in the loop even when a menu/dialog
        // selector drifts between the two measured bundles.
        const created = await page.evaluate(async (n) => {
          const receipt = await window.pkmSpike.host.createNote({ title: `Probe ${n}`, folder: "" });
          return typeof receipt?.path === "string" ? receipt.path.split("/").length : 0;
        }, cycle);
        return `host-created depth=${created}`;
      }
    });
    if (cycle % 3 === 2) await step(`c${cycle}/rename`, async () => {
      const rows = page.locator("[data-explorer-note]");
      const count = await rows.count();
      if (!count) return "no rows";
      const path = await rows.nth((cycle + 2) % count).getAttribute("data-explorer-note");
      await contextMenuOn(page, `[data-explorer-note="${path}"]`);
      await page.locator('[data-menu-command="rename"]').click({ timeout: 4000 });
      const input = page.locator("[data-explorer-inline]");
      await input.fill(`Renamed ${cycle}`);
      await input.press("Enter");
      return `from ${path.split("/").length} segments`;
    });
    if (cycle % 5 === 3) await step(`c${cycle}/drag`, async () => {
      const note = page.locator("[data-explorer-note]").first();
      const folder = page.locator('[data-explorer-folder]').first();
      if (!(await note.count()) || !(await folder.count())) return "no rows";
      await note.dragTo(folder, { timeout: 6000 });
      return "dragged";
    });
    const seen = await collect(page);
    const first = Object.entries(summary.firstDom).map(([phrase, ms]) => `${phrase.slice(0, 12)}=${Math.round(ms / 1000)}s`).join(",");
    console.log(`TICK ${cycle} elapsed=${Math.round((Date.now() - startWall) / 1000)}s failures=${seen.failures.length} dom=${first || "none"}`);
    if (cycle >= idleAt && Date.now() - startWall < budget - 65_000) {
      summary.idles += 1;
      await step(`c${cycle}/idle60`, async () => { await page.waitForTimeout(60_000); return "idle"; });
      await collect(page);
      idleAt += idleEvery;
    }
  }
  await collect(page);
} catch (error) {
  summary.fatal = String(error?.stack ?? error).slice(0, 1200);
  console.log(`FATAL ${summary.fatal}`);
} finally {
  summary.durationMs = Date.now() - startWall;
  summary.finishedAt = new Date().toISOString();
  await writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  await context?.close().catch(() => undefined);
  server.close();
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => undefined);
}
const dom = Object.entries(summary.firstDom).map(([phrase, ms]) => `${JSON.stringify(phrase)}@${Math.round(ms / 1000)}s`).join(" ");
console.log(`RESULT build=${options.build} tag=${options.tag} store=${summary.store} files=${summary.starterFiles} cycles=${summary.stepCycles} idles=${summary.idles} duration=${Math.round(summary.durationMs / 1000)}s dom=${dom || "none"} failures=${JSON.stringify(summary.failureCounts)} stepsFailed=${summary.stepFailures.length}`);
console.log(`EVIDENCE ${summaryFile} ${eventsFile}`);
if (summary.fatal) process.exitCode = 1;

function redactNode(text) {
  return String(text ?? "")
    .replace(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+/g, (m) => `<path:${m.length}>`)
    .replace(/https?:\/\/[^\s)"']+/g, (m) => `<url:${m.length}>`)
    .slice(0, 300);
}
