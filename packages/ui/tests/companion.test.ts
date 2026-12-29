import assert from "node:assert/strict";
import test from "node:test";
import { companionOwner, companionPath, hasProperties } from "../src/companion.ts";
import { trashPathFor } from "../src/trash.ts";

test("a canvas, drawing or table has its properties in one hidden note beside it", () => {
  for (const [path, beside] of [
    ["Map.canvas", ".Map.canvas.properties.md"], ["A b/Č.CSV", "A b/.Č.CSV.properties.md"], [".trash/x.excalidraw", ".trash/.x.excalidraw.properties.md"],
  ]) {
    assert.equal(companionPath(path), beside);
    assert.equal(companionOwner(beside), path);
  }
  for (const path of ["Note.md", "Sketch.excalidraw.md", "x.tsv", ".Map.canvas", "canvas", "Folder/", ".Map.canvas.properties.md"]) assert.equal(companionPath(path), null, path);
  for (const path of ["Map.canvas.properties.md", ".Note.md.properties.md", ".properties.md", "..Map.canvas.properties.md"]) assert.equal(companionOwner(path), null, path);
  assert.deepEqual(["a.md", "a.canvas", "a.pdf"].map(hasProperties), [true, true, false]);
});

test("a place in the Trash is free only when the properties fit beside it", () => {
  assert.equal(trashPathFor("A/Map.canvas", [".trash/A/.Map.canvas.properties.md"], companionPath), ".trash/A/Map (2).canvas");
  assert.equal(trashPathFor("A/Map.canvas", [], companionPath), ".trash/A/Map.canvas");
});
