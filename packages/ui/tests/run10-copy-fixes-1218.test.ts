import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ObjectProperty, ObjectType } from "../src/host.ts";
import { precheckObject, propertyValues, startingInputs } from "../src/objects-model.ts";

/**
 * Dana run 10, user-approved FIX on 2026-12-18. Failing-first contracts read
 * the shipped component source and the real form model: the phone dock must
 * use the page's Hearth name, a new-object must never preset stored-looking
 * values (it now creates the note directly, so no form can look like data),
 * and the card allowance prompt must say what allowing does.
 */
const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing start marker ${start}`);
  const to = text.indexOf(end, from);
  assert.ok(to > from, `missing end marker ${end}`);
  return text.slice(from, to);
};

const type = (properties: ObjectProperty[]): ObjectType => ({
  name: "Note", icon: "file", folder: "Notes", file_name: "{{title}}", template: "Templates/Note.md",
  base: "Notes.base", properties,
  view: { kind: "table", name: "Note", columns: properties.map((property) => property.key), sort: [] },
});
const note = type([
  { key: "status", kind: "text", default: "active" },
  { key: "tags", kind: "list", default: ["a", "b", "c"] },
]);
const person = type([
  { key: "active", kind: "checkbox", default: true },
]);

test("R10 #4 (RED): the phone dock names the Hearth page Hearth through the shared i18n key", () => {
  const mobile = source("mobile.tsx");
  assert.match(mobile, /id:\s*"home",\s*label:\s*t\("workspace\.hearth",\s*"Hearth"\)/,
    "the built-in phone dock item must use the page's Hearth name and key");
  assert.doesNotMatch(mobile, /id:\s*"home",\s*label:\s*"Home"/,
    "no hardcoded Home label may remain on the dock");
  assert.match(source("hearth.tsx"), /t\("workspace\.hearth",\s*"Hearth"\)/,
    "the page heading and the dock must read the same key and English default");
});

test("R10 #3 (RED): new-object fields start empty with examples as grey placeholders, never as values", async () => {
  const inputs = startingInputs(note);
  assert.deepEqual(inputs, { status: "", tags: "" },
    "the type's presets must not be preset into the form's DOM values");
  assert.deepEqual(propertyValues(note, inputs), {},
    "an untouched form must send no example data to be saved");

  const model = await import("../src/objects-model.ts");
  const withPlaceholder = model as unknown as { inputPlaceholder?: (property: ObjectProperty) => string };
  assert.equal(typeof withPlaceholder.inputPlaceholder, "function",
    "a pure helper must turn each preset into grey example text");
  assert.equal(withPlaceholder.inputPlaceholder!(note.properties[0]), "active");
  assert.equal(withPlaceholder.inputPlaceholder!(note.properties[1]), "a, b, c");

  const newObject = source("new-object.tsx").slice(source("new-object.tsx").indexOf("export function NewObjectDialog("));
  assert.doesNotMatch(newObject, /placeholder=|value=\{title\}/,
    "the note is created directly: no form asks for a title or property values first");
  assert.match(newObject, /directCreateRequest\(/,
    "the direct path sends only the title, folder and template to the core");
  assert.match(source("ui.css"), /input::placeholder[^{]*\{\s*color:\s*var\(--faint\)/,
    "examples are grey placeholder text in both themes");

  const untouchedCheckbox = startingInputs(person);
  assert.equal(untouchedCheckbox.active, undefined, "an untouched checkbox sends no invented value");
  assert.equal("active" in propertyValues(person, untouchedCheckbox), false,
    "the core's own default, not a form-side false, must apply");
  assert.equal(precheckObject("  "), "Give the object a title.",
    "Create with empty required fields still answers in plain words");
});

test("R10 #8 (RED): the Allow this card prompt explains allowance in one plain sentence", () => {
  const view = source("artifact-view.tsx");
  const dialog = between(view, 'className="artifact-permission-dialog"', "</dialog>");
  assert.match(dialog, /t\("artifact\.permissionExplain",\s*"Allowing lets this card show its content and do the task it asks for\."\)/,
    "one plain sentence must say what allowing does");
  assert.match(dialog, /permissionPrompt\.text/, "the card's specific request stays visible");
  assert.match(dialog, /t\("artifact\.allow",\s*"Allow"\)/, "the Allow control is unchanged");
  assert.match(dialog, /t\("common\.cancel",\s*"Cancel"\)/, "the Cancel control is unchanged");
});
