import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";

const swPath = join(import.meta.dirname, "..", "public", "sw.js");

/** Loads the real worker with just enough of the SW scope to drive a message. */
async function worker({ manifestVersions, activeVersion = "v1" }) {
  const source = await readFile(swPath, "utf8");
  const handlers = {};
  const messages = [];
  const fakeCache = {
    async addAll() {},
    async match(request) { return request === "version" ? new Response(activeVersion) : undefined; },
    async put(request, response) { if (request === "version") activeVersion = await response.text(); },
  };
  const caches = {
    async keys() { return ["frostflake-app-v1", "frostflake-app-active"]; },
    async open(name) { return name === "frostflake-app-active" ? fakeCache : fakeCache; },
    async has() { return true; },
    async delete() { return true; },
  };
  let fetchCount = 0;
  const fetches = [];
  const fetch = () => new Promise((resolve) => {
    const index = fetchCount++;
    fetches.push(() => resolve({
      ok: true,
      async json() { return { version: manifestVersions[index] ?? "v1", urls: ["index.html"] }; },
    }));
  });
  const client = { async postMessage(data) { messages.push(data); } };
  const self = {
    registration: { scope: "http://localhost/" },
    location: { origin: "http://localhost" },
    clients: { async matchAll() { return [client]; } },
    addEventListener(type, handler) { handlers[type] = handler; },
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response, console });
  return {
    messages, fetches,
    async check() {
      let done;
      const waited = new Promise((resolve) => { done = resolve; });
      handlers.message({ data: { type: "FF_CHECK_UPDATE" }, waitUntil: (promise) => Promise.resolve(promise).then(done, done) });
      await waited;
    },
  };
}

test("a check arriving during another check is not dropped", async () => {
  // The app posts on the `online` event (first check, old manifest still on
  // disk); the harness/deployment posts again just after the manifest changes.
  // The second check must still run after the first finishes, or the user
  // never learns about the new build.
  const sw = await worker({ manifestVersions: ["v1", "v2"] });
  const first = sw.check();
  // The second message lands while the first check is still reading the old
  // manifest. A boolean "already checking" guard drops it here.
  const second = sw.check();
  for (let attempt = 0; attempt < 20 && sw.fetches.length < 1; attempt += 1) {
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(sw.fetches.length, 1, "the first check started");
  sw.fetches[0]();
  await first;
  for (let attempt = 0; attempt < 20 && sw.fetches.length < 2; attempt += 1) {
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(sw.fetches.length, 2, "the second FF_CHECK_UPDATE must re-read the manifest");
  sw.fetches[1]();
  await second;
  assert.ok(sw.messages.some((message) => message.type === "FF_UPDATE_AVAILABLE"),
    "the worker must announce the new version to the open page");
});

/**
 * Drives the worker's install with a manifest that lists `urls`; returns
 * every URL the worker fetched or handed to `cache.addAll`.
 */
async function install(urls) {
  const source = await readFile(swPath, "utf8");
  const handlers = {};
  const requested = [];
  const cache = {
    async addAll(list) { requested.push(...list.map(String)); },
    async add(request) { requested.push(String(request)); },
    async put() {},
    async match() { return undefined; },
  };
  const caches = {
    async keys() { return []; },
    async open() { return cache; },
    async has() { return false; },
    async delete() { return true; },
  };
  const fetch = async (request) => {
    const url = String(request?.url ?? request);
    requested.push(url);
    return { ok: true, async json() { return { version: "v2", urls }; } };
  };
  const self = {
    registration: { scope: "https://app.example/" },
    location: { origin: "https://app.example" },
    clients: { async matchAll() { return []; } },
    addEventListener(type, handler) { handlers[type] = handler; },
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response, console });
  let waited;
  handlers.install({ waitUntil: (promise) => { waited = promise; } });
  await waited;
  return requested;
}

test("the worker never fetches the signed-out page, even when a manifest lists it", async () => {
  // December 20: app.frostflake.dev served /signed-out.html with
  // Clear-Site-Data: "storage" and the manifest listed it, so the background
  // precache wiped the vault list and every notebook ~20 s after page load.
  const requested = await install(["index.html", "assets/app.js", "signed-out.html", "sub/signed-out.html"]);
  assert.ok(requested.includes("https://app.example/index.html"), "the shell is still cached");
  assert.ok(requested.includes("https://app.example/assets/app.js"));
  assert.deepEqual(requested.filter((url) => url.includes("signed-out")), [],
    "a page that may clear the origin's storage must never be fetched by the worker");
});
