import assert from "node:assert/strict";
import { test } from "node:test";
import { objectRowItems } from "../src/context-menu-model.ts";
import { arrangementText, FILE_KINDS, fileLook, inOrder, kindLook, movedRow, PLAIN, readArrangement, renamedRow, withLook } from "../src/object-look.ts";
import { objectRows } from "../src/object-shell-model.ts";
import type { ObjectType } from "../src/host.ts";

const type = (name: string): ObjectType => ({ name, plural: `${name}s`, folder: `${name}s`, icon: "star", template: `Templates/${name}.md`, base: `Views/${name}s.base`, file_name: "{{title}}", properties: [], view: { kind: "table", columns: [], sort: [] } });
const rows = objectRows([type("Note"), type("Book")], []);
const ids = (order: string[]) => inOrder(rows, (row) => row.id, order).map((row) => row.id);

test("the list keeps the order it was given, files among the types", () => {
  const order = movedRow(rows, "tables", "type:Note");
  assert.deepEqual(order.slice(0, 3), ["tables", "type:Note", "type:Book"]);
  assert.deepEqual(ids(order), order);
  assert.deepEqual(readArrangement(arrangementText(null, { ...PLAIN, order })).order, order, "and again after it was saved");
});

test("a type the order does not know yet comes where it would by itself, and one that is gone is skipped", () => {
  assert.deepEqual(ids(["type:Gone", "views", "type:Note"]).slice(0, 4), ["views", "files", "type:Note", "type:Book"]);
  assert.deepEqual(ids([]), rows.map((row) => row.id));
  assert.deepEqual(renamedRow(["type:Book", "tables"], "Book", "Novel"), ["type:Novel", "tables"]);
});

test("tables, drawings, canvases, artifacts, views and files have an icon and a colour that can be changed", () => {
  for (const kind of FILE_KINDS) assert.ok(kindLook(kind, {}).color, kind);
  const next = withLook(withLook(PLAIN, "canvases", { icon: "palette" }), "canvases", { color: "rose" });
  assert.deepEqual(fileLook("Files/Map.canvas", next.looks), { icon: "palette", color: "rose" });
  assert.equal(fileLook("Notes/A.md", next.looks), null);
  assert.deepEqual(readArrangement(arrangementText(null, next)), next);
  assert.deepEqual(withLook(withLook(next, "canvases", { icon: "canvas" }), "canvases", { color: null }).looks, {}, "back to its own");
});

test("saving keeps what another version wrote, and nothing is saved over a file that is no JSON", () => {
  const before = JSON.stringify({ version: 1, later: true, looks: { tables: { icon: "star", size: 2 }, maps: { icon: "pin" } } });
  const text = JSON.parse(arrangementText(before, withLook(readArrangement(before), "tables", { color: "blue" })));
  assert.equal(text.later, true);
  assert.deepEqual(text.looks, { tables: { icon: "star", size: 2, color: "blue" }, maps: { icon: "pin" } });
  assert.throws(() => arrangementText("{ broken", PLAIN));
  assert.throws(() => readArrangement("{ broken"));
});

test("a row of files has the menu a type has", () => {
  const row = { create: "New", hasPath: true, at: 1, count: 3, hasSettings: true };
  const menu = (label: string) => objectRowItems({ ...row, label }).map((item) => item.id);
  assert.deepEqual(menu("Book"), ["open", "create", "moveUp", "moveDown", "copyPath", "typeSettings"]);
  assert.deepEqual(menu("Tables"), menu("Book"));
  assert.ok(!objectRowItems({ ...row, at: 0, label: "x" }).some((item) => item.id === "moveUp"));
});
