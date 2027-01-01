import assert from "node:assert/strict";
import { test } from "node:test";
import { changedProperties, fileEdit, kindHost, kindType, propertiesOfTemplate } from "../src/file-kind-type.ts";
import type { NoteHost, ObjectProperty, SchemaChange } from "../src/host.ts";
import { arrangementText, PLAIN, readArrangement, withLook, withTone, type Arrangement } from "../src/object-look.ts";
import { applyChanges, typeUsage } from "../src/type-changes.ts";

const status: ObjectProperty = { key: "status", kind: "text", choices: ["Draft", "Done"], default: "Draft" };
const owner: ObjectProperty = { key: "owner", kind: "link", target: "Person" };

test("objects.json keeps what the files of a kind have and the colours of options, and leaves out what it does not understand", () => {
  const now = withTone(withLook(PLAIN, "tables", { properties: [status, owner] }), " Done ", "green");
  const text = arrangementText('{"version":1,"later":true}', now);
  assert.deepEqual(readArrangement(text), now);
  assert.equal(JSON.parse(text).later, true);
  assert.deepEqual(readArrangement(JSON.stringify({ looks: { tables: { properties: [{ key: "a", kind: "odd" }, { kind: "text" }, 3, { key: "b", kind: "text" }, { key: "b", kind: "list" }] } }, tones: { x: "mauve" } })),
    { order: [], looks: { tables: { properties: [{ key: "b", kind: "text" }] } } });
  assert.deepEqual(withTone(now, "done", null).tones, {});
  assert.deepEqual(readArrangement(arrangementText(text, withLook(now, "tables", { properties: null }))).looks, {});
});

test("the properties change as those of a type do", () => {
  const all = [status, owner];
  const keys = (change: SchemaChange) => changedProperties(all, change).map(({ key }) => key);
  assert.deepEqual(keys({ action: "add", key: "due", kind: "date" }), ["status", "owner", "due"]);
  assert.deepEqual(keys({ action: "remove", key: "status" }), ["owner"]);
  assert.deepEqual(keys({ action: "rename", key: "status", to: "state" }), ["state", "owner"]);
  assert.deepEqual(keys({ action: "move", key: "status" }), ["owner", "status"]);
  assert.deepEqual(keys({ action: "move", key: "owner", before: "status" }), ["owner", "status"]);
  assert.deepEqual(changedProperties(all, { action: "rename_choice", key: "status", from: "Draft", to: "Plan" })[0], { ...status, choices: ["Plan", "Done"], default: "Plan" });
  assert.equal(changedProperties(all, { action: "define", key: "status", kind: "text" })[0].default, "Draft", "what it starts with is not touched by leaving it out");
  assert.throws(() => keys({ action: "add", key: "owner", kind: "text" }), { code: "property_exists" });
  assert.throws(() => keys({ action: "rename", key: "owner", to: "status" }), { code: "property_exists" });
  assert.throws(() => keys({ action: "remove", key: "gone" }), { code: "unknown_property" });
});

test("a change writes only to files that hold it, and never over something that is there", () => {
  const rename: SchemaChange = { action: "rename", key: "a", to: "b" };
  assert.deepEqual(fileEdit(rename, { a: 1 }, false), { set: { b: 1 }, remove: ["a"] });
  assert.equal(fileEdit(rename, { a: 1, b: 2 }, false), null, "both values stay");
  assert.equal(fileEdit(rename, {}, false), null);
  assert.deepEqual(fileEdit({ action: "rename_choice", key: "a", from: "x", to: "y", swap: true }, { a: "y" }, false), { set: { a: "x" } });
  const add: SchemaChange = { action: "add", key: "a", kind: "text", preset: "x" };
  assert.equal(fileEdit(add, {}, false), null, "files there are keep what they have");
  assert.deepEqual(fileEdit(add, {}, true), { set: { a: "x" } });
});

test("plain values of an older template are its properties", () => {
  assert.deepEqual(propertiesOfTemplate([["type", "x"], ["tags", ["a"]], ["due", "2026-12-01"], ["size", 3], ["note", ""], ["started", "{{date}}"]], {}),
    [{ key: "due", kind: "date", default: "2026-12-01" }, { key: "size", kind: "number", default: 3 }, { key: "note", kind: "text" }, { key: "started", kind: "date", default: "{{date}}" }]);
});

