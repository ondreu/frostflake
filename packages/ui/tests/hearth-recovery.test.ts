import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearHearthRecovery, loadHearthRecovery, planDefaultRestore, saveHearthRecovery,
} from "../src/hearth-recovery.ts";
import { EMPTY_HEARTH } from "../src/hearth-grid.ts";
import type { HearthCard } from "../src/hearth-types.ts";

function card(id: string, title: string, extra: Record<string, unknown> = {}): HearthCard {
  return { id, title, phoneOrder: 0, grid: { wide: { x: 0, y: 0, w: 6, h: 4 } }, ...extra };
}

function withStorage(run: () => void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } });
  try { run(); } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

test("planDefaultRestore previews every change and keeps custom cards recoverable", () => {
  const custom = card("custom-1", "My board", { profile: "preact-htm" });
  const old = { ...EMPTY_HEARTH, scrollable: true, cards: [custom, card("tasks", "Tasks", { template: "tasks" })] };
  const next = { ...EMPTY_HEARTH, cards: [card("start-1", "Tasks", { template: "tasks" })] };
  const plan = planDefaultRestore(old, next, new Map([["custom-1", "<p>custom source</p>"], ["tasks", "<p>starter</p>"]]));
  assert.deepEqual(plan.removed.map((entry) => entry.id), ["custom-1", "tasks"]);
  assert.equal(plan.removed[0].recoverable, true);
  assert.equal(plan.removed[0].source, "<p>custom source</p>");
  assert.equal(plan.removed[0].card, custom);
  assert.equal(plan.removed[1].recoverable, true, "templates keep their source too");
  assert.equal(plan.added.map((entry) => entry.id).join(","), "start-1");
  assert.equal(plan.keepsScrollable, false);
});

test("a confirmed restore stores a recovery snapshot that restores nothing less than every custom card", () => {
  withStorage(() => {
    const custom = card("custom-1", "My board", { profile: "preact-htm" });
    const other = card("custom-2", "Second");
    const previous = { ...EMPTY_HEARTH, scrollable: true, cards: [custom, other] };
    const sources = new Map([["custom-1", "<p>one</p>"], ["custom-2", "<p>two</p>"]]);
    const saved = saveHearthRecovery("vault-a", previous, sources, 42);
    assert.ok(saved, "recovery snapshot must be stored");
    assert.equal(saved.id, "42");
    assert.equal(saved.cards.length, 2);
    const loaded = loadHearthRecovery("vault-a");
    assert.ok(loaded);
    assert.equal(loaded!.id, "42");
    assert.deepEqual(loaded!.cards.map((entry) => entry.card.id), ["custom-1", "custom-2"]);
    assert.deepEqual(loaded!.cards.map((entry) => entry.source), ["<p>one</p>", "<p>two</p>"]);
    assert.equal(loaded!.cards[0].card.profile, "preact-htm");
    assert.equal(loaded!.scrollable, true);
    assert.equal(loadHearthRecovery("vault-b"), null, "recovery is scoped to its vault");
    clearHearthRecovery("vault-a", "42");
    assert.equal(loadHearthRecovery("vault-a"), null);
  });
});

test("recovery refuses malformed snapshots and oversized sources instead of losing them silently", () => {
  withStorage(() => {
    const previous = { ...EMPTY_HEARTH, cards: [card("big", "Big")] };
    const saved = saveHearthRecovery("vault-c", previous, new Map([["big", "x".repeat(2 * 1024 * 1024 + 1)]]), 7);
    assert.equal(saved, null, "an over-limit source cannot be parked in the recovery copy");
    localStorage.setItem("frostflake-hearth-recovery:v1:vault-c", "{\"id\":\"x\"}");
    assert.equal(loadHearthRecovery("vault-c"), null);
  });
});
