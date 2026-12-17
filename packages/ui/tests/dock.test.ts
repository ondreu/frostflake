import assert from "node:assert/strict";
import { test } from "node:test";
import { activeDock, dockItems, DOCK_ORDER } from "../src/dock.ts";

const ids = (items: { id: string }[]) => items.map((item) => item.id);

test("items are ordered Home, Inbox, Capture, Tasks, Daily, Graph, Agent whatever order they come in", () => {
  const items = [{ id: "agent" }, { id: "graph" }, { id: "tasks" }, { id: "home" }, { id: "daily" }, { id: "inbox" }, { id: "capture" }];
  assert.deepEqual(ids(dockItems(items)), ["home", "inbox", "capture", "tasks", "daily", "graph", "agent"]);
});

test("Graph is a fixed dock item before Agent", () => {
  assert.ok(DOCK_ORDER.includes("graph"), "the phone dock has a Graph item");
  assert.ok(DOCK_ORDER.indexOf("graph") < DOCK_ORDER.indexOf("agent"), "Graph sits before Agent");
});

test("a hidden item is dropped; visible defaults to true", () => {
  const items = [{ id: "home" }, { id: "inbox", visible: false }, { id: "tasks", visible: true }, { id: "agent" }];
  assert.deepEqual(ids(dockItems(items)), ["home", "tasks", "agent"]);
});

test("unknown ids go last, in the order given", () => {
  const items = [{ id: "zeta" }, { id: "agent" }, { id: "alpha" }, { id: "home" }];
  assert.deepEqual(ids(dockItems(items)), ["home", "agent", "zeta", "alpha"]);
});

test("the active tab falls back to the first when it is not shown", () => {
  const shown = [{ id: "home" }, { id: "agent" }];
  assert.equal(activeDock(shown, "agent"), "agent");
  assert.equal(activeDock(shown, "tasks"), "home");
  assert.equal(activeDock([], "tasks"), "home");
});
