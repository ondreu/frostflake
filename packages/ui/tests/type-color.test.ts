import { READY_TYPES } from "../src/type-catalog.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { colorSlots, slotToken, typeSlots } from "../src/graph-look.ts";
import { linkTypes, objectTypeOf } from "../src/object-shell-model.ts";
import type { ObjectType } from "../src/host.ts";
import { TYPE_COLORS, typeColor } from "../src/type-color.ts";

test("a type has its chosen colour, else one that fits it and never changes", () => {
  assert.equal(typeColor({ name: "Person", icon: "user" }), "violet");
  assert.equal(typeColor({ name: "Person", icon: "user", color: "rose" }), "rose");
  assert.equal(typeColor({ name: "Person", icon: "user", color: "ultraviolet" }), "violet", "a colour of a newer app counts as none");
  assert.equal(typeColor({ name: "Recipe", icon: "food" }), typeColor({ name: "Recipe", icon: "star" }));
  const many = new Set(["Recipe", "Film", "Trip", "Garden", "Meeting", "Song", "Place"].map((name) => typeColor({ name, icon: "star" })));
  assert.ok(many.size >= 4, "types differ from each other");
  assert.ok([...many].every((color) => TYPE_COLORS.includes(color)));
});

const types = [{ name: "Person", icon: "user", folder: "People", base: "People.base" }, { name: "Note", icon: "file", folder: "Notes", base: "Notes.base" }] as ObjectType[];

test("a path leads to the type of its object, an overview to its type, a template to none", () => {
  assert.equal(objectTypeOf("People/Ada.md", types)?.name, "Person");
  assert.equal(objectTypeOf("People.base", types)?.name, "Person");
  assert.equal(objectTypeOf("People/Old/Ada.md", types), undefined);
  assert.equal(objectTypeOf("People/photo.png", types), undefined);
  assert.equal(objectTypeOf("Templates/Person.md", [{ ...types[0], folder: "Templates" }]), undefined);
});

test("in the graph the folder of a type has the type's colour, and no other folder takes it", () => {
  const known = new Map<string, number>();
  const slots = colorSlots(["People", "Drafts", "Drafts", "Notes"], known, typeSlots(types));
  assert.equal(slotToken(slots.get("People")!), "--graph-4", "violet, as its icon");
  assert.equal(slotToken(slots.get("Notes")!), "--graph-plain");
  assert.equal(slots.get("Drafts"), 0);
  assert.ok(!known.has("People"), "a type that changes its colour changes here too");
});

test("a link leads to the type of its object, by path, name or heading, and to none when two types share the name", () => {
  const linked = linkTypes(["People/Ada.md", "Notes/Ada.md", "People/Bo.md", "Free.md"], types);
  assert.equal(linked("Bo")?.name, "Person");
  assert.equal(linked("bo#Work")?.name, "Person");
  assert.equal(linked("People/Ada.md")?.name, "Person");
  assert.equal(linked("Ada"), undefined);
  assert.equal(linked("Free"), undefined);
  assert.equal(linked("Missing"), undefined);
});

test("a ready type keeps its colour when it gets another icon", () => {
  const colors = Object.fromEntries(READY_TYPES.map((type) => [type.name, typeColor(type as never)]));
  assert.deepEqual(colors, { Person: "violet", Organization: "green", Project: "blue", Meeting: "rose", Goal: "green", Decision: "rose", Idea: "orange", Invoice: "gray",
    Recipe: "rose", Place: "green", Restaurant: "orange", Trip: "blue", Event: "violet", Gift: "rose", Thing: "blue", Plant: "green", Pet: "amber", Vehicle: "teal",
    Book: "amber", Movie: "amber", Series: "violet", Album: "blue", Podcast: "teal", Game: "violet", Bookmark: "orange", Quote: "amber", Artwork: "rose",
    Course: "teal", Habit: "green", Workout: "orange", Medicine: "violet", Checkup: "rose" });
});
