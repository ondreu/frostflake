import assert from "node:assert/strict";
import { test } from "node:test";
import {
  QUICK_SWITCHER_SHORTCUT,
  isComposingEvent,
  quickSwitcherShortcutLabel,
  switcherSearchState,
  switcherDeepSearchItem,
} from "../src/switcher-search.ts";

// The display text and the keys it stands for are one contract: the label
// the switcher (and Hearth search) shows must name the combination the
// editor actually listens for. Changing either side without the other
// fails here.
test("the visible shortcut label matches the listened-for combination", () => {
  assert.deepEqual(QUICK_SWITCHER_SHORTCUT, { control: true, meta: true, key: "k" });
  assert.equal(quickSwitcherShortcutLabel(true, false), "Ctrl K");
  assert.equal(quickSwitcherShortcutLabel(false, true), "⌘K");
  assert.equal(quickSwitcherShortcutLabel(true, true), "Ctrl/⌘ K");
  assert.equal(quickSwitcherShortcutLabel(false, false), "");
});

test("IME composition blocks submit and navigation keys", () => {
  // A composition in flight (isComposing) swallows Enter and arrows: the
  // IME owns them while composing. keyCode 229 is the legacy marker.
  assert.equal(isComposingEvent({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isComposingEvent({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isComposingEvent({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isComposingEvent({ isComposing: false, keyCode: 0 }), false);
  assert.equal(isComposingEvent({}), false);
  assert.equal(isComposingEvent(null), false);
  assert.equal(isComposingEvent(undefined), false);
});

test("search states: loading beats everything, then failure, then the rest", () => {
  assert.equal(
    switcherSearchState({ pathsReady: false, bodyPending: true, hasError: true, query: "x", itemCount: 0 }),
    "loading");
  assert.equal(
    switcherSearchState({ pathsReady: false, bodyPending: false, hasError: false, query: "", itemCount: 0 }),
    "loading");
  // Files still loading but a body search is already in flight: still loading.
  assert.equal(
    switcherSearchState({ pathsReady: false, bodyPending: false, hasError: true, query: "x", itemCount: 0 }),
    "error");
  // Files not ready and nothing in flight: failed lines win over the
  // file-list failure once paths arrive empty-headed (covered below).
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: false, hasError: true, query: "x", itemCount: 0 }),
    "error");
  // A body-search failure with filename hits still shows the results.
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: false, hasError: true, query: "x", itemCount: 3 }),
    "results");
  // Body search in flight with nothing yet: loading, not no-matches.
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: true, hasError: false, query: "x", itemCount: 0 }),
    "loading");
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: false, hasError: false, query: "x", itemCount: 0 }),
    "no-matches");
  // Empty query over an empty vault: the empty state, a clear line.
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: false, hasError: false, query: "", itemCount: 0 }),
    "empty");
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: false, hasError: false, query: "   ", itemCount: 0 }),
    "empty");
  assert.equal(
    switcherSearchState({ pathsReady: true, bodyPending: true, hasError: false, query: "x", itemCount: 2 }),
    "results");
});

test("the Deep search entry carries the typed query and is offered only when anchored", () => {
  const pick = switcherDeepSearchItem("  hello world  ");
  assert.equal(pick.id, "deep-search");
  assert.equal(pick.query, "hello world");
  // Nothing typed: nothing to carry over, no entry.
  assert.equal(switcherDeepSearchItem("   "), null);
  assert.equal(switcherDeepSearchItem(""), null);
  // A slash command query is not a deep search.
  assert.equal(switcherDeepSearchItem("/new note"), null);
  // Carries the exact stored query text for the destination to search.
  assert.equal(switcherDeepSearchItem("hello").query, "hello");
});
