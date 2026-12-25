// The ready-made types and the views of a type, over the web app's own host
// and the real core.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { READY_TYPES, readyRequest } = await import("../../../../packages/ui/src/type-catalog.ts");

/** An object notebook as it is started. */
async function notebook() {
  const { loadCore } = await import("../../src/core.ts");
  const files = await (await loadCore("pkm_web.wasm")).seedPlan("2026-12-24", true, false);
  return realVault(Object.fromEntries(files.map((file: { path: string; source: string }) => [file.path, file.source])));
}
const views = (base: string) => [...base.matchAll(/^ {4}name: (.+)$/gm)].map((match) => match[1]);

test("an object notebook starts with what most people need", async () => {
  const vault = await notebook();
  const names = (await vault.host.objectTypes!()).types.map((type) => type.name);
  for (const name of ["Note", "Task", "Person", "Project", "Meeting", "Book", "Recipe", "Place", "Bookmark"]) assert.ok(names.includes(name), `${name}: ${names}`);
  assert.equal(views(await vault.text("Views/Books.base"))[0], "Gallery");
  assert.notEqual(views(await vault.text("Views/Tasks.base"))[0], "Gallery", "a task has no picture");
});

test("every ready-made type is added, beside what is there", async () => {
  const vault = await notebook();
  const before = new Map(await Promise.all((await vault.paths()).map(async (path) => [path, await vault.text(path)] as const)));
  for (const ready of READY_TYPES) {
    const { types } = await vault.host.objectTypes!();
    if (types.some((type) => type.name === ready.name)) continue;
    await vault.host.createObjectType!(readyRequest(ready, types)).catch((error) => assert.fail(`${ready.name}: ${error?.message ?? JSON.stringify(error)}`));
  }
  const { types } = await vault.host.objectTypes!();
  assert.equal(READY_TYPES.filter((ready) => !types.some((type) => type.name === ready.name)).length, 0);
  assert.deepEqual(views(await vault.text("Views/Movies.base")), ["Gallery", "All movies", "By status", "Calendar"]);
  for (const [path, source] of before) if (/\.(md|base)$/.test(path)) assert.equal(await vault.text(path), source, `${path} is as it was`);
});

test("a new property never changes the views a type has", async () => {
  const vault = await notebook();
  const change = async (name: string, property: { key: string; kind: string }) => {
    const type = (await vault.host.objectTypes!()).types.find((entry) => entry.name === name)!;
    const { revision } = await vault.host.objectTemplateFile!(type.template);
    await vault.host.updateObjectType!({ type: name, expected_revision: revision, properties: [...type.properties, property] as never });
    return vault.text(type.base);
  };
  const meetings = views(await vault.text("Views/Meetings.base"));
  const after = views(await change("Meeting", { key: "picture", kind: "text" }));
  assert.deepEqual(after.slice(0, meetings.length), meetings, "what was there keeps its place; a gallery does not take the first one");
  // A view somebody changed is theirs.
  const own = "views:\n  - type: table\n    name: Mine\n    order:\n      - file.name\n";
  await vault.store.writeIf("Views/Books.base", new TextEncoder().encode(own), (await vault.store.read("Views/Books.base")).revision);
  assert.equal(await change("Book", { key: "isbn", kind: "text" }), own);
});
