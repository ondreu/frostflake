import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const dir = fileURLToPath(new URL("./fixtures/snowbox/", import.meta.url));
const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
const vault = join(dir, "vault");
async function walk(dir, prefix = "") {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    assert.ok(!entry.isSymbolicLink(), "fixture must not contain symlinks");
    if (entry.isDirectory()) result.push(...await walk(join(dir, entry.name), path + "/"));
    else result.push(path);
  }
  return result;
}
const paths = await walk(vault);
assert.deepEqual(paths.sort(), [manifest.entry, ...manifest.seeded].sort());
const canvas = JSON.parse(await readFile(join(vault, "Research.canvas"), "utf8"));
const ids = new Set(canvas.nodes.map(n => n.id));
for (const n of canvas.nodes) if (n.type === "file") assert.ok(paths.includes(n.file));
for (const e of canvas.edges) assert.ok(ids.has(e.fromNode) && ids.has(e.toNode));
for (const path of paths.filter(p => p.endsWith(".md"))) {
  const text = await readFile(join(vault, path), "utf8");
  for (const match of text.matchAll(/\[\[([^\]#^|]+)(?:[^\]]*)\]\]/g)) {
    const target = match[1];
    assert.ok(paths.includes(target) || paths.includes(target + ".md"), path + ": missing " + target);
  }
}
console.log("Snowbox seed integrity passed; no app behavior tested.");
