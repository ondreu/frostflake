import assert from "node:assert/strict";
import { test } from "node:test";
import { bulkProblem, mergeTypesChange, missingDates, movesOf, noticeSentences, placeProperty, startingPlaces, undated, withoutCreated } from "../src/bulk-model.ts";
import type { BulkPlan, ObjectType } from "../src/host.ts";

const t = ((_key: string, text: string, values: Record<string, unknown> = {}) =>
  text.replace(/\{(\w+)\}/g, (_, name) => String(values[name]))) as never;
const type = (name: string, properties: Record<string, boolean | undefined>) =>
  ({ name, properties: Object.entries(properties).map(([key, auto]) => ({ key, auto })) }) as unknown as ObjectType;
const plan = (parts: Partial<BulkPlan>) => ({ files: [], objects: [], notices: [], ...parts }) as unknown as BulkPlan;

test("a type lacks a date until the app keeps it", () => {
  const own = type("Book", { created: undefined, updated: true });
  assert.deepEqual(missingDates(own), ["created"]);
  assert.deepEqual(undated([own, type("Paper", { created: true, updated: true })]), [own]);
});

test("properties start at their namesake, and two never go to one place", () => {
  const places = startingPlaces(type("Paper", { writer: undefined, status: undefined }), type("Book", { author: undefined, status: undefined }));
  assert.deepEqual([...places], [["writer", "add"], ["status", { to: "status" }]]);
  const moved = placeProperty(places, "writer", { to: "status" });
  assert.deepEqual([...moved], [["writer", { to: "status" }], ["status", "stay"]]);
  assert.deepEqual(mergeTypesChange("Paper", "Book", moved), { action: "merge_types", from: "Paper", into: "Book", mapping: { writer: "status" }, add: [] });
  assert.deepEqual(mergeTypesChange("Paper", "Book", places), { action: "merge_types", from: "Paper", into: "Book", mapping: { status: "status" }, add: ["writer"] });
});

test("open notes follow objects that move, not the one that goes to the trash", () => {
  const files = [
    { path: "Papers/P.md", to: "Books/P.md" }, { path: "Books/D.md", to: ".trash/D.md" }, { path: "A.md" },
  ] as unknown as BulkPlan["files"];
  assert.deepEqual([...movesOf(plan({ files }))], [["Papers/P.md", "Books/P.md"]]);
});

test("only an object left without a date of creation is counted", () => {
  const file = (path: string, replacement: string) => ({ path, splice: { replacement } });
  const files = [file("a.md", "created:\nupdated:\n"), file("b.md", "created: 2020-01-01\n"), file("T.md", "created:\n")] as unknown as BulkPlan["files"];
  assert.equal(withoutCreated(plan({ files, objects: ["a.md", "b.md"] })), 1);
});

test("a preview names what a person has to know, once and not endlessly", () => {
  const notices = [
    ...Array.from({ length: 7 }, (_, n) => ({ code: "value_kept", path: `Papers/P${n}.md` })), { code: "value_kept", path: "Papers/P0.md" },
    { code: "renamed", path: "Papers/P.md", name: "P 2" },
  ] as unknown as BulkPlan["notices"];
  const [renamed, kept] = noticeSentences(plan({ notices }), "Paper", t);
  assert.match(renamed, /P → P 2/);
  assert.match(kept, /P0, P1, P2, P3, P4 and 2 more/);
});

test("a refusal says which note is in the way", () => {
  assert.match(bulkProblem({ code: "not_this_type", related_path: "Books/Dune.md" }, t), /“Dune”.*Nothing was changed/);
  assert.match(bulkProblem({ code: "same_block_id", related_path: "x1" }, t), /\^x1/);
});

test("a changed kind names what stays, and a rename what it cannot reach", () => {
  const kind = noticeSentences(plan({ notices: [
    { code: "value_kept", path: "Books/Lamps.md", name: '"about four"' }, { code: "preset_cleared", path: "Templates/Book.md" },
    { code: "choices_removed", path: "Templates/Book.md" }, { code: "view_compares", path: "Views/Books.base" }, { code: "view_in_note", path: "Home.md" },
  ] }), "Rating", t, "change_kind").join("\n");
  for (const said of ["Lamps (about four)", "emptied in: Book", "list of options goes", "filter by Rating", "uses Rating. Check it: Home"]) assert.ok(kind.includes(said), said);
  const rename = noticeSentences(plan({ notices: [{ code: "view_not_changed", path: "Views/Odd.base" }] }), "Rating", t, "rename_property").join("\n");
  assert.match(rename, /still ask for Rating: Odd/);
  assert.equal(bulkProblem({ code: "property_exists", related_path: "Books/Lamps.md" }, t), "“Lamps” already has a property of that name. Choose another name. Nothing was changed.");
  assert.match(bulkProblem({ code: "automatic_property", related_path: "created" }, t), /uses Created itself/);
});
