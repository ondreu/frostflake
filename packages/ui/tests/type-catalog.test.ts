import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hasReady, READY_GROUPS, READY_TYPES, readyRequest } from "../src/type-catalog.ts";
import { propertyKeyProblem } from "../src/object-shell-model.ts";

// The icons are drawn in a .tsx, which a test cannot import.
const TYPE_ICONS = /TYPE_ICONS: IconName\[\] = \[([^\]]+)\]/.exec(readFileSync(new URL("../src/icons.tsx", import.meta.url), "utf8"))![1].match(/\w+/g)!;

test("every ready-made type can be added as it is", () => {
  const seen = new Map<string, string>();
  assert.equal(new Set(READY_TYPES.map((ready) => ready.name)).size, READY_TYPES.length);
  assert.equal(new Set(READY_TYPES.map((ready) => ready.plural)).size, READY_TYPES.length, "each has a folder of its own");
  for (const ready of READY_TYPES) {
    assert.ok(READY_GROUPS.some((group) => group.id === ready.group), ready.name);
    assert.ok(TYPE_ICONS.includes(ready.icon), `${ready.name}: ${ready.icon}`);
    const keys: string[] = [];
    for (const property of ready.properties) {
      assert.equal(propertyKeyProblem(property.key, keys), "", `${ready.name}.${property.key}`);
      keys.push(property.key);
      // The kind of a property is one for the whole vault. A link is a text until its type is there.
      const kind = property.kind === "link" ? "text" : property.kind;
      assert.equal(seen.get(property.key) ?? kind, kind, `${property.key} is one kind in all of them`);
      seen.set(property.key, kind);
    }
  }
});

test("a link to a type that is not there is written as a text", () => {
  const book = READY_TYPES.find((ready) => ready.name === "Book")!;
  const author = (types: { name: string }[]) => readyRequest(book, types).properties!.find((property) => property.key === "author");
  assert.deepEqual(author([]), { key: "author", kind: "text" });
  assert.deepEqual(author([{ name: "Person" }]), { key: "author", kind: "link", target: "Person" });
});

test("a type that is there, by its name or its folder, is not offered again", () => {
  const recipe = READY_TYPES.find((ready) => ready.name === "Recipe")!;
  assert.equal(hasReady(recipe, [{ name: "recipe", folder: "Food" }]), true);
  assert.equal(hasReady(recipe, [{ name: "Dish", folder: "Recipes" }]), true);
  assert.equal(hasReady(recipe, [{ name: "Book", folder: "Books" }]), false);
});
