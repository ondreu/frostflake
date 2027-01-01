import assert from "node:assert/strict";
import { test } from "node:test";
import { vaultNameProblem } from "../src/vault-name.ts";

test("a vault's name is one its folder can have, and no other vault's", () => {
  for (const name of ["", "  ", "a/b", "a\\b", "a:b", ".hidden", "end.", "a\nb", "Work"]) assert.ok(vaultNameProblem(name, ["Work"]), name);
  for (const name of ["Zápisky", " My notes ", "v1.2", "work"]) assert.equal(vaultNameProblem(name, ["Work"]), null, name);
});
