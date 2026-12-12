// Run through scripts/run_heavy.sh --exclusive --wait -- node scripts/ui_reference_shots.mjs
// Reference evidence only. Production captures remain in host regression scripts.
import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const html = await readFile(join(root, "docs/design/examples/standalone.html"), "utf8");
const out = join(root, "test-results", "ui-reference");
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const evidence = [];
try {
  for (const [view, width, height] of [["desktop",1440,900],["mobile",412,915],["components",1440,900]]) {
    for (const [theme, density] of [["light","comfortable"],["dark","comfortable"],["dark","compact"],["light","compact"]]) {
      const context = await browser.newContext({ viewport:{width,height}, colorScheme:theme, reducedMotion:"reduce", deviceScaleFactor:1 });
      try {
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        // No real vault data or network requests.
        await page.route("**/*", route => route.abort());
        await page.setContent(html.replace("new URLSearchParams(location.search)", "new URLSearchParams('page="+view+"')"));
        await page.locator("#ref-theme").selectOption(theme);
        await page.locator("#ref-density").selectOption(density);
        await page.locator("#ref-motion").selectOption("reduce");
        await page.evaluate(() => document.fonts.ready);
        const state = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, density: document.documentElement.dataset.density, overflow: document.documentElement.scrollWidth > innerWidth }));
        const name = [view,theme,density].join("-")+".png";
        await page.screenshot({path:join(out,name),fullPage:true,animations:"disabled"});
        evidence.push({name,view,width,height,theme,density,state,errors});
        if(errors.length || state.theme !== theme || state.density !== density || state.overflow) throw new Error(JSON.stringify({name,state,errors}));
      } finally { await context.close(); }
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out,"manifest.json"), JSON.stringify(evidence,null,2)+"\n");
}
