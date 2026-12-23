#!/usr/bin/env node
// RUN9-EMPTY stress probe: two tabs on one synthetic web origin, randomized
// interleavings of first-tab edits/theme reloads with second-tab vault
// create, open, import, undo-import (Welcome delete) and theme reloads.
// After every interleaving the first notebook's store name, file tree and
// exact bytes must be unchanged (apart from this probe's own recorded edits).
//
//   node scripts/web_run9_empty_probe.mjs [--runs 60] [--seed 20261218]
//                                        [--store opfs|indexeddb] [--browser chromium]
// Needs `npm --prefix apps/web run build` first.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "60" },
    seed: { type: "string", default: "20261218" },
    store: { type: "string", default: "opfs" },
    browser: { type: "string", default: "chromium" },
  },
});
const runs = Number(options.runs);
const seed = Number(options.seed);
assert.ok(Number.isInteger(runs) && runs >= 1, "--runs must be a positive integer");
assert.ok(Number.isInteger(seed), "--seed must be an integer");
assert.ok(["opfs", "indexeddb"].includes(options.store), "--store is opfs or indexeddb");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;
const scratch = await mkdtemp(join(tmpdir(), "ff-run9-empty-"));

// Deterministic PRNG: the same seed always produces the same interleaving.
function generator(initial) {
  let state = initial >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
const random = generator(seed);
const pick = (list) => list[Math.floor(random() * list.length)];

const encoder = new TextEncoder();
function fingerprint(entries) {
  const hash = createHash("sha256");
  for (const [path, base64] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(`${path}\0${base64}\n`);
  }
  return hash.digest("hex");
}

const browser = await browserType.launch();
let context;
const counts = { edit: 0, reload: 0, create: 0, open: 0, import: 0, undo: 0, check: 0 };
let failed = null;
let steps = 0;
let baseline = "";
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  if (options.store === "indexeddb") {
    // The app's own fallback seam: OPFS absent before any page code runs.
    await context.addInitScript(() => {
      Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined, configurable: true });
      Object.defineProperty(navigator.storage, "getDirectory", { value: undefined, configurable: true });
    });
  }
  const first = await context.newPage();
  const second = await context.newPage();
  const errors = [];
  for (const page of [first, second]) page.on("pageerror", (error) => errors.push(error.message));

  first.goto(url);
  await first.getByRole("button", { name: "New notebook" }).waitFor();
  await first.getByRole("button", { name: "New notebook" }).click();
  await first.getByLabel("Name", { exact: true }).fill("Notes");
  await first.getByRole("checkbox", { name: "Include starter notes for your notebook" }).uncheck();
  await first.getByRole("button", { name: "Create notebook" }).click();
  await first.waitForFunction(() => Boolean(window.pkmSpike?.store));
  const vaultId = new URL(first.url()).searchParams.get("vault");
  assert.match(vaultId ?? "", /^[0-9a-f]{32}$/, "synthetic notebook was not created");
  const location = `notes-${vaultId}`;
  // With starter notes unchecked, only the marker and the ten type
  // templates and views belong to the initial object notebook. Every type
  // keeps `created` and `updated`.
  const seedPlan = await first.evaluate(() => window.pkmSpike.core.seedPlan("2026-12-20", true, false));
  const seeded = seedPlan.map(({ path, source }) => [path, Buffer.from(source).toString("base64")]);
  assert.equal(seeded.length, 22);
  assert.equal(fingerprint(seeded), "dd99765968245875c96ca5a68fba19c53f45452f45c27d8664d1856f2b2e161b",
    "mandatory object notebook seed bytes or paths changed");

  // Synthetic notes and a custom artifact folder. CRLF and non-UTF-8 bytes
  // make any truncation or byte rewrite visible in the fingerprint.
  const original = new Map([
    ["Art projects/Leaf painting.md", encoder.encode("# Leaf painting\r\n\r\nAutumn.\r\n")],
    ["Journal/Term 1 grades.md", encoder.encode("| Student | Score |\r\n| Maya | 92 |\r\n")],
    ["Start here.md", encoder.encode("# Start here\n\nSynthetic baseline.\n")],
    ["art/leaf.bin", new Uint8Array([0, 137, 80, 78, 71, 255, 10, 13])],
  ]);
  await first.evaluate(async (files) => {
    await Promise.all(files.map(([path, bytes]) => window.pkmSpike.store.put(path, new Uint8Array(bytes))));
  }, [...original].map(([path, bytes]) => [path, [...bytes]]));
  const expected = new Map(seeded);
  for (const [path, bytes] of original) expected.set(path, Buffer.from(bytes).toString("base64"));
  baseline = fingerprint(expected);

  const snapshot = () => first.evaluate(async () => {
    const toBase64 = (bytes) => {
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    };
    const paths = await window.pkmSpike.store.list();
    const entries = [];
    for (const path of paths) entries.push([path, toBase64(await window.pkmSpike.store.readBytes(path))]);
    return {
      entries,
      name: window.pkmSpike.store.name,
      title: document.title,
      registry: JSON.parse(localStorage.getItem("rust-pkm.vaults") ?? "[]"),
      roots: await (async () => {
        if (typeof navigator.storage?.getDirectory !== "function") return [];
        const names = [];
        for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
        return names.sort();
      })(),
    };
  });

  async function verify(step) {
    const state = await snapshot();
    const actual = fingerprint(state.entries);
    assert.equal(actual, fingerprint(expected), `step ${step}: first notebook bytes or tree changed`);
    assert.equal(state.name, location, `step ${step}: first notebook store was replaced`);
    assert.equal(state.title, "Notes – Frostflake", `step ${step}: the app switched away from Notes`);
    const registered = state.registry.filter((vault) => vault.name === "Notes");
    assert.equal(registered.length, 1, `step ${step}: a second vault named Notes was registered`);
    assert.equal(registered[0].id, vaultId, `step ${step}: the Notes registry entry was replaced`);
    assert.equal(registered[0].location, location, `step ${step}: the Notes location was replaced`);
    if (options.store === "opfs") {
      assert.ok(state.roots.includes(location), `step ${step}: the OPFS directory was removed`);
    }
    assert.deepEqual(errors, [], `step ${step}: page errors`);
  }

  async function editFirst() {
    const path = pick([...original.keys()]);
    const bytes = encoder.encode(`edit ${steps} ${path}\r\n`);
    await first.evaluate(async ({ path, bytes }) => {
      await window.pkmSpike.store.put(path, new Uint8Array(bytes));
    }, { path, bytes: [...bytes] });
    expected.set(path, Buffer.from(bytes).toString("base64"));
  }

  async function themeReload(page) {
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...settings, mode: settings.mode === "dark" ? "light" : "dark" }));
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(window.pkmSpike?.store) || Boolean(document.querySelector(".welcome-choice")));
  }

  const importDir = join(scratch, "Import source", "Docs");
  await mkdir(importDir, { recursive: true });
  await writeFile(join(importDir, "Imported.md"), "# Imported synthetic note\r\n");
  await writeFile(join(scratch, "Import source", "picture.png"), new Uint8Array([1, 2, 3, 4]));

  async function secondImport() {
    await second.goto(`${url}?welcome=1`);
    await second.getByRole("button", { name: "Import notes…" }).click();
    await second.getByRole("heading", { name: "Import notes" }).waitFor();
    const chooser = second.waitForEvent("filechooser");
    await second.getByRole("button", { name: "Choose folder…" }).click();
    await (await chooser).setFiles(join(scratch, "Import source"));
    // Every fifth import deliberately targets the first notebook's name:
    // the app must refuse instead of writing over an existing vault.
    const destination = counts.import % 5 === 4 ? "Notes" : `Imported ${steps}`;
    await second.getByLabel("Name of the new notebook").fill(destination);
    await second.getByRole("radio", { name: "Keep it as it is" }).check({ force: true });
    await second.getByRole("button", { name: "Continue" }).click();
    await second.waitForFunction(() => document.querySelector("[data-import-summary]") || document.querySelector("[role=alert]"));
    if (await second.getByRole("alert").count()) {
      assert.match(destination, /^Notes$/, `step ${steps}: preview refused ${destination}: ${await second.getByRole("alert").textContent()}`);
      await second.getByRole("button", { name: "Back" }).click();
      return;
    }
    await second.getByRole("button", { name: "Import", exact: true }).click();
    await second.locator("[data-import-run]").waitFor();
    await second.goto(`${url}?welcome=1`);
    await second.getByRole("button", { name: `Delete ${destination}` }).click();
    const confirm = second.getByRole("group", { name: `Delete ${destination}` });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await confirm.waitFor({ state: "detached" });
    counts.undo += 1;
  }

  async function secondCreate() {
    await second.goto(`${url}?welcome=1`);
    await second.getByRole("button", { name: "New notebook" }).click();
    await second.getByLabel("Name", { exact: true }).fill("Notes");
    await second.getByRole("button", { name: "Create notebook" }).click();
    const alert = second.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.textContent(), /already has a vault named Notes/, `step ${steps}: a duplicate Notes was accepted`);
    await second.getByRole("button", { name: "Back" }).click();
  }

  async function secondOpen() {
    await second.goto(`${url}?welcome=1`);
    await second.getByRole("region", { name: "Vaults" }).getByRole("button", { name: "Notes", exact: true }).click();
    await second.waitForFunction(() => Boolean(window.pkmSpike?.store));
    assert.equal(new URL(second.url()).searchParams.get("vault"), vaultId);
  }

  // Warm-up state: the second tab starts on Welcome with the vault listed.
  await second.goto(`${url}?welcome=1`);
  await second.getByRole("region", { name: "Vaults" }).getByRole("button", { name: "Notes", exact: true }).waitFor();
  await verify(0);

  for (let step = 1; step <= runs; step += 1) {
    steps = step;
    const operation = step % 6 === 0 ? "import" : pick(["edit", "reload", "create", "open", "import", "check"]);
    if (operation === "edit") { await editFirst(); counts.edit += 1; }
    else if (operation === "reload") { await themeReload(first); counts.reload += 1; }
    else if (operation === "create") { await secondCreate(); counts.create += 1; }
    else if (operation === "open") { await secondOpen(); counts.open += 1; }
    else if (operation === "import") { await secondImport(); counts.import += 1; }
    else { await first.evaluate(() => window.pkmSpike.store.list()); counts.check += 1; }
    if (step % 3 === 0 && operation !== "reload") { await themeReload(first); counts.reload += 1; }
    await verify(step);
  }
} catch (error) {
  failed = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
} finally {
  await Promise.race([context?.close().catch(() => {}), new Promise((done) => setTimeout(done, 5000))]);
  await browser.close().catch(() => {});
  server.close();
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

const summary = { seed, runs, steps, store: options.store, browser: options.browser, baseline, counts, passed: !failed, failed };
console.log(`RUN9_PROBE ${JSON.stringify(summary)}`);
if (failed) process.exitCode = 1;