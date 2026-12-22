import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as nb from "../src/new-base.ts";
import type { NoteHost } from "../src/host.ts";

const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const fold = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** A host whose `createBaseFile` writes the core's base text, refusing clashes. */
function fakeHost(taken: string[]) {
  const calls: { path: string; view: number }[] = [];
  const written = new Map<string, string>();
  const host = {
    listPaths: async () => taken,
    createBaseFile: async ({ path, view }: { path: string; view: number }) => {
      if (taken.some((other) => fold(other) === fold(path))) {
        throw { kind: "failed", code: "exists", message: "taken" };
      }
      calls.push({ path, view });
      // The bytes the core's automatic-view materialiser writes. A fake
      // store cannot parse YAML: the browser probe checks this source with
      // the real core through host.queryBase(path, 0).
      written.set(path, "views:\n  - type: table\n    name: All notes\n    order:\n      - file.name\n");
      return { path, revision: "r1" };
    },
  } as unknown as NoteHost;
  return { host, calls, written };
}

test("a new base gets a vault-wide unique name, folded for case and accents", () => {
  assert.equal(nb.newBasePath("", []), "New base.base");
  assert.equal(nb.newBasePath("Projects", []), "Projects/New base.base");
  assert.equal(nb.newBasePath("", ["new base.base"]), "New base 2.base");
  assert.deepEqual(nb.newBasePath("Projects", [
    "Projects/NEW BASE.base", "Projects/New báse.base", "Projects/New base 2.base", "Elsewhere/New base.base",
  ]), "Projects/New base 3.base");
  assert.equal(nb.newBaseFolder(null), "");
  assert.equal(nb.newBaseFolder("Projects/Plan.base"), "Projects");
});

test("New base is visible in the Explorer + New menu and on the Bases screen", () => {
  const menu = source("explorer-controls.tsx");
  assert.match(menu, /item\("newBase"/, "the + New menu needs a Base entry");
  assert.match(menu, /bases\.newBase/, "the entry uses a stable i18n key");
  const bases = source("bases.tsx");
  assert.match(bases, /data-new-base/, "the Bases screen needs a New base button");
  assert.match(bases, /bases\.newBase/, "the button uses a stable i18n key");
});

test("New base is written through createBaseFile at a free path as a base file", async () => {
  const { host, calls, written } = fakeHost(["New base.base"]);
  const receipt = await nb.createNewBase(host, "");
  assert.equal(receipt.path, "New base 2.base");
  assert.deepEqual(calls, [{ path: "New base 2.base", view: 0 }]);
  assert.match(written.get("New base 2.base") ?? "", /^views:\n  - type: table/m, "the host writes core-readable base source");
});

test("New base refuses a host that cannot write base files", async () => {
  const host = { listPaths: async () => [] } as unknown as NoteHost;
  await assert.rejects(nb.createNewBase(host, ""), /cannot create base files/i);
});

const property = (id: string, kind: string, count: number, values: unknown[] = []) => ({ id, name: id.replace("note.", ""), kind, count, values });

test("a new base starts with the properties its notes use, answers and dates first", () => {
  const properties = [
    property("note.type", "text", 10, ["Project"]), property("note.id", "text", 10), property("note.summary", "text", 9),
    property("note.due", "date", 8), property("note.status", "text", 7, ["Idea", "Done"]), property("note.rare", "text", 1),
  ] as unknown as Parameters<typeof nb.defaultColumns>[0];
  const columns = nb.defaultColumns(properties, 10, { by: "type", value: "Project" });
  assert.equal(columns[0], "file.name");
  assert.ok(!columns.includes("type"), "every row would say the same");
  assert.ok(!columns.includes("id") && !columns.includes("rare"));
  assert.ok(columns.indexOf("due") < columns.indexOf("summary"));
  assert.deepEqual(nb.defaultColumns([], 0, { by: "all", value: "" }), ["file.name", "file.mtime"]);
});
