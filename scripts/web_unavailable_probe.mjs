#!/usr/bin/env node
// WEB-UNAVAILABLE stress probe (OPFS / IndexedDB, real Chromium).
//
// Seeds a synthetic vault of realistic size, then interleaves two tabs, a
// write loop standing in for sync-worker traffic, rapid Explorer
// files -> objects -> files switching, quick note opens and a reload mid-op.
// It records the REAL DOMException name at each failing call site (message
// paths are redacted) and asserts that the Explorer never trades a good file
// tree for an empty one.
//
//   node scripts/web_unavailable_probe.mjs [--runs 5] [--notes 3000]
//        [--store opfs|indexeddb] [--throttle] [--seed 19]
// Needs `npm --prefix apps/web run build` first.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    notes: { type: "string", default: "3000" },
    store: { type: "string", default: "opfs" },
    seed: { type: "string", default: "19" },
    throttle: { type: "boolean", default: false },
    browser: { type: "string", default: "chromium" },
  },
});
const runs = Number(options.runs);
const notes = Number(options.notes);
assert.ok(Number.isInteger(runs) && runs > 0, "--runs must be positive");
assert.ok(Number.isInteger(notes) && notes > 0, "--notes must be positive");
assert.ok(["opfs", "indexeddb"].includes(options.store), "--store is opfs or indexeddb");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/?store=${options.store}`;

const INSTRUMENT = () => {
  window.__ffFailures = [];
  const redact = (text) => String(text ?? "").replace(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+/g, "<path>").slice(0, 140);
  const wrap = (object, site, methods) => {
    if (!object) return;
    for (const method of methods) {
      const original = object[method];
      if (typeof original !== "function" || original.__ffWrapped) continue;
      const replacement = async (...args) => {
        const started = performance.now();
        try { return await original.apply(object, args); }
        catch (error) {
          window.__ffFailures.push({ site: `${site}.${method}`, name: error?.name ?? "Error", message: redact(error?.message) });
          throw error;
        } finally {
          const ms = performance.now() - started;
          if (ms > 400) window.__ffSlow = Math.max(window.__ffSlow ?? 0, ms);
        }
      };
      replacement.__ffWrapped = true;
      try { object[method] = replacement; } catch { /* frozen host method */ }
    }
  };
  let spike;
  Object.defineProperty(window, "pkmSpike", {
    configurable: true,
    get: () => spike,
    set: (value) => {
      spike = value;
      if (!value) return;
      wrap(value.store, "store", ["list", "files", "read", "readBytes", "put"]);
      wrap(value.host, "host", ["listFolder", "listPaths", "readNote"]);
    },
  });
};

const browser = await playwright[options.browser].launch();
let context;
const summary = { runs: 0, failures: [], slowMs: 0, emptyTrees: 0, unavailable: 0, sweeps: 0 };
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  await context.addInitScript(INSTRUMENT);
  if (options.store === "indexeddb") {
    await context.addInitScript(() => {
      Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined, configurable: true });
      Object.defineProperty(navigator.storage, "getDirectory", { value: undefined, configurable: true });
    });
  }
  const first = await context.newPage();
  await first.goto(url);
  await first.waitForFunction(() => Boolean(window.pkmSpike?.store));

  // Realistic synthetic vault: nested folders, a few 1 MB notes, attachments.
  const seed = async () => first.evaluate(async (count) => {
    const store = window.pkmSpike.store;
    const put = (path, bytes) => store.put(path, bytes);
    const folders = ["Projects/Alpha", "Projects/Beta/Deep", "Journal/2026", "Archive/Old/Notes", "Templates"];
    const batch = [];
    for (let index = 0; index < count; index += 1) {
      const folder = folders[index % folders.length];
      const body = `# Synthetic ${index}\n\nSequence ${index}. `.repeat(3);
      batch.push(put(`${folder}/note-${String(index).padStart(5, "0")}.md`, new TextEncoder().encode(body)));
      if (batch.length >= 100) { await Promise.all(batch); batch.length = 0; }
    }
    if (batch.length) await Promise.all(batch);
    const big = new Uint8Array(1024 * 1024).fill(65);
    await Promise.all([
      put("Projects/Alpha/large-1.md", big), put("Projects/Alpha/large-2.md", big),
      put("Projects/Alpha/large-3.md", big), put("Projects/Alpha/large-4.md", big),
      put("Attachments/picture.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])),
      put("Attachments/data.csv", new TextEncoder().encode("a,b\n1,2\n")),
    ]);
    return (await store.list()).length;
  }, notes);
  const seeded = await seed();
  assert.ok(seeded >= notes, `seeding produced ${seeded} paths, expected >= ${notes}`);

  const second = await context.newPage();
  await second.goto(url);
  await second.waitForFunction(() => Boolean(window.pkmSpike?.store));

  if (options.throttle) {
    for (const page of [first, second]) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
  }

  const mode = first.getByRole("group", { name: "Explorer mode" });
  const switchTo = async (name) => {
    // Under 4x CPU throttling the Explorer re-renders while Playwright waits
    // for a stable box, so a real click can time out on a detached node. A
    // dispatched click reaches React's handler without the stability gate.
    const button = mode.getByRole("button", { name, exact: true });
    const target = await button.count() ? button : mode.getByRole("button", { name: "Tags", exact: true });
    await target.dispatchEvent("click");
  };
  const collect = async () => {
    for (const page of [first, second]) {
      const seen = await page.evaluate(() => ({ failures: window.__ffFailures ?? [], slow: window.__ffSlow ?? 0 }));
      for (const item of seen.failures) summary.failures.push(item);
      summary.slowMs = Math.max(summary.slowMs, seen.slow);
      await page.evaluate(() => { window.__ffFailures = []; window.__ffSlow = 0; });
    }
  };

  for (let run = 0; run < runs; run += 1) {
    // Concurrent sync-like writes and reads from both tabs.
    const churn = (async () => {
      for (let index = 0; index < 12; index += 1) {
        const path = `Projects/Beta/Deep/note-${String((run * 12 + index) % notes).padStart(5, "0")}.md`;
        const page = index % 2 ? first : second;
        try {
          await page.evaluate(async (target) => {
            const original = await window.pkmSpike.store.readBytes(target);
            if (original) await window.pkmSpike.store.put(target, original);
            await window.pkmSpike.store.list();
            await window.pkmSpike.host.listPaths();
          }, path);
        } catch { /* recorded by the instrumented wrapper */ }
      }
    })();
    await switchTo("Databases");
    await switchTo("Files");
    const rows = first.locator('nav[aria-label="Files"] button[title]');
    await rows.first().waitFor({ timeout: 20_000 }).catch(() => {});
    const count = await rows.count();
    const alert = await first.locator('nav[aria-label="Files"] [role="alert"]').allTextContents();
    const status = await first.locator("body").innerText();
    if (count === 0) summary.emptyTrees += 1;
    if (/A browser file is temporarily unavailable/.test(status)) summary.unavailable += 1;
    if (count === 0 || alert.some((text) => /Could not refresh|Try again/.test(text))) {
      console.log(`run ${run}: rows=${count} alert=${JSON.stringify(alert)}`);
    }
    await churn;
    await collect();

    // A reload mid-operation: start work, navigate before it settles.
    if (run % 2 === 1) {
      const inFlight = first.evaluate(async () => {
        await window.pkmSpike.store.list();
        await window.pkmSpike.host.listPaths();
      }).catch(() => {});
      await first.reload();
      await first.waitForFunction(() => Boolean(window.pkmSpike?.store));
      await inFlight;
    }
    summary.runs += 1;
    summary.sweeps += 1;
  }

  // A last good tree must exist before the fault: the final reload creates a
  // new host, and only a successful listing can populate the keep-last-good
  // cache. Without this precondition an empty tree is expected behaviour.
  const beforeFault = first.locator('nav[aria-label="Files"] button[title]');
  await beforeFault.first().waitFor({ timeout: 45_000 }).catch(() => {});
  assert.ok(await beforeFault.count() > 0, "no good tree before the injected fault");

  // Deterministic fault: the next listFolder call throws a transient OPFS
  // DOMException. After a files -> objects -> files remount the Explorer must
  // keep the last good tree and offer a retry.
  await first.evaluate(() => {
    const store = window.pkmSpike.store;
    const original = store.list;
    window.__ffRestoreList = () => { store.list = original; };
    let left = 8;
    store.list = async (...args) => {
      if (left-- > 0) throw new DOMException("stage file is locked", "NotReadableError");
      return original.apply(store, args);
    };
  });
  await switchTo("Databases");
  await switchTo("Files");
  const faultText = await first.locator('nav[aria-label="Files"]').innerText();
  // A 3,000-note listing under 4x CPU throttling takes seconds; wait for the
  // durable settled state instead of sampling a transient empty tree.
  const faultRowsLocator = first.locator('nav[aria-label="Files"] button[title]');
  await faultRowsLocator.first().waitFor({ timeout: 45_000 }).catch(() => {});
  const faultRows = await faultRowsLocator.count();
  console.log(`FAULT injected: rows=${faultRows} retryable=${/Try again/.test(faultText)} empty=${faultRows === 0}`);

  // A raw OPFS writable held open while the store lists and reads the same
  // file: this is the real browser conflict behind the reported message.
  const handleConflict = await first.evaluate(async () => {
    // Drop the injected fault first: unused injected failures would otherwise
    // be reported here as if the browser had refused the listing.
    window.__ffRestoreList?.();
    const store = window.pkmSpike.store;
    if (store.kind !== "opfs") return "skipped: indexeddb";
    const origin = await navigator.storage.getDirectory();
    const root = await origin.getDirectoryHandle(store.name);
    let folder = root;
    for (const part of ["Projects", "Alpha"]) folder = await folder.getDirectoryHandle(part);
    const handle = await folder.getFileHandle("large-1.md");
    const writable = await handle.createWritable({ keepExistingData: true });
    await writable.write(new TextEncoder().encode("x"));
    const out = {};
    for (const [label, call] of [
      ["handle.getFile", () => handle.getFile()],
      ["store.list", () => store.list()],
      ["host.listFolder", () => window.pkmSpike.host.listFolder("")],
      ["store.read", () => store.read("Projects/Alpha/large-1.md")],
    ]) {
      try {
        const value = await call();
        out[label] = Array.isArray(value) && value.some((path) => String(path).endsWith(".crswap")) ? "swap-listed" : "ok";
      } catch (error) { out[label] = error?.name ?? "Error"; }
    }
    await writable.abort();
    return out;
  });
  console.log(`FAULT held-writable: ${JSON.stringify(handleConflict)}`);
  if (typeof handleConflict === "object") {
    // A note being written must never fail or pollute the listing (user report, December 19).
    assert.equal(handleConflict["store.list"], "ok", "listing failed while one note was being written");
    assert.equal(handleConflict["host.listFolder"], "ok", "Explorer listing failed while one note was being written");
  }

  const names = [...new Set(summary.failures.map((item) => `${item.name}@${item.site}`))];
  console.log(`RESULT store=${options.store} runs=${summary.runs} notes=${seeded}`);
  console.log(`emptyTrees=${summary.emptyTrees} unavailableMessages=${summary.unavailable} slowestMs=${Math.round(summary.slowMs)}`);
  console.log(`real browser failures (name@site, paths redacted): ${JSON.stringify(names)}`);
  if (summary.failures.length) {
    console.log(`sample messages: ${JSON.stringify([...new Set(summary.failures.map((item) => item.message))].slice(0, 6))}`);
  }
  assert.equal(summary.emptyTrees, 0, "Explorer file tree went empty after files -> objects -> files");
  assert.equal(summary.unavailable, 0, "the browser-file-unavailable message was shown");
  assert.ok(faultRows > 0, "a transient NotReadableError blanked the Explorer tree");
  if (/Could not refresh/.test(faultText)) {
    assert.match(faultText, /Try again/, "a failed refresh did not show a retryable state");
  }
} finally {
  await context?.close();
  await browser.close();
  server.close();
}
