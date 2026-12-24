import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

// What an app shows before its JavaScript has loaded: the canvas in the colours
// of the chosen theme, and Frostflake's mark putting itself together. It is
// painted with the HTML, so no white page is ever seen. `/paint.js` is a file of
// its own because the page's policy runs no inline script. The app side is
// boot-ui.ts (hides it) and first-paint.ts (remembers the colours).

const mark = readFileSync(new URL("../../../assets/brand/frostflake.svg", import.meta.url), "utf8");
const petals = [...mark.matchAll(/<g(?: transform="([^"]*)")?>([\s\S]*?)<\/g>/g)]
  .map(([, turn, paths], index) => `<g${turn ? ` transform="${turn}"` : ""}><g class="ff-petal" style="--i:${index}">${paths.trim()}</g></g>`).join("");

const STYLE = `
:root { --ff-canvas: #E3EDF2; --ff-text: #101820; --ff-muted: #496071; --ff-line: #CCDDE6; --ff-accent: #326E83; --ff-progress: 12%; color-scheme: light; }
@media (prefers-color-scheme: dark) { :root { --ff-canvas: #13181C; --ff-text: #E5ECF3; --ff-muted: #B4BBC1; --ff-line: #43494E; --ff-accent: #6BC4D6; color-scheme: dark; } }
html, body { margin: 0; min-height: 100%; background: var(--ff-canvas); color: var(--ff-text); font-family: Inter, system-ui, sans-serif; }
#boot-shell { --wait: .15s; position: fixed; inset: 0; z-index: 1000; background: var(--ff-canvas); color: var(--ff-text); display: grid; place-items: center; padding: 24px; box-sizing: border-box; transition: opacity 220ms ease; }
#boot-shell[hidden] { display: none; }
#boot-shell[inert], #boot-shell[data-stage="done"] { pointer-events: none; }
#boot-shell[data-stage="done"] { opacity: 0; }
/* Another vault or the welcome screen: only a slow one needs the mark. */
:root[data-ff-again] #boot-shell { --wait: .7s; }
.ff-boot-card { display: grid; gap: 16px; justify-items: center; text-align: center; max-width: 320px; }
.ff-boot-mark { width: 112px; height: 112px; }
.ff-petal { transform-origin: 64px 64px; opacity: 0; animation: ff-petal 620ms cubic-bezier(.2, .8, .25, 1) forwards; animation-delay: calc(var(--wait) + var(--i) * 75ms); }
@keyframes ff-petal { from { opacity: 0; transform: rotate(-40deg) scale(.35); } to { opacity: 1; transform: none; } }
.ff-boot-name, .ff-boot-card p, .ff-boot-line { opacity: 0; animation: ff-rise 420ms ease-out forwards; animation-delay: calc(var(--wait) + 480ms); }
.ff-boot-card p[data-boot-label], .ff-boot-line { animation-delay: calc(var(--wait) + 1s); }
@keyframes ff-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.ff-boot-name { margin: 0; font-size: 1.75rem; font-weight: 600; letter-spacing: .01em; }
.ff-boot-card p[data-boot-label] { margin: 0; color: var(--ff-muted); font-size: .875rem; line-height: 1.45; }
.ff-boot-line { width: min(240px, 60vw); height: 3px; border-radius: 999px; background: var(--ff-line); overflow: hidden; }
.ff-boot-line span { display: block; height: 100%; width: var(--ff-progress); background: var(--ff-accent); transition: width 180ms ease; animation: ff-boot-pulse 1.4s ease-in-out infinite; }
@keyframes ff-boot-pulse { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
#boot-shell[data-stage="error"] :is(.ff-petal, .ff-boot-name, .ff-boot-card p, .ff-boot-line, .ff-boot-line span) { animation: none; opacity: 1; }
@media (prefers-reduced-motion: reduce) { #boot-shell { transition: none; } #boot-shell :is(.ff-petal, .ff-boot-name, .ff-boot-card p, .ff-boot-line, .ff-boot-line span) { animation: none; opacity: 1; } }
.ff-boot-retry { font: inherit; font-size: .875rem; padding: 8px 16px; border-radius: 8px; border: 1px solid var(--ff-line); background: transparent; color: var(--ff-text); cursor: pointer; }
.ff-boot-retry:focus-visible { outline: 2px solid var(--ff-accent); outline-offset: 2px; }
`;

const SHELL = `<div id="boot-shell" data-boot-shell data-stage="loading" data-create-stage="loading" role="status" aria-live="polite">
      <div class="ff-boot-card">
        <svg class="ff-boot-mark" viewBox="0 0 128 128" aria-hidden="true">${petals}</svg>
        <p class="ff-boot-name">Frostflake</p>
        <p data-boot-label data-i18n-key="app.boot.loading">Loading Frostflake…</p>
        <div class="ff-boot-line" aria-hidden="true"><span></span></div>
      </div>
    </div>`;

/** Reads what first-paint.ts kept. Web server mode may touch no storage, so it keeps the usual colours. */
export const PAINT = `(function () {
  var root = document.documentElement;
  if (/[?&]mode=server(&|$)/.test(location.search)) return;
  try {
    var kept = JSON.parse(localStorage.getItem("pkm-paint") || "null");
    if (sessionStorage.getItem("pkm-started")) root.dataset.ffAgain = "";
    else sessionStorage.setItem("pkm-started", "1");
    if (!kept) { root.dataset.ffFirst = ""; return; }
    var dark = kept.mode === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : kept.mode === "dark";
    var colors = kept[dark ? "dark" : "light"];
    root.style.colorScheme = dark ? "dark" : "light";
    for (var name in colors) if (/^#[0-9a-f]{6}$/i.test(colors[name])) root.style.setProperty("--ff-" + name, colors[name]);
  } catch (e) { /* no storage: the usual colours */ }
})();
`;

/** Puts the start screen into index.html, at `<!-- start-screen -->`. */
export function startScreen(): Plugin[] {
  return [{
    name: "start-screen",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => html.replace("</head>", `<style>${STYLE}</style>\n  </head>`).replace("<!-- start-screen -->", () => SHELL),
    },
    configureServer(server) {
      server.middlewares.use("/paint.js", (_request, response) => { response.setHeader("content-type", "text/javascript"); response.end(PAINT); });
    },
    generateBundle() { this.emitFile({ type: "asset", fileName: "paint.js", source: PAINT }); },
  }, {
    name: "start-screen-paint",
    // Added last: Vite would try to bundle a plain script it finds in the page.
    transformIndexHtml: { order: "post", handler: () => [{ tag: "script", attrs: { src: "/paint.js" }, injectTo: "head" }] },
  }];
}
