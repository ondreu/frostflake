import { createUntitled, namesItself, untitled } from "../src/new-untitled.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as model from "../src/objects-model.ts";
import type { NoteHost, ObjectType } from "../src/host.ts";

// Choosing a type in New object must create the note straight away through the
// revision-checked object-aware host path, from the type's template, with no
// title/property form step.
const source = readFileSync(new URL("../src/new-object.tsx", import.meta.url), "utf8");

const person: ObjectType = {
  name: "Person", icon: "user", folder: "People", file_name: "{{title}}",
  template: "Templates/Person.md", base: "People/Person.base",
  properties: [{ key: "company", kind: "text" }, { key: "active", kind: "checkbox", default: true }],
  view: { kind: "table", name: "Person", columns: ["file.name", "company"], sort: [] },
};

type Asked = { type: string; title: string };
/** A vault that has `paths`, and refuses a name its folder has. */
function vault(paths: string[], hidden: string[] = []) {
  const asked: Asked[] = [];
  const host = {
    listPaths: async () => paths,
    createObject: async (request: Asked) => {
      asked.push(request);
      const path = `People/${request.title}.md`;
      if ([...paths, ...hidden].includes(path)) throw { kind: "failed", code: "exists", message: "taken" };
      return { path, revision: "rev-1" };
    },
  } as unknown as NoteHost;
  return { host, asked };
}

test("a chosen type makes its object at once, under a placeholder name", async () => {
  assert.match(source, /await createUntitled\(host, chosen/, "the dialog asks for nothing first");
  const { host, asked } = vault([]);
  const made = await createUntitled(host, person);
  assert.deepEqual(asked, [{ type: "Person", title: "Untitled person" }]);
  assert.deepEqual([made.title, made.named], ["Untitled person", false]);
});

test("the placeholder is numbered within the type's own folder, also when another window was first", async () => {
  const taken = vault(["People/untitled person.md", "Other/Untitled person 2.md"]);
  assert.equal((await createUntitled(taken.host, person)).title, "Untitled person 2");
  const raced = vault([], ["People/Untitled person.md"]);
  assert.equal((await createUntitled(raced.host, person)).title, "Untitled person 2");
  const failing = { listPaths: async () => [], createObject: async () => { throw { code: "template_missing" }; } } as unknown as NoteHost;
  await assert.rejects(createUntitled(failing, person), { code: "template_missing" });
});

test("a type that names its objects by a pattern keeps that name", () => {
  const log = { ...person, name: "Log", file_name: "{{type}} {{date}}" };
  assert.ok(namesItself(log));
  assert.match(untitled(log, 1).title, /^Log \d{4}-\d\d-\d\d$/);
  assert.match(untitled(log, 2).title, /^Log \d{4}-\d\d-\d\d 2$/);
  const meeting = { ...person, name: "Meeting", file_name: "{{date}} {{title}}" };
  assert.ok(!namesItself(meeting));
  assert.equal(untitled(meeting, 2).title, "Untitled meeting 2");
  assert.match(untitled(meeting, 1).file, /^\d{4}-\d\d-\d\d Untitled meeting$/);
});

test("RED -> GREEN: NewObjectDialog renders no required title/property form", () => {
  const dialog = source.slice(source.indexOf("export function NewObjectDialog("));
  assert.ok(dialog.length > 0, "the dialog component exists");
  assert.ok(!dialog.includes("<form"), "there is no form to submit before creation");
  assert.ok(!dialog.includes("<input"), "there is no title/property input form");
  assert.ok(!dialog.includes("<select"), "there is no type select form");
});

test("RED -> GREEN: the created note's title heading is selected in the editor", () => {
  const selectCreatedTitle = (model as Record<string, unknown>).selectCreatedTitle;
  assert.equal(typeof selectCreatedTitle, "function", "objects-model exports selectCreatedTitle");
  let focused = false;
  const heading = {
    textContent: "New Person",
    closest: () => ({ focus: () => { focused = true; } }),
  };
  const ranges: unknown[] = [];
  const doc = {
    querySelectorAll: () => [heading],
    createRange: () => ({ selectNodeContents: (node: unknown) => ranges.push(node) }),
  };
  const win = { getSelection: () => ({ removeAllRanges: () => {}, addRange: (range: unknown) => ranges.push(range) }) };
  const scheduled: Array<() => void> = [];
  (selectCreatedTitle as (title: string, d: unknown, w: unknown, schedule: (fn: () => void) => void) => void)(
    "New Person", doc, win, (fn) => { scheduled.push(fn); },
  );
  assert.ok(scheduled.length > 0, "the selection waits for the note to mount");
  scheduled.shift()!();
  assert.equal(focused, true, "the editor takes focus before the title is selected");
  assert.deepEqual(ranges, [heading, ranges[1]], "the heading text is selected");
});
