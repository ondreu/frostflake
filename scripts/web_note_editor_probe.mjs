// The note editor as a person uses it, on a desktop and on a phone: dragging
// blocks, rows and columns, the title, the slash and @ menus, dates, links and
// embeds, tasks, find, comments, and the writing settings. Synthetic notes in a
// browser's own storage only. Every case also checks the stored bytes.
//   PROBE_DIST      another build to try (a case must fail on one without its fix)
//   PROBE_CASE      only the cases whose name has one of these texts, parted by commas
//   PROBE_THEME, PROBE_DESKTOP, PROBE_PHONE, PROBE_DENSITY  "dark", "1280x720", "360x800", "compact"
//   PROBE_EVIDENCE  where the pictures go
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";
import { cases as editing } from "./web_note_editor_cases.mjs";
import { cases as live } from "./web_live_typing_cases.mjs";

const cases = [...editing, ...live];
const evidence = process.env.PROBE_EVIDENCE ?? join(root, "test-results/note-editor");
await mkdir(evidence, { recursive: true });
const wanted = cases.filter(({ name }) => (process.env.PROBE_CASE ?? "").split(",").some((part) => name.includes(part)));
assert.ok(wanted.length, "no case has that name");
const server = await serve();
const browser = await browserType().launch();
const size = (text) => { if (!text) return undefined; const [width, height] = text.split("x").map(Number); return { width, height }; };
const failed = [];
let next = 0;

async function worker() {
  for (let index = next++; index < wanted.length; index = next++) {
    const { name, phone = false, notes, theme, run } = wanted[index];
    let rig;
    try {
      rig = await Rig.open(browser, server.url, notes, { phone, theme: theme ?? process.env.PROBE_THEME, density: process.env.PROBE_DENSITY,
        viewport: size(phone ? process.env.PROBE_PHONE : process.env.PROBE_DESKTOP), scale: process.env.PROBE_SCALE ? Number(process.env.PROBE_SCALE) : 1 });
      rig.shot = (label) => rig.page.screenshot({ path: join(evidence, `${label}.png`) });
      await run(rig);
      assert.deepEqual(rig.errors, [], "no page errors");
      console.log(`ok   ${name}`);
    } catch (error) {
      failed.push(name);
      console.log(`FAIL ${name}\n     ${String(error?.message ?? error).split("\n").slice(0, 14).join("\n     ")}`);
      await rig?.page.screenshot({ path: join(evidence, `failed-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
    }
    await rig?.close();
  }
}

await Promise.all(Array.from({ length: Number(process.env.PROBE_WORKERS ?? 3) }, worker));
await browser.close();
server.close();
console.log(`${wanted.length - failed.length} of ${wanted.length} note editor cases passed`);
process.exit(failed.length ? 1 : 0);