/** Files as their frontmatter's values; an edit is a whole new text. */
function vault(files: Record<string, Record<string, unknown>>) {
  const texts = new Map(Object.entries(files).map(([path, values]) => [path, JSON.stringify(values)]));
  const host = {
    async readNote(path: string) { const source = texts.get(path); if (source === undefined) throw { kind: "failed", code: "note_missing" }; return { path, source, revision: source }; },
    async editNote({ path, revision, patches: [patch] }: { path: string; revision: string; patches: { replacement: string }[] }) {
      if (texts.get(path) !== revision) throw { kind: "conflict" };
      texts.set(path, patch.replacement);
      return { path, source: patch.replacement, revision: patch.replacement };
    },
    async properties(source: string) { return { properties: source ? Object.entries(JSON.parse(source)) : [] }; },
    async planPropertyEdit(source: string, { set = {}, remove = [] }: { set?: object; remove?: string[] }) {
      const next = { ...JSON.parse(source || "{}"), ...set } as Record<string, unknown>;
      for (const key of remove) delete next[key];
      return { startByte: 0, endByte: new TextEncoder().encode(source).length, replacement: JSON.stringify(next) };
    },
    async askBase(_base: null, _ask: unknown, { source }: { source: string }) {
      asked.push(source);
      const key = /"note\.(\w+)"/.exec(source)?.[1] ?? "";
      const rows = [...texts].filter(([path]) => !path.startsWith("Templates/")).map(([path, text]) => ({ path: path.replace(/\/\.(.*)\.properties\.md$/, "/$1"), cells: [null, JSON.parse(text)[key] ?? null] }));
      return { id: null, total: rows.length, groups: [{ key: null, count: rows.length, rows }] };
    },
  } as unknown as NoteHost;
  const asked: string[] = [];
  return { host, asked, values: (path: string) => JSON.parse(texts.get(path)!), set: (path: string, values: unknown) => texts.set(path, JSON.stringify(values)) };
}
const A = "Plans/.A.csv.properties.md", B = "Plans/.B.csv.properties.md", TEMPLATE = "Templates/.Table.csv.properties.md";

test("an option renamed in the settings changes in every table, and one Undo puts all of it back", async () => {
  const files = vault({ [A]: { status: "Draft", own: 1 }, [B]: { status: "Done" }, [TEMPLATE]: { status: "Draft" } });
  let now: Arrangement = withLook(PLAIN, "tables", { properties: [status] });
  const type = kindType("tables", now, ["Templates/Table.csv"]);
  const host = kindHost(files.host, type, (change) => { now = change(now); }, async () => "");
  const { undo, plans } = await applyChanges(host, type.name, [{ action: "rename_choice", key: "status", from: "Draft", to: "Plan" }, { action: "rename", key: "status", to: "state" }]);
  assert.deepEqual([files.values(A), files.values(B), files.values(TEMPLATE)], [{ own: 1, state: "Plan" }, { state: "Done" }, { state: "Plan" }]);
  assert.deepEqual(now.looks.tables?.properties, [{ ...status, key: "state", choices: ["Plan", "Done"], default: "Plan" }]);
  assert.deepEqual(plans[0].files.map(({ path, former_value }) => [path, former_value]), [["Plans/A.csv", "Draft"], ["Templates/Table.csv", "Draft"]]);
  await undo();
  assert.deepEqual([files.values(A), files.values(B), files.values(TEMPLATE)], [{ status: "Draft", own: 1 }, { status: "Done" }, { status: "Draft" }]);
  assert.deepEqual(now.looks.tables?.properties, [status]);
  await typeUsage(host, type);
  assert.match(files.asked.at(-1)!, /file\.ext == "csv"/, "its files are counted, not objects of a type");
});

test("a table changed after the edit is not written over by Undo", async () => {
  const files = vault({ [A]: { status: "Draft" }, [B]: { status: "Draft" } });
  let now: Arrangement = withLook(PLAIN, "tables", { properties: [status] });
  const type = kindType("tables", now);
  const host = kindHost(files.host, type, (change) => { now = change(now); }, async () => "");
  const { undo } = await applyChanges(host, type.name, [{ action: "remove", key: "status" }]);
  files.set(A, { mine: true });
  await assert.rejects(undo(), { code: "undone_in_part" });
  assert.deepEqual([files.values(A), files.values(B)], [{ mine: true }, { status: "Draft" }]);
});
