import assert from "node:assert/strict";
import { test } from "node:test";
import * as menu from "../src/context-menu-model.ts";

const caps: menu.TabMenuCaps = { hasRename: true, hasTrash: true, hasReveal: true, othersCount: 2, rightCount: 1 };

test("slice 2: a document tab offers the conventional actions and the shortcuts the app handles", () => {
  assert.equal(typeof menu.tabMenuItems, "function", "tabs share the menu model with Explorer");
  const items = menu.tabMenuItems("document", caps);
  const ids = items.map((item) => item.id);
  for (const id of ["close", "closeOthers", "closeToRight", "copyPath", "reveal", "rename", "delete"]) {
    assert.ok(ids.includes(id), `missing tab menu action ${id}: ${ids.join(",")}`);
  }
  assert.equal(items.find((item) => item.id === "rename")!.shortcut, undefined, "F2 renames in the Explorer, not on a tab");
  assert.equal(items.find((item) => item.id === "close")!.shortcut, undefined,
    "the app does not handle Ctrl+W and Delete closes a focused tab, so Close has no key");
  assert.equal(items.find((item) => item.id === "delete")!.shortcut, undefined,
    "Delete on a tab closes it; only the Explorer row's Trash advertises Delete");
  assert.equal(ids.includes("pin"), false, "tabs have no pin action, so it is not shown");
});

test("slice 2: view tabs only show actions that apply to a view", () => {
  const ids = menu.tabMenuItems("view", caps).map((item) => item.id);
  assert.deepEqual(ids, ["close", "closeOthers", "closeToRight"]);
});

test("slice 2: a tab offers no file action that would fail", () => {
  const ids = menu.tabMenuItems("document", { ...caps, hasRename: false, hasTrash: false, hasReveal: false }).map((item) => item.id);
  assert.deepEqual(ids, ["close", "closeOthers", "closeToRight", "copyPath"]);
});

test("slice 2: a link's menu fits where the link leads", () => {
  assert.deepEqual(menu.linkMenuItems("internal", true).map((item) => item.id), ["openLink", "openLinkBeside", "copyLink"]);
  assert.deepEqual(menu.linkMenuItems("internal", false).map((item) => item.id), ["openLink", "copyLink"]);
  assert.deepEqual(menu.linkMenuItems("external", true).map((item) => item.label), ["Open in browser", "Copy address"]);
  assert.deepEqual(menu.linkMenuItems("external", true, true).map((item) => item.id), ["openLink", "copyLink", "editLink"]);
});

test("a tab's menu shares a note only where a link can be made", () => {
  const ids = (hasShare: boolean) => menu.tabMenuItems("document", { ...caps, hasShare }).map((item) => item.id);
  assert.ok(ids(true).includes("share"));
  assert.ok(!ids(false).includes("share"));
});
