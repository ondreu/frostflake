// The browser secret store: non-extractable wrapping keys, ciphertext only
// in IndexedDB, no plaintext token/key, and a clean clear.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
let transform;
try {
  ({ transform } = webRequire("esbuild"));
} catch {
  ({ transform } = require("esbuild"));
}

const source = await readFile(new URL("../apps/web/src/server-keys.ts", import.meta.url), "utf8");
const code = (await transform(source, { loader: "ts", format: "esm" })).code;
const browser = await playwright.chromium.launch(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {});
const server = http.createServer((_, response) => response.end("<!doctype html><title>keys</title>"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const moduleUrl = await page.evaluate((text) =>
    URL.createObjectURL(new Blob([text], { type: "text/javascript" })), code);
  const result = await page.evaluate(async (url) => {
    const store = await import(url);
    const secret = new TextEncoder().encode("token-0123456789abcdef");
    await store.sealSecret("vault-a", "token", secret);
    const used = await store.useSecret("vault-a", "token", (value) => new TextDecoder().decode(value));
    const present = await store.hasSecret("vault-a", "token");
    const records = await new Promise((resolve, reject) => {
      const request = indexedDB.open("rust-pkm-server-secrets");
      request.onsuccess = () => {
        const all = request.result.transaction("secrets", "readonly").objectStore("secrets").getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => reject(all.error);
      };
      request.onerror = () => reject(request.error);
    });
    const plaintextVisible = records.some((record) => {
      const bytes = record.ciphertext ?? new Uint8Array();
      return new TextDecoder().decode(bytes).includes("token-0123456789abcdef");
    });
    const nonExtractable = records.every((record) => record.key?.extractable === false);
    await store.clearServerSecrets("vault-a");
    const afterClear = await store.useSecret("vault-a", "token", () => "still there");
    return {
      used, present, records: records.length, plaintextVisible, nonExtractable,
      afterClear, localStorageEntries: localStorage.length,
    };
  }, moduleUrl);
  assert.equal(result.used, "token-0123456789abcdef");
  assert.equal(result.present, true);
  assert.equal(result.records, 1);
  assert.equal(result.plaintextVisible, false);
  assert.equal(result.nonExtractable, true);
  assert.equal(result.afterClear, null);
  assert.equal(result.localStorageEntries, 0);
  console.log("Web server-key checks passed: wrapped secret round trip, non-extractable key, no plaintext, clear removes access.");
} finally {
  await context.close();
  server.close();
  await browser.close();
}
