// Frostflake's offline shell. It caches only files named by the build's
// sw-manifest.json: app HTML, JS, CSS, fonts, wasm and icons. Vault data, the
// sync API, OPFS/IndexedDB contents and cross-origin requests are never
// touched by this worker.
const PREFIX = "frostflake-app-";
const ACTIVE = `${PREFIX}active`;
const MANIFEST = new URL("sw-manifest.json", self.registration.scope).href;
// Never fetched, even when a manifest lists it: web server mode's signed-out
// page is served with `Clear-Site-Data: "storage"` on the session origin, and
// a host that sends that header here too would have this worker's background
// precache wipe every notebook in the browser (src/offline-shell.ts).
const NEVER_PRECACHE = /(^|\/)signed-out\.html$/;
// Checks are queued, never dropped. The app posts one on load and another on
// `online`, so a build deployed between those posts must still be announced.
let checks = Promise.resolve();

async function activeVersion() {
  const marker = await caches.open(ACTIVE);
  const response = await marker.match("version");
  return response ? await response.text() : null;
}

async function activeName() {
  const version = await activeVersion();
  if (!version) return null;
  const name = PREFIX + version;
  return (await caches.has(name)) ? name : null;
}

async function readManifest() {
  try {
    const response = await fetch(MANIFEST, { cache: "no-store" });
    if (!response.ok) return null;
    const data = await response.json();
    return data && typeof data.version === "string" && Array.isArray(data.urls) ? data : null;
  } catch {
    return null; // offline: keep serving the committed cache
  }
}

async function commit(data) {
  const name = PREFIX + data.version;
  if (await caches.has(name)) return;
  const cache = await caches.open(name);
  const urls = data.urls.filter((path) => typeof path === "string" && !NEVER_PRECACHE.test(new URL(path, self.registration.scope).pathname));
  await cache.addAll(urls.map((path) => new URL(path, self.registration.scope).href));
  const onDemand = Array.isArray(data.onDemand) ? data.onDemand
    .filter((path) => typeof path === "string" && /^assets\/[\w.-]+\.(js|wasm)$/.test(path))
    .map((path) => new URL(path, self.registration.scope).href) : [];
  await cache.put(MANIFEST, new Response(JSON.stringify(onDemand)));
  // The new cache is complete before the marker moves; old caches are deleted
  // only after that, so a failed fetch never leaves the app without a shell.
  const marker = await caches.open(ACTIVE);
  await marker.put("version", new Response(data.version));
  for (const key of await caches.keys()) {
    if (key.startsWith(PREFIX) && key !== name && key !== ACTIVE) await caches.delete(key);
  }
}

/** What it found: "current", "new", or "failed" when the server could not be asked. */
async function runCheck() {
  try {
    const data = await readManifest();
    if (!data) return "failed";
    if ((await activeVersion()) === data.version) return "current";
    await commit(data);
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) client.postMessage({ type: "FF_UPDATE_AVAILABLE", version: data.version });
    return "new";
  } catch {
    // A background failure must never disturb the page that is already open.
    return "failed";
  }
}

function checkUpdate() {
  // Serialize instead of returning early: an early return would discard a
  // check whose manifest became current only after the in-flight read began.
  checks = checks.then(runCheck, runCheck);
  return checks;
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const data = await readManifest();
    if (data) await commit(data);
  })());
});

self.addEventListener("message", (event) => {
  // A page that asked on a person's word sends a port for the answer.
  if (event.data?.type === "FF_CHECK_UPDATE") event.waitUntil(checkUpdate().then((found) => event.ports?.[0]?.postMessage(found)));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const target = new URL(request.url);
  if (target.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const root = scope.pathname.replace(/\/$/, "");
  if (target.pathname !== root && !target.pathname.startsWith(`${root}/`)) return;
  if (target.href === MANIFEST || target.pathname.endsWith("/sw.js")) return;

  event.respondWith((async () => {
    const name = await activeName();
    const cache = name ? await caches.open(name) : null;
    if (request.mode === "navigate") {
      const shell = cache && (await cache.match(new URL("index.html", scope).href)
        ?? await cache.match(new URL("./", scope).href));
      return shell ?? fetch(request);
    }
    // Only exact build-manifest paths are eligible for caching, including
    // optional files that are fetched on demand.
    // WASM URLs carry their content hash as ?v= (core.ts wasmUrl); the cache
    // holds one build, so the path alone names the right bytes.
    const hit = cache ? await cache.match(request, { ignoreSearch: target.pathname.endsWith(".wasm") }) : null;
    if (hit) return hit;
    const response = await fetch(request);
    // What a private session fetches is not kept: afterwards nobody can tell that there was one.
    const page = cache && event.clientId ? await self.clients.get(event.clientId) : null;
    if (page && new URL(page.url).searchParams.get("mode") === "private") return response;
    if (cache && response.ok && /\/assets\/[\w.-]+\.(js|wasm)$/.test(target.pathname)) {
      try {
        const optional = await cache.match(MANIFEST);
        if (optional && (await optional.json()).includes(target.href)) await cache.put(request, response.clone());
      } catch {
        // The file still loads when a cache write is unavailable.
      }
    }
    return response;
  })());
});
