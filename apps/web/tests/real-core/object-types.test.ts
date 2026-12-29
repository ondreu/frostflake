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

test("a type is the same whether a new vault has it or it is added from the list", async () => {
  const vault = await notebook();
  const { types } = await vault.host.objectTypes!();
  for (const ready of READY_TYPES) {
    const own = types.find((type) => type.name === ready.name);
    if (!own) continue;
    const said = readyRequest(ready, types);
    const plain = (all: readonly { key: string; kind: string }[]) => all.filter((one) => !["created", "updated"].includes(one.key)).map((one) => JSON.stringify(Object.entries(one).filter(([, value]) => value !== null && value !== undefined && value !== "").sort()));
    assert.deepEqual(plain(said.properties!), plain(own.properties), ready.name);
    assert.equal(said.file_name ?? "{{title}}", own.file_name, ready.name);
    const headings = (body = "") => body.match(/^## .+$/gm) ?? [];
    assert.deepEqual(headings(said.body), headings(await vault.text(own.template)), ready.name);
  }
});

test("what a ready-made type opens with: an event on its day, the last meeting first, no calendar of birthdays", async () => {
  const vault = await notebook();
  const add = async (name: string) => vault.host.createObjectType!(readyRequest(READY_TYPES.find((ready) => ready.name === name)!, (await vault.host.objectTypes!()).types));
  for (const name of ["Event", "Workout", "Vehicle", "Pet"]) await add(name);
  assert.deepEqual(views(await vault.text("Views/Events.base")), ["Calendar", "All events"]);
  assert.match(await vault.text("Views/Meetings.base"), /sort:\n\s+- property: held_on\n\s+direction: DESC/);
  assert.ok(!views(await vault.text("Views/People.base")).includes("Calendar"));
  assert.ok(!views(await vault.text("Views/Pets.base")).includes("Calendar"));
  assert.equal(views(await vault.text("Views/Vehicles.base"))[0], "All vehicles", "a car is looked for by its name, not its picture");
  const { path } = await vault.host.createObject!({ type: "Workout", title: "Untitled workout" });
  assert.match(path, /^Workouts\/\d{4}-\d\d-\d\d Workout\.md$/);
  assert.match(await vault.text(path), /\ndone_on: \d{4}-\d\d-\d\d\n/);
  assert.match(await vault.text(path), /\nsport:\n/, "nobody said it was a run");
});

test("the same name in another folder is allowed, and links keep their note", async () => {
  const vault = await notebook();
  await vault.host.createObject!({ type: "Project", title: "Vega" });
  const plan = await vault.host.createObject!({ type: "Note", title: "Plan" });
  const note = await vault.host.readNote(plan.path);
  const at = new TextEncoder().encode(note.source).length;
  await vault.host.editNote({ path: plan.path, revision: note.revision, patches: [{ startByte: at, endByte: at, replacement: "\nSee [[Vega]].\n" }] });
  await vault.host.createObject!({ type: "Person", title: "Vega" });
  assert.match(await vault.text(plan.path), /See \[\[Projects\/Vega(?:\|Vega)?\]\]\./);
  await assert.rejects(vault.host.createObject!({ type: "Person", title: "Vega" }) as Promise<unknown>, { code: "exists", message: /already in this folder/ });
});
