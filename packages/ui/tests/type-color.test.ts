import assert from "node:assert/strict";
import { test } from "node:test";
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
