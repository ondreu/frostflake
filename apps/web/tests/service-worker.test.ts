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
