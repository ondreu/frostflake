import assert from "node:assert/strict";
import * as panelLayout from "../src/panel-layout.ts";
import { test } from "node:test";
import {
  DOCUMENT_ROOM, isCollapsed, LAYOUT_KEY, layoutForStorage, loadSections, readSections, rightColumn, saveSections, shownWidth, WIDTH_DEFAULTS, widthLimits,
  withCollapsed, resolveSections, moveSection, withHidden, isHidden, ALL_SECTIONS, type SectionId,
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
  const changed = withCollapsed(sections, "backlinks", true);
  assert.deepEqual(changed.filter((entry) => entry.id === "outgoing" || entry.id === "backlinks"),
    [{ id: "outgoing", collapsed: false }, { id: "backlinks", hidden: true, collapsed: true }]);
  assert.equal(changed.length, 6, "every section is saved, so the order is explicit");
  assert.equal(isCollapsed(withCollapsed(sections, "info", false), "info"), false);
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

test("widths: normal and peek have their own limits, scaled to the window", () => {
  assert.deepEqual(widthLimits("ctx", 1440), [240, 520]);
  assert.deepEqual(widthLimits("ctx", 1100), [240, 440]);
  assert.deepEqual(widthLimits("peek", 1440), [360, 720]);
  assert.deepEqual(widthLimits("peek", 1280), [360, 640]);
  // A tiny window never inverts the range.
  assert.deepEqual(widthLimits("peek", 500), [360, 360]);
});

test("the widest inspector leaves the document its room, so that it never folds away while it is resized", () => {
  for (const windowWidth of [1060, 1280, 1440, 1920]) for (const left of [64, 180, 270, 380]) for (const kind of ["ctx", "peek"] as const) {
    const [min, max] = widthLimits(kind, windowWidth, left);
    assert.ok(max === min || windowWidth >= left + max + DOCUMENT_ROOM, `${kind} ${max} in ${windowWidth} beside ${left}`);
    assert.equal(shownWidth(kind, 9999, windowWidth, left), windowWidth <= 1050 ? min : max);
  }
});

test("shownWidth clamps the saved width, falls back to the default, and keeps the minimum in a narrow window", () => {
  assert.equal(shownWidth("ctx", undefined, 1440), WIDTH_DEFAULTS.ctx);
  assert.equal(shownWidth("peek", undefined, 1440), WIDTH_DEFAULTS.peek);
  assert.equal(shownWidth("ctx", 900, 1440), 520);
  assert.equal(shownWidth("ctx", 100, 1440), 240);
  assert.equal(shownWidth("peek", 700, 1280), 640);
  assert.equal(shownWidth("ctx", "wide", 1440), 300);
  assert.equal(shownWidth("ctx", 400, 1050), 240);
  assert.equal(shownWidth("peek", 600, 1000), 360);
});

test("the inspector and the AI dock open independently", () => {
  assert.equal(rightColumn(true, false), "inspector");
  assert.equal(rightColumn(true, true), "inspector");
  // Closing the inspector leaves an open AI dock in the whole column.
  assert.equal(rightColumn(false, true), "ai");
  assert.equal(rightColumn(false, false), "rail");
});

const ids = (sections: { id: SectionId }[]) => sections.map((entry) => entry.id).join(",");

test("resolveSections: defaults, then the saved order of what the host provides", () => {
  assert.equal(ids(resolveSections(undefined, ALL_SECTIONS)), "properties,outline,backlinks,outgoing,similar,info");
  assert.equal(resolveSections(undefined, ALL_SECTIONS).find((entry) => entry.id === "info")?.collapsed, true);
  const saved = [{ id: "info" }, { id: "similar", hidden: true }, { id: "backlinks" }, { id: "outline" },
    { id: "properties" }, { id: "outgoing" }] as const;
  assert.equal(ids(resolveSections([...saved], ALL_SECTIONS)), "info,similar,backlinks,outline,properties,outgoing");
  // A host without an embedding index has no Similar; the rest keep their order.
  const noSimilar = ALL_SECTIONS.filter((id) => id !== "similar");
  assert.equal(ids(resolveSections([...saved], noSimilar)), "info,backlinks,outline,properties,outgoing");
  assert.equal(resolveSections([...saved], ALL_SECTIONS).find((entry) => entry.id === "similar")?.hidden, true);
});

test("resolveSections: unknown ids are dropped, missing ids go after their default predecessor", () => {
  const saved = [{ id: "people" }, { id: "info", collapsed: false }, { id: "backlinks" }, { id: "properties" }] as unknown as [];
  // outline follows nothing saved before it except properties (now last); outgoing and similar follow backlinks.
  assert.equal(ids(resolveSections(saved, ALL_SECTIONS)), "info,backlinks,outgoing,similar,properties,outline");
  assert.equal(resolveSections(saved, ALL_SECTIONS)[0]!.collapsed, false);
  // A partial list in default order (one collapse saved) keeps the default order.
  assert.equal(ids(resolveSections([{ id: "backlinks", collapsed: true }], ALL_SECTIONS)),
    "properties,outline,backlinks,outgoing,similar,info");
  assert.equal(ids(resolveSections("junk" as unknown as [], ["info", "outline"])), "outline,info");
});

test("moveSection and withHidden save the full order and keep the other choices", () => {
  const down = moveSection([{ id: "backlinks", collapsed: true }], "properties", 1);
  assert.equal(ids(down), "outline,properties,backlinks,outgoing,similar,info");
  assert.equal(down.find((entry) => entry.id === "backlinks")?.collapsed, true);
  assert.equal(ids(moveSection(down, "outline", -1)), ids(down), "the first section cannot move up");
  assert.equal(ids(moveSection(down, "info", 1)), ids(down), "the last section cannot move down");
  assert.equal(ids(moveSection(down, "info", -1)), "outline,properties,backlinks,outgoing,info,similar");
  const hidden = withHidden(down, "similar", true);
  assert.equal(ids(hidden), ids(down));
  assert.ok(isHidden(hidden, "similar"));
  assert.ok(!isHidden(withHidden(hidden, "similar", false), "similar"));
});

test("hidden sections fetch nothing", () => {
  const { linkRequests } = panelLayout;
  assert.deepEqual(linkRequests([]), { links: true, similar: true });
  assert.deepEqual(linkRequests([{ id: "similar", hidden: true }]), { links: true, similar: false });
  assert.deepEqual(linkRequests([{ id: "backlinks", hidden: true }]), { links: true, similar: true });
  assert.deepEqual(linkRequests([{ id: "backlinks", hidden: true }, { id: "outgoing", hidden: true }]),
    { links: false, similar: true });
});

test("collapsing a section never moves it (full order saved)", () => {
  // Expanding Info first, then toggling Backlinks, used to save [info, backlinks],
  // which put Info above Backlinks.
  const once = withCollapsed([], "info", false);
  const twice = withCollapsed(once, "backlinks", false);
  assert.equal(ids(resolveSections(twice, ALL_SECTIONS)), "properties,outline,backlinks,outgoing,similar,info");
  assert.equal(isCollapsed(twice, "info"), false);
});
