import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isCollapsed, LAYOUT_KEY, layoutForStorage, loadSections, readSections, saveSections, withCollapsed,
} from "../src/panel-layout.ts";

function memory(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    items,
  };
}

test("readSections keeps known ids once and drops anything else", () => {
  assert.deepEqual(readSections([
    { id: "backlinks", collapsed: true },
    { id: "nope" },
    { id: "backlinks", collapsed: false },
    { id: "info", hidden: "yes", collapsed: false },
    null, "outgoing", { id: 3 },
  ]), [{ id: "backlinks", collapsed: true }, { id: "info", collapsed: false }]);
  assert.deepEqual(readSections({ id: "info" }), []);
  assert.deepEqual(readSections(undefined), []);
});

test("collapse falls back to the default: Info collapsed, the rest open", () => {
  assert.equal(isCollapsed([], "info"), true);
  assert.equal(isCollapsed([], "backlinks"), false);
  assert.equal(isCollapsed([{ id: "info", collapsed: false }], "info"), false);
});

test("withCollapsed changes one section and keeps the order", () => {
  const sections = [{ id: "outgoing" as const }, { id: "backlinks" as const, hidden: true }];
  assert.deepEqual(withCollapsed(sections, "backlinks", true),
    [{ id: "outgoing" }, { id: "backlinks", hidden: true, collapsed: true }]);
  assert.deepEqual(withCollapsed(sections, "info", false),
    [{ id: "outgoing" }, { id: "backlinks", hidden: true }, { id: "info", collapsed: false }]);
});

test("saveSections keeps the shell's other layout fields", () => {
  const store = memory({ [LAYOUT_KEY]: JSON.stringify({ side: 250, ctx: 320, context: true }) });
  saveSections(store, [{ id: "backlinks", collapsed: true }]);
  assert.deepEqual(JSON.parse(store.items.get(LAYOUT_KEY)!),
    { side: 250, ctx: 320, context: true, sections: [{ id: "backlinks", collapsed: true }] });
  assert.deepEqual(loadSections(store), [{ id: "backlinks", collapsed: true }]);
});

test("unreadable or unavailable storage loads no sections and does not throw", () => {
  assert.deepEqual(loadSections(memory({ [LAYOUT_KEY]: "{not json" })), []);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.deepEqual(loadSections(broken), []);
  assert.doesNotThrow(() => saveSections(broken, [{ id: "info", collapsed: false }]));
});

test("the shell's save does not overwrite a section choice with its stale copy", () => {
  // The shell loaded `sections` at start; a section was toggled since.
  const stale = { side: 270, ctx: 300, context: true, sections: [{ id: "backlinks", collapsed: false }] };
  const stored = JSON.stringify({ ...stale, sections: [{ id: "backlinks", collapsed: true }] });
  assert.deepEqual(JSON.parse(layoutForStorage({ ...stale, ctx: 340 }, stored)),
    { side: 270, ctx: 340, context: true, sections: [{ id: "backlinks", collapsed: true }] });
  assert.deepEqual(JSON.parse(layoutForStorage({ side: 1, sections: [] }, null)), { side: 1 });
});
