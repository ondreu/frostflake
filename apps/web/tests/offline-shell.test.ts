import assert from "node:assert/strict";
import test from "node:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { assetFileName, inOfflineShell, isOnDemand } from "../src/offline-shell.ts";

test("the offline shell lists the app's files and never the signed-out page", async () => {
  assert.equal(inOfflineShell("index.html"), true);
  assert.equal(inOfflineShell("assets/main-abc.js"), true);
  assert.equal(inOfflineShell("pkm_web.wasm"), true);
  assert.equal(inOfflineShell("manifest.webmanifest"), true);
  assert.equal(inOfflineShell("sw.js"), false);
  assert.equal(inOfflineShell("sw-manifest.json"), false);
  assert.equal(inOfflineShell("assets/main-abc.js.map"), false);
  // Served with Clear-Site-Data on the session origin; fetching it from the
  // worker can wipe every notebook in the browser (December 20).
  assert.equal(inOfflineShell("signed-out.html"), false);
  // The real public folder: the page that exists must stay excluded.
  const files = await readdir(join(import.meta.dirname, "..", "public"));
  assert.ok(files.includes("signed-out.html"));
  for (const name of files) {
    if (/signed-out/.test(name)) assert.equal(inOfflineShell(name), false, name);
  }
});

test("the search model's runtime is fetched with the model, never with the app", () => {
  assert.equal(inOfflineShell("pkm_model.wasm"), false);
});

test("sync between devices is fetched by whoever joins a group", () => {
  assert.equal(inOfflineShell("assets/pkm_mesh_web_bg-BZUlVrR6.wasm"), false);
  assert.equal(inOfflineShell("assets/mesh-worker-CYjRedzv.js"), false);
  assert.equal(inOfflineShell("assets/pkm_sync_web_bg-BZUlVrR6.wasm"), true);
  assert.equal(inOfflineShell("assets/mesh-settings-CagbfG3t.js"), true);
});

test("Excel's codec and bridge are fetched on demand", () => {
  assert.equal(inOfflineShell("assets/exceljs.min-example.js"), false);
  assert.equal(inOfflineShell("assets/grid-excel-example.js"), false);
  assert.equal(inOfflineShell("assets/workbook-view-example.js"), true);
});

test("no built file ends in .mjs, which many web servers send as a plain download", () => {
  assert.equal(assetFileName("pdf.worker.min.mjs"), "assets/[name]-[hash].js");
  assert.equal(assetFileName("pkm_core_bg.wasm"), "assets/[name]-[hash][extname]");
  assert.equal(assetFileName(undefined), "assets/[name]-[hash][extname]");
});

test("the files of a private session are never part of the offline copy", () => {
  for (const file of ["assets/guest-main-abc.js", "assets/guest-worker-a_b-1.js"]) {
    assert.equal(inOfflineShell(file), false, file);
    assert.equal(isOnDemand(file), false, file);
  }
});
