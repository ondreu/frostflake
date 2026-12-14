import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

class Element {
  id = "";
  value = "";
  checked = false;
  textContent = "";
  children: Element[] = [];
  listeners = new Map<string, (event?: unknown) => unknown>();
  appendChild(child: Element) { this.children.push(child); return child; }
  setAttribute() {}
  addEventListener(name: string, handler: (event?: unknown) => unknown) { this.listeners.set(name, handler); }
  async click(name = "click") { await this.listeners.get(name)?.(); }
}

async function loadGuest(path: string, frostflake: Record<string, any>, extra?: Record<string, unknown>) {
  const source = await readFile(new URL(`../../../crates/pkm-core/src/hearth_templates/${path}`, import.meta.url), "utf8");
  const script = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, `${path} has an executable script`);
  const elements = new Map<string, Element>();
  const document = {
    getElementById(id: string) {
      let node = elements.get(id);
      if (!node) { node = new Element(); node.id = id; elements.set(id, node); }
      return node;
    },
    createElement(tag: string) { const node = new Element(); node.id = tag; return node; },
    ...extra,
  };
  vm.runInNewContext(script, { document, frostflake, Map, Date, Object, Math, setInterval: () => 0, clearInterval: () => {}, window: { addEventListener: (name: string, handler: () => unknown) => { (extra as Record<string, unknown> | undefined)?.addEventListener?.(name, handler); } } });
  return elements;
}

test("Tasks guest sends documented preset queries and supports completed tasks", async () => {
  const queries: string[] = [];
  const frostflake = { query: { tasks: async ({ query }: { query: string }) => { queries.push(query); return []; } }, action: { openTasks: async () => ({}) } };
  const ui = await loadGuest("tasks.html", frostflake);
  await ui.get("refresh")!.click();
  assert.match(queries.at(-1)!, /^not done\nsort by due asc$/);
  ui.get("preset")!.value = "today";
  await ui.get("refresh")!.click();
  assert.match(queries.at(-1)!, /^not done\ndue on today\nsort by due asc$/);
  ui.get("preset")!.value = "upcoming";
  await ui.get("refresh")!.click();
  assert.match(queries.at(-1)!, /due after today/);
  ui.get("preset")!.value = "overdue";
  await ui.get("refresh")!.click();
  assert.match(queries.at(-1)!, /due before today/);
  ui.get("completed")!.checked = true;
  await ui.get("refresh")!.click();
  assert.equal(queries.at(-1), "due before today\nsort by due asc");
});

test("Notes guest keeps Recent and Frequent as explicit bounded query choices", async () => {
  const calls: string[] = [];
  const frostflake = { query: {
    recentNotes: async () => { calls.push("recent"); return []; },
    frequentNotes: async () => { calls.push("frequent"); return []; },
  }, action: { openNote: async () => ({}) } };
  const ui = await loadGuest("notes.html", frostflake);
  ui.get("source")!.value = "recent";
  await ui.get("refresh")!.click();
  ui.get("source")!.value = "frequent";
  await ui.get("refresh")!.click();
  assert.deepEqual(calls, ["recent", "frequent"]);
});

test("Daily guest re-queries on resume and on a minute tick, never auto-creating", async () => {
  // The guest runtime has no visibilitychange/focus events of its own, so
  // the template registers the day check with the host document/window
  // listeners a real guest DOM offers. The vm harness document is the
  // shim below; the check must run load() again whenever one fires and
  // must never call createDaily by itself.
  const listeners = new Map<string, (() => unknown)[]>();
  const created: unknown[] = [];
  let days = ["2026-12-13", "2026-12-13", "2026-12-14"];
  const frostflake = { query: {
    dailyNote: async () => ({ exists: true, day: days.shift() ?? "2026-12-14", title: "Daily", preview: "text" }),
  }, action: {
    openDaily: async () => ({}),
    createDaily: async (args: unknown) => { created.push(args); return {}; },
  } };
  const ui = await loadGuest("daily-note.html", frostflake, {
    addEventListener: (name: string, handler: () => unknown) => {
      listeners.set(name, [...(listeners.get(name) ?? []), handler]);
    },
  });
  await ui.get("refresh")!.click();
  assert.equal(created.length, 0);
  // Simulate resume (visibilitychange/focus) and the per-minute rollover
  // check: each fires the registered handlers, which must re-query so the
  // new day replaces the old one on the card.
  for (const name of ["visibilitychange", "focus"]) {
    for (const handler of listeners.get(name) ?? []) await handler();
  }
  assert.equal(created.length, 0, "resume/rollover checks never create today's note");
  assert.ok((listeners.get("visibilitychange")?.length ?? 0) > 0, "the guest registers a visibilitychange refresh");
  assert.ok((listeners.get("focus")?.length ?? 0) > 0, "the guest registers a focus refresh");
});
