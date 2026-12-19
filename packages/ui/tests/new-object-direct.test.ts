import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import * as model from "../src/objects-model.ts";
import type { ObjectType } from "../src/host.ts";

// Choosing a type in New object must create the note straight away through
// host.createNote, from the type's template, with no title/property form step.
// The tests execute the component's real create handler (extracted from the
// TSX source with `vm`, because node cannot import JSX) against host stand-ins,
// and pin the pure planning/selection helpers. On base the fallback handler is
// the old form's `create()`, which calls createObject instead: the first
// assertion below fails with 0 createNote calls, which is the RED contract.
const source = readFileSync(new URL("../src/new-object.tsx", import.meta.url), "utf8");

const person: ObjectType = {
  name: "Person", icon: "user", folder: "People", file_name: "{{title}}",
  template: "Templates/Person.md", base: "People/Person.base",
  properties: [{ key: "company", kind: "text" }, { key: "active", kind: "checkbox", default: true }],
  view: { kind: "table", name: "Person", columns: ["file.name", "company"], sort: [] },
};

/** Balanced-brace source of `function <marker>(`, skipping strings and comments. */
function functionAt(marker: string): string {
  const at = source.indexOf(marker);
  assert.ok(at >= 0, `missing ${marker} in new-object.tsx`);
  const open = source.indexOf("{", at + marker.length);
  assert.ok(open >= 0, `no body for ${marker}`);
  let depth = 0;
  let quote = "";
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i]!;
    const next = source[i + 1]!;
    if (lineComment) { if (ch === "\n") lineComment = false; continue; }
    if (blockComment) { if (ch === "*" && next === "/") { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "/") { lineComment = true; i += 1; continue; }
    if (ch === "/" && next === "*") { blockComment = true; i += 1; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  throw new Error(`unclosed function for ${marker}`);
}

type Calls = {
  createNote: Record<string, unknown>[];
  createObject: Record<string, unknown>[];
  created: { path: string; status: string }[];
  selected: string[];
  problem: string;
};

async function runHandler(): Promise<Calls> {
  const fallback = source.includes("async function createDirect(") ? "async function createDirect(" : "async function create(";
  const declaration = functionAt(fallback);
  const calls: Calls = { createNote: [], createObject: [], created: [], selected: [], problem: "" };
  const ctx = {
    host: {
      async createNote(request: Record<string, unknown>) {
        calls.createNote.push(request);
        return { path: "People/New Person.md", revision: "rev-1" };
      },
      async createObject(request: Record<string, unknown>) {
        calls.createObject.push(request);
        return { path: "People/New Person.md", revision: "rev-1", base: { status: "unchanged", path: person.base } };
      },
      async listPaths() { return ["People/Existing.md"]; },
    },
    type: person,
    title: "New Person",
    inputs: {},
    busy: false,
    canWrite: true,
    started: { current: "" },
    paths: ["People/Existing.md"],
    setBusy: () => {},
    setProblem: (value: string) => { calls.problem = value; },
    precheckObject: model.precheckObject,
    propertyValues: model.propertyValues,
    objectErrorMessage: model.objectErrorMessage,
    createdSentence: model.createdSentence,
    // Pre-fix stand-ins keep the old handler runnable; after the fix the real
    // exported helpers are used by the component and present in this context.
    directCreateRequest: (model as Record<string, unknown>).directCreateRequest
      ?? ((type: ObjectType) => ({ title: "New Person", folder: type.folder, templatePath: type.template })),
    directCreateReceipt: (model as Record<string, unknown>).directCreateReceipt
      ?? ((note: { path: string }) => ({ path: note.path, revision: "", base: { status: "unchanged", path: "" } })),
    selectCreatedTitle: (title: string) => { calls.selected.push(title); },
    onCreated: (receipt: { path: string }, status: string) => { calls.created.push({ path: receipt.path, status }); },
    t: (_key: string, fallbackText: string, vars?: Record<string, string>) =>
      fallbackText.replace(/\{(\w+)\}/g, (_match, name: string) => vars?.[name] ?? ""),
    document: {},
    window: {},
    requestAnimationFrame: (fn: () => void) => { fn(); },
  };
  // The VM cannot parse TypeScript's parameter annotation; the default value
  // and the body are the behaviour under test.
  const runnable = declaration.replace("chosen: ObjectType | undefined = type", "chosen = type");
  const handler = vm.runInNewContext(`(${runnable})`, ctx) as () => Promise<void>;
  await handler.call(ctx);
  return calls;
}

test("RED -> GREEN: picking a type calls createNote once with no form step", async () => {
  const calls = await runHandler();
  assert.equal(calls.createNote.length, 1,
    "choosing a type must create the note once through host.createNote");
  assert.equal(calls.createObject.length, 0,
    "the old createObject form step must not run");
  assert.deepEqual(calls.createNote[0], {
    title: "New Person", folder: "People", templatePath: "Templates/Person.md",
  }, "the note is made from the type's template in the type's folder");
  assert.deepEqual(calls.selected, ["New Person"], "the new title is selected for rename");
  assert.equal(calls.created.length, 1, "the created note is reported once to the shell");
  assert.match(calls.created[0]!.path, /People\/New Person\.md/);
});

test("RED -> GREEN: NewObjectDialog renders no required title/property form", () => {
  const dialog = source.slice(source.indexOf("export function NewObjectDialog("));
  assert.ok(dialog.length > 0, "the dialog component exists");
  assert.ok(!dialog.includes("<form"), "there is no form to submit before creation");
  assert.ok(!dialog.includes("<input"), "there is no title/property input form");
  assert.ok(!dialog.includes("<select"), "there is no type select form");
});

test("RED -> GREEN: the direct title is unique and uses a stable i18n default", () => {
  const newObjectTitle = (model as Record<string, unknown>).newObjectTitle;
  assert.equal(typeof newObjectTitle, "function", "objects-model exports newObjectTitle");
  const title = newObjectTitle as (name: string, paths?: string[]) => string;
  assert.equal(title("Person", []), "New Person");
  assert.equal(title("Person", ["People/New Person.md"]), "New Person 2",
    "a second note of the same type must not collide on the file name");
  assert.equal(title("Person", ["People/new person.md"]), "New Person 2",
    "the collision check ignores capitals like the core does");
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
