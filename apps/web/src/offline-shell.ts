// Which built files the offline service worker may fetch and cache.
// Self-contained so `node --test` and vite.config.ts both import it.

/**
 * Pages the worker must never fetch. `signed-out.html` belongs to web server
 * mode: its origin serves it with `Clear-Site-Data: "storage"`, and a host
 * that copies that header to the local-first origin turns a background
 * precache of the page into a wipe of every notebook in this browser
 * (localStorage list, OPFS, IndexedDB). It is never part of the offline shell.
 */
export const NEVER_PRECACHE: readonly string[] = ["signed-out.html"];

/** Large optional workbook assets enter the offline cache on first use. */
export function isOnDemandWorkbookAsset(path: string): boolean {
  return /^assets\/(?:exceljs\.min|grid-excel)-[\w-]+\.js$/.test(path);
}

/**
 * Sync with other devices, some 4 MB, is fetched by a browser that joins a
 * device group and kept from then on. Syncing needs the network anyway.
 */
export function isMeshAsset(path: string): boolean {
  return /^assets\/(?:mesh-worker-[\w-]+\.js|pkm_mesh_web_bg-[\w-]+\.wasm)$/.test(path);
}

/** A private session needs the network, and leaves nothing: none of its files is ever kept. */
export function isPrivateAsset(path: string): boolean {
  return /^assets\/guest-[\w-]+\.js$/.test(path);
}

/** What enters the offline cache when it is first used, not with the app. */
export function isOnDemand(path: string): boolean {
  return isOnDemandWorkbookAsset(path) || isMeshAsset(path);
}

/**
 * The search model's runtime is 20 MB that only search by meaning needs. The
 * download of the model fetches it and keeps it with the model
 * (search-model.ts); nobody else pays for it.
 */
export function isModelRuntime(path: string): boolean {
  return path === "pkm_model.wasm";
}

const STATIC_FILE = /(\.html|\.m?js|\.css|\.wasm|\.woff2?|\.ttf|\.svg|\.png|\.webmanifest)$/;

/** Whether the build-relative `path` (forward slashes) belongs in sw-manifest.json. */
export function inOfflineShell(path: string): boolean {
  if (path === "sw.js" || path === "sw-manifest.json" || path.endsWith(".map")) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (NEVER_PRECACHE.includes(name) || isOnDemand(path) || isPrivateAsset(path) || isModelRuntime(path)) return false;
  return STATIC_FILE.test(name);
}

/**
 * The name of a built asset. Many web servers do not know `.mjs` and send it
 * as a plain download, which a browser refuses to run: no PDF opened then.
 */
export function assetFileName(name: string | undefined): string {
  return name?.endsWith(".mjs") ? "assets/[name]-[hash].js" : "assets/[name]-[hash][extname]";
}
