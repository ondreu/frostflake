import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObjectType, PathAsk, PathsFound } from "../src/host.ts";
import { isCounted, objectAsks, objectRowsOf } from "../src/object-shell-model.ts";
import { findIn } from "../src/vault-paths.ts";

const book = { name: "Book", icon: "book", folder: "Books", properties: [] } as unknown as ObjectType;

test("a type that came after the answer is not counted yet, so it is not empty", () => {
  const paths = ["Books/Dune.md"];
  const answered = (types: ObjectType[]) => new Map(objectAsks(types).map((ask) => [JSON.stringify(ask), findIn(paths, ask)] as [string, PathsFound]));
  const rowsFrom = (answers: Map<string, PathsFound>) => ({
    rows: objectRowsOf([book], (ask) => answers.get(JSON.stringify(ask)) ?? { paths: [], total: 0 }),
    knows: (ask: PathAsk) => answers.has(JSON.stringify(ask)),
  });
  const before = rowsFrom(answered([]));
  assert.equal(before.rows[0].count, 0);
  assert.equal(isCounted(before.rows[0], before.knows), false);
  assert.ok(before.rows.slice(1).every((row) => isCounted(row, before.knows)));
  const after = rowsFrom(answered([book]));
  assert.equal(after.rows[0].count, 1);
  assert.ok(after.rows.every((row) => isCounted(row, after.knows)));
});
