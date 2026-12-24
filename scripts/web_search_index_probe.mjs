#!/usr/bin/env node
// Settings → Search with the index the desktop and Android apps keep: its
// size, "Rebuild", how far reading is, and a rebuild that fails. The card is
// drawn with a made-up host, as the browser itself keeps no index.
//   node scripts/web_search_index_probe.mjs [--browser chromium|firefox|webkit] [--shots DIR]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = join(root, "apps/web");
const require = createRequire(join(webRoot, "package.json"));
const playwright = require("playwright");
const { createServer } = require("vite");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const shots = option("--shots");
if (shots) mkdirSync(shots, { recursive: true });

const ui = join(root, "packages/ui/src");
const entry = `
import { createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import "${ui}/tokens.css"; import "${ui}/ui.css"; import "${ui}/workspace.css";
import { SettingsProvider, SettingsWorkspace, useSettings } from "${ui}/settings.tsx";
import { SearchModelSettings } from "${ui}/search-model-card.tsx";
import { SearchIndexSettings } from "${ui}/search-index-card.tsx";
const query = new URLSearchParams(location.search);
let done = null;
window.asked = 0;
const host = {
  searchModel: { status: async () => ({ state: "missing", bytes: 135000000, done: 0, from: "huggingface.co", error: null, read: null }), download: async () => {}, cancel: async () => {}, remove: async () => {} },
  searchIndex: {
    status: async () => query.has("memory") ? null : { bytes: done === null ? 9300000 : 900000 + done * 840, reading: done === null ? null : { done, total: 10000 } },
    rebuild: async () => { window.asked += 1; if (query.has("full")) throw new Error("no space"); done = 0; },
  },
};
window.read = (count) => { done = count; };
const sections = [{ id: "search", name: "Search", icon: "search", render: () => h(Fragment, null, h(SearchModelSettings, { host }), h(SearchIndexSettings, { host })) }];
const phone = query.has("phone");
function Open() { const { open } = useSettings(); return h("button", { onClick: () => open("search") }, "open"); }
document.documentElement.dataset.theme = query.get("theme");
localStorage.setItem("pkm-settings", JSON.stringify({ mode: query.get("theme") }));
createRoot(document.getElementById("root")).render(h(SettingsProvider, { sections, workspace: !phone },
  phone ? h(Open) : h("div", { style: { height: "100vh", display: "flex" } }, h(SettingsWorkspace, { initial: "search", extra: sections }))));
`;
const page = { name: "search-index-probe", resolveId: (id) => id === "/search-index-probe.tsx" ? join(webRoot, "search-index-probe.tsx") : null,
  load: (id) => id === join(webRoot, "search-index-probe.tsx") ? entry : null,
  configureServer(server) { server.middlewares.use("/search-index-probe.html", async (request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(await server.transformIndexHtml("/search-index-probe.html", '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/search-index-probe.tsx"></script>'));
  }); } };
const server = await createServer({ root: webRoot, configFile: join(webRoot, "vite.config.ts"), plugins: [page],
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await playwright[option("--browser") ?? "chromium"].launch();
let checked = 0;
try {
  for (const phone of [false, true]) for (const theme of ["light", "dark"]) {
    const shell = `${phone ? "phone" : "desktop"}-${theme}`;
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1160, height: 900 }, deviceScaleFactor: 2 });
    const visit = async (more = "") => {
      const tab = await context.newPage();
      tab.errors = [];
      tab.on("pageerror", (error) => tab.errors.push(error.message));
      await tab.goto(`${origin}/search-index-probe.html?theme=${theme}${phone ? "&phone" : ""}${more}`);
      if (phone) await tab.getByRole("button", { name: "open" }).click();
      await tab.locator('[data-setting="Search model"]').waitFor();
      return tab;
    };
    const look = async (tab, name) => {
      await tab.waitForTimeout(150);
      const body = await tab.locator(".set-scroll").evaluate((body) => body.scrollWidth - body.clientWidth);
      assert.ok(body <= 0, `${shell} ${name}: scrolls sideways by ${body}px`);
      if (phone) assert.ok((await tab.getByRole("button", { name: "Rebuild" }).boundingBox()).height >= 43.5, `${name}: too small to tap`);
      assert.deepEqual(tab.errors, [], `${shell} ${name}: page errors`);
      if (shots) await tab.screenshot({ path: join(shots, `${shell}-${name}.png`) });
      checked += 1;
    };

    let tab = await visit();
    const row = tab.locator('[data-setting="Index on this device"]');
    await row.getByText("9 MB for this vault.").waitFor();
    const rebuild = tab.getByRole("button", { name: "Rebuild" });
    await look(tab, "kept");
    await rebuild.click();
    await tab.getByText("Reading your notes: 0 of 10,000.").waitFor();
    assert.equal(await tab.evaluate(() => window.asked), 1);
    assert.equal(await rebuild.isDisabled(), true, "not twice at once");
    await tab.evaluate(() => window.read(4200));
    await tab.getByText("Reading your notes: 4,200 of 10,000.").waitFor();
    await look(tab, "reading");
    await tab.evaluate(() => window.read(null));
    await tab.getByText("Reading your notes").waitFor({ state: "detached" });
    assert.equal(await rebuild.isDisabled(), false);
    await tab.close();

    tab = await visit("&full");
    await tab.getByRole("button", { name: "Rebuild" }).click();
    await tab.getByRole("alert").filter({ hasText: "could not be built again" }).waitFor();
    await look(tab, "failed");
    await tab.close();

    tab = await visit("&memory");
    await tab.waitForTimeout(150);
    assert.equal(await tab.getByRole("button", { name: "Rebuild" }).count(), 0, "nothing kept, nothing to rebuild");
    await tab.close();
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`Search index in Settings: ${checked} views as expected`);
