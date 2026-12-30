import assert from "node:assert/strict";
import { test } from "node:test";
import { chosenFileView, fileBaseSource, fileViews, keepFileView, fileKindOfBase, savedFileBase } from "../src/file-bases.ts";
import { objectRows } from "../src/object-shell-model.ts";

test("every kind of file in the left panel has a list of its own; those one knows by their looks start as a gallery", () => {
  for (const row of objectRows([], [])) {
    if (row.kind !== "files") continue;
    const source = fileBaseSource(row.id);
    const types = [...source.matchAll(/\n {2}- type: (\w+)\n/g)].map((match) => match[1]);
    assert.match(source, /^filters: '.+'\nviews:\n/, row.id);
    // Table keeps its place: a tab that was left on it opens on it.
    assert.deepEqual(types, ["canvases", "drawings", "files"].includes(row.id) ? ["gallery", "table", "cards"] : row.id === "tables" ? ["table", "cards"] : ["cards", "table"], row.id);
  }
});

test("a list opens in the view that was chosen there, whatever its first one is", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  assert.equal(chosenFileView("canvases", storage), 0);
  keepFileView("canvases", 1, storage);
  assert.equal(fileViews("canvases")[chosenFileView("canvases", storage)], "table");
  assert.equal(chosenFileView("drawings", storage), 0, "each list has its own");
  keepFileView("canvases", 2, storage);
  assert.equal(fileViews("canvases")[chosenFileView("canvases", storage)], "cards");
  // A view that only a draft has is not remembered.
  keepFileView("canvases", 7, storage);
  assert.equal(chosenFileView("canvases", storage), 2);
  assert.equal(chosenFileView("files", { getItem: () => { throw new Error("denied"); } }), 0);
});

test("a list a person saved is the one that opens, unless it belongs to a type", () => {
  const paths = ["Views/Canvases.base", "Templates/Drawings.base", ".trash/Tables.base", "Views/Tables.base"];
  assert.equal(savedFileBase("canvases", paths, []), "Views/Canvases.base");
  assert.equal(savedFileBase("drawings", paths, []), undefined);
  assert.equal(savedFileBase("tables", paths, ["Views/Tables.base"]), undefined, "a type is called Tables");
  assert.equal(fileKindOfBase("Views/Canvases.base", []), "canvases");
  assert.equal(fileKindOfBase("Views/Books.base", []), null);
  assert.equal(fileKindOfBase(null, []), null);
});
