import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { excalidrawFonts } from "../../packages/ui/build/excalidraw-fonts";
import { startScreen } from "../../packages/ui/build/start-screen";
import { appVersion } from "../../packages/ui/build/app-version";
import { assetFileName, inOfflineShell, isOnDemand } from "./src/offline-shell.ts";

/**
 * The Content Security Policy of the built app. The page holds the vault,
 * a device token, and the vault key, so it runs only its own scripts and
 * WebAssembly, and talks only to its origin and HTTPS servers (plain HTTP
 * to loopback, for local tests). The dev server, which injects inline
 * scripts, runs without it. Hosts should also send `frame-ancestors 'none'`
 * as a header, which a meta tag cannot set.
 *
 * Remote images and web embeds (YouTube, X, other pages) are allowed by
 * `img-src` and `frame-src` as `https:` and `http:`. The shared UI decides
 * what loads: web-embed-url.ts refuses the app's own origin, and an embed is
 * an iframe with a sandbox and no-referrer. The `https:` source also matches
 * the app's own origin, so that check, not the CSP, keeps the app out of a
 * frame. Remote content is off by default in the web server mode.
 *
 * `style-src` allows inline styles because an HTML embed (an `artefact` fence)
 * is an `<iframe sandbox="" srcdoc>`, and a srcdoc document inherits this
 * policy: without it, the embed's own `<style>` and `style=""` are blocked.
 * React never renders raw HTML into the app DOM, and scripts stay blocked
 * (`script-src` is unchanged; the embed's sandbox has no scripts).
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "frame-src https: http:",
  "media-src blob:",
  "manifest-src 'self'",
  "font-src 'self'",
  "connect-src 'self' blob: https: wss: http://localhost:* http://127.0.0.1:*",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head" },
    ],
  };
}

/** Lists the built app files the offline worker may cache, with a content version. */
function offlineShell(): Plugin {
  let outDir = "";
  return {
    name: "offline-shell",
    apply: "build",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile()) files.push(full);
        }
      };
      walk(outDir);
      const hash = createHash("sha256");
      const urls: string[] = [];
      const onDemand: string[] = [];
      for (const file of files.sort()) {
        const path = relative(outDir, file).split(sep).join("/");
        const lazy = isOnDemand(path);
        if (!lazy && !inOfflineShell(path)) continue;
        const bytes = readFileSync(file);
        hash.update(lazy ? "on-demand:" : "precache:").update(path).update(bytes);
        (lazy ? onDemand : urls).push(path);
      }
      writeFileSync(join(outDir, "sw-manifest.json"), JSON.stringify({
        version: hash.digest("hex").slice(0, 16),
        urls,
        onDemand,
      }));
    },
  };
}

/** The first 16 hex digits of each `public/*.wasm` file's SHA-256 (see core.ts `wasmUrl`). */
function wasmVersions(): Record<string, string> {
  const dir = fileURLToPath(new URL("./public/", import.meta.url));
  const versions: Record<string, string> = {};
  let names: string[] = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith(".wasm")); } catch { return versions; }
  for (const name of names.sort()) {
    versions[name] = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex").slice(0, 16);
  }
  return versions;
}

/** The size of the search model's runtime, which is said before it is downloaded. */
function modelRuntimeBytes(): number {
  try { return statSync(fileURLToPath(new URL("./public/pkm_model.wasm", import.meta.url))).size; } catch { return 0; }
}

export default defineConfig({
  define: { ...appVersion(), __FF_WASM_VERSIONS__: JSON.stringify(wasmVersions()), __FF_MODEL_RUNTIME_BYTES__: JSON.stringify(modelRuntimeBytes()) },
  build: { target: "es2022", assetsInlineLimit: 0, rollupOptions: { output: { assetFileNames: (asset) => assetFileName(asset.names[0]) } } },
  plugins: [contentSecurityPolicy(), startScreen(), excalidrawFonts(fileURLToPath(new URL(".", import.meta.url))), offlineShell()],
  // The shared UI lives in packages/ui; resolve React and Pele from this app only.
  resolve: { dedupe: ["defuddle", "exceljs", "marked", "pdfjs-dist", "react", "react-dom", "pele", "@tiptap/core", "@tiptap/pm", "@tiptap/react", "@excalidraw/excalidraw", "katex", "lowlight"] },
  server: {
    headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
    fs: { allow: ["../.."] },
  },
  preview: { headers: { "Content-Security-Policy": "frame-ancestors 'none'" } },
});
