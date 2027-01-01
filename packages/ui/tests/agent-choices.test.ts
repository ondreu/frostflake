import assert from "node:assert/strict";
import { test } from "node:test";
import { ownAgents } from "../src/agent-choices.ts";

test("the app's own agents are called by their names, and by their ID where a name is no word or is taken", () => {
  const list = [{ id: "frosty", name: "Frosty" }, { id: "writer-a1b2c3", name: "Můj Písař" }, { id: "x-1", name: "写" }, { id: "claude-9z", name: "Claude" }];
  assert.deepEqual(ownAgents(list, ["claude"]).map(({ handle }) => handle), ["frosty", "muj-pisar", "x-1", "claude-9z"]);
  assert.deepEqual(ownAgents([{ id: "frosty", name: "Frosty" }], ["frosty"]), [], "a connected program of that name keeps it");
});
