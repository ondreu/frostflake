import { defineConfig, type Plugin } from "vite";

/**
 * The Content Security Policy of the built app. The page holds the vault,
 * a device token, and the vault key, so it runs only its own scripts and
 * WebAssembly, and talks only to its origin and HTTPS servers (plain HTTP
 * to loopback, for local tests). The dev server, which injects inline
 * scripts, runs without it. Hosts should also send `frame-ancestors 'none'`
 * as a header, which a meta tag cannot set.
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
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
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
  build: { target: "es2022" },
  plugins: [contentSecurityPolicy()],
  // The shared UI lives in packages/ui; resolve React and Pele from this app only.
  resolve: { dedupe: ["react", "react-dom", "pele"] },
  server: {
    headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
    fs: { allow: ["../.."] },
  },
  preview: { headers: { "Content-Security-Policy": "frame-ancestors 'none'" } },
});
