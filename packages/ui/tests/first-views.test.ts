import { test } from "node:test";
import assert from "node:assert/strict";
import { firstViewEdit } from "../src/first-views.ts";

const person = { name: "Person", properties: [{ key: "email", kind: "text" }, { key: "photo", kind: "text" }] };
const all = { name: "All people", layout: "table" as const }, gallery = { name: "Gallery", layout: "gallery" as const }, board = { name: "By status", layout: "board" as const };

test("views that stand as the app made them get the first view of today", () => {
  assert.deepEqual(firstViewEdit(person, [all, gallery]), { view: 1, op: "move", to: 0 });
  assert.deepEqual(firstViewEdit(person, [all, board, gallery]), { view: 2, op: "move", to: 0 });
  assert.deepEqual(firstViewEdit({ name: "Daily", properties: [] }, [{ name: "All daily", layout: "cards" }, { name: "Calendar", layout: "calendar" }]), { view: 0, kind: "table" });
});

test("views that a person arranged, and those that are right already, stay", () => {
  assert.equal(firstViewEdit(person, [gallery, all]), null);
  assert.equal(firstViewEdit(person, [all, { ...gallery, name: "Faces" }]), null);
  assert.equal(firstViewEdit(person, [{ ...all, name: "Colleagues" }, gallery]), null);
  assert.equal(firstViewEdit(person, [all]), null);
  assert.equal(firstViewEdit(person, []), null);
  assert.equal(firstViewEdit({ name: "Company", properties: [{ key: "logo", kind: "text" }] }, [all, gallery]), null, "a logo is not how one looks for it");
  assert.equal(firstViewEdit({ name: "Daily", properties: [] }, [{ name: "All daily", layout: "table" }]), null);
});
