import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { excalidrawFonts } from "../../packages/ui/build/excalidraw-fonts";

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
  "font-src 'self'",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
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

export default defineConfig({
  build: { target: "es2022", assetsInlineLimit: 0 },
  plugins: [contentSecurityPolicy(), excalidrawFonts(fileURLToPath(new URL(".", import.meta.url)))],
  // The shared UI lives in packages/ui; resolve React and Pele from this app only.
  resolve: { dedupe: ["react", "react-dom", "pele", "@tiptap/core", "@tiptap/pm", "@tiptap/react", "@excalidraw/excalidraw", "katex", "lowlight"] },
  server: {
    headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
    fs: { allow: ["../.."] },
  },
  preview: { headers: { "Content-Security-Policy": "frame-ancestors 'none'" } },
});
