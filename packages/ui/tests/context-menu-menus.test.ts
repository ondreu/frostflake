import assert from "node:assert/strict";
import { test } from "node:test";
import * as menu from "../src/context-menu-model.ts";

const caps: any = {
  canWrite: true, hasRename: true, hasTrash: true, hasPin: false,
  isFirst: false, isLast: false, othersCount: 2, rightCount: 1,
};

test("slice 2: a document tab offers the conventional actions and the shortcuts the app handles", () => {
  assert.equal(typeof menu.tabMenuItems, "function", "tabs share the menu model with Explorer");
  const items = menu.tabMenuItems("document", caps);
  const ids = items.map((item: any) => item.id);
  for (const id of ["close", "closeOthers", "closeToRight", "copyPath", "reveal", "rename", "delete"]) {
    assert.ok(ids.includes(id), `missing tab menu action ${id}: ${ids.join(",")}`);
  }
  assert.equal(items.find((item: any) => item.id === "rename").shortcut, "F2", "Explorer rename is F2");
  assert.equal(items.find((item: any) => item.id === "close").shortcut, undefined,
    "the app does not handle Ctrl+W and Delete closes a focused tab, so Close has no key");
  assert.equal(items.find((item: any) => item.id === "delete").shortcut, undefined,
    "Delete on a tab closes it; only the Explorer row's Trash advertises Delete");
  assert.equal(ids.includes("pin"), false, "tabs have no pin action, so it is not shown");
});

test("slice 2: view tabs only show actions that apply to a view", () => {
  const ids = menu.tabMenuItems("view", caps).map((item: any) => item.id);
  assert.deepEqual(ids, ["close", "closeOthers", "closeToRight"]);
});

test("slice 2: a read-only vault disables tab writes with a visible reason", () => {
  const items = menu.tabMenuItems("document", { ...caps, canWrite: false });
  for (const id of ["rename", "delete"]) {
    const item = items.find((entry: any) => entry.id === id);
    assert.equal(item.disabled, true, `${id} is disabled when read-only`);
    assert.ok(item.hint && item.hint.length > 0, `${id} explains why it is disabled`);
  }
});

test("slice 2: a link under the pointer gets the editing menu", () => {
  assert.equal(typeof menu.linkMenuItems, "function", "links share the menu model");
  const ids = menu.linkMenuItems().map((item: any) => item.id);
  assert.deepEqual(ids, ["openLink", "openLinkBeside", "copyLink"]);
});