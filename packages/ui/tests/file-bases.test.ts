import assert from "node:assert/strict";
import { test } from "node:test";
import { fileBaseSource, fileKindOfBase, savedFileBase } from "../src/file-bases.ts";
import { objectRows } from "../src/object-shell-model.ts";

test("every kind of file in the left panel has a list of its own, as cards first", () => {
  for (const row of objectRows([], [])) {
    if (row.kind !== "files") continue;
    const source = fileBaseSource(row.id);
    assert.match(source, /^filters: '.+'\nviews:\n {2}- type: cards\n/, row.id);
    assert.match(source, /\n {2}- type: table\n/, row.id);
  }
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
