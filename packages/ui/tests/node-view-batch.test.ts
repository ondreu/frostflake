import assert from "node:assert/strict";
import { test } from "node:test";
import { batchNodeViews, nodeViewList } from "../src/node-view-batch.ts";

const portal = (children: unknown) => children as never;
const view = (name: string) => ({ reactElement: name, element: null as never });

test("many node views added at once are one redraw, and each is there", async () => {
  const list = nodeViewList(portal);
  let redraws = 0;
  const stop = list.subscribe(() => { redraws += 1; });
  for (let index = 0; index < 1000; index += 1) list.setRenderer(`v${index}`, view(`link ${index}`));
  await Promise.resolve();
  assert.equal(redraws, 1);
  assert.equal(Object.keys(list.getSnapshot()).length, 1000);
  list.setRenderer("v3", view("changed"));
  list.removeRenderer("v4");
  assert.equal(list.getSnapshot().v3, "changed");
  assert.equal("v4" in list.getSnapshot(), false);
  stop();
});

test("what is shown keeps its identity until something changes", () => {
  const list = nodeViewList(portal);
  list.setRenderer("a", view("a"));
  const shown = list.getSnapshot();
  assert.equal(list.getSnapshot(), shown);
  list.removeRenderer("missing");
  assert.equal(list.getSnapshot(), shown);
  list.setRenderer("b", view("b"));
  assert.notEqual(list.getSnapshot(), shown);
  assert.deepEqual(Object.keys(shown), ["a"]);
});

test("an editor holds this list while it is mounted", () => {
  const editor: { contentComponent?: unknown } = {};
  batchNodeViews(editor, portal);
  assert.equal(editor.contentComponent, null);
  editor.contentComponent = { anything: true };
  assert.equal(typeof (editor.contentComponent as { setRenderer: unknown }).setRenderer, "function");
  editor.contentComponent = null;
  assert.equal(editor.contentComponent, null);
});
