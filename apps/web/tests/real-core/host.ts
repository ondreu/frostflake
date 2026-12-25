// The web app's own host over an in-memory vault, with the built wasm core:
// what the browser runs, under `node --test`. The app's sources are written for
// its bundler, so imports without an extension are resolved here.
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

const HOOKS = `
import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); } catch (error) {
    // Packages of the web app, which its bundler finds for the shared sources too.
    if (["pele/lazy", "exceljs", "marked"].includes(specifier)) return next(specifier, { ...context, parentURL: ${JSON.stringify(new URL("../../package.json", import.meta.url).href)} });
    if (!specifier.startsWith(".")) throw error;
    for (const end of [".ts", ".tsx", "/index.ts"]) {
      const url = new URL(specifier + end, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    throw error;
  }
}
export async function load(url, context, next) {
  if (!url.endsWith(".ts") || url.includes("/node_modules/")) return next(url, context);
  // import.meta.env is the bundler's own.
  const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"), { mode: "transform", sourceUrl: url }).replaceAll("import.meta.env", "({ BASE_URL: '/' })");
  return { format: "module", source, shortCircuit: true };
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOKS)}`);

const wasm = new URL("../../public/", import.meta.url);
const stored = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
} });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const name = /(pkm_[a-z_]+\.wasm)/.exec(url)?.[1];
  if (!name) return realFetch(input, init);
  return new Response(readFileSync(fileURLToPath(new URL(name, wasm))), { headers: { "content-type": "application/wasm" } });
}) as typeof fetch;

export async function realVault(files: Record<string, string | Uint8Array>) {
  const { loadCore } = await import("../../src/core.ts");
  const { MemoryStore } = await import("../../src/memory-store.ts");
  const { browserHost } = await import("../../src/browser-host.ts");
  const core = await loadCore("pkm_web.wasm");
  const store = new MemoryStore("test", core);
  const encoder = new TextEncoder();
  for (const [path, content] of Object.entries(files)) await store.writeIf(path, typeof content === "string" ? encoder.encode(content) : content, null);
  const { MemoryBackend, WebSnapshotStore } = await import("../../src/snapshots.ts");
  const snapshots = new WebSnapshotStore(new MemoryBackend());
  const host = browserHost(core, store, () => {}, {}, undefined, null, false, snapshots);
  const text = async (path: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode((await store.read(path)).bytes);
  return { host, store, snapshots, text, paths: () => store.list() };
}
