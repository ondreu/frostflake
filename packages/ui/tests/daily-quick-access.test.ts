import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Dana run 10, finding #5: on the Linux desktop the Daily quick access did
// not bring up today's note while a note was open. The shared UI is the same
// on every host, but the Explorer tree makes a second button titled `Daily`
// (the folder row) available there. Name-driven automation (and assistive
// technology) therefore picked the folder instead of the quick access, and
// `selectView` silently dropped a click that arrived while a note load was
// still in flight. Both halves are executed here from the real JSX source,
// against stand-ins for the React state, so the failure is an assertion
// about behaviour, not a missing symbol.
const source = readFileSync(new URL("../src/editor.tsx", import.meta.url), "utf8");
const button = source.match(/<button type="button" className="row daily-open"[\s\S]*?\/>/)?.[0];
assert.ok(button, "the shared shell has a Daily quick-access button");

/** Reads a JSX attribute whose value is a plain string or a `{NAME}`. */
function attribute(tag: string, name: string, bound: Record<string, string>): string | undefined {
  const found = new RegExp(`${name}=(?:"([^"]*)"|\\{([^}]*)\\})`).exec(tag);
  if (!found) return undefined;
  return found[1] ?? bound[found[2]!.trim()] ?? found[2]!.trim();
}

const today = "2026-12-18";
const DAILY = { id: "daily" };
const quickName = attribute(button!, "aria-label", { "DAILY.label": "Daily" })
  ?? [...button!.matchAll(/>([^<>]+)</g)].map((part) => part[1]!.trim()).join("");
const quickTitle = attribute(button!, "title", { "DAILY.label": "Daily" });
const onClickExpr = /onClick=\{([\s\S]*?)\}>/.exec(button!)![1]!.trim();

type State = { active: string; day: string; busy: boolean };

function harness() {
  const state: State = { active: "file:Art projects/New note.md", day: "", busy: true };
  const request = { current: 7 };
  const context: Record<string, unknown> = {
    settingsBridge: { current: {} }, today, DAILY, request, activeTab: { id: state.active },
    setDailyDay: (day: string) => { state.day = day; },
    setOpening: (busy: boolean) => { state.busy = busy; },
    selectView: (tab: typeof DAILY) => { if (!state.busy) state.active = tab.id; },
    selectTab: (tab: typeof DAILY) => { state.active = tab.id; },
  };
  // The fixed handler lives in editor.tsx; run that exact function, not a
  // stand-in. Before the fix the button calls `selectView` directly.
  const openDaily = /function openDaily\(day = today\) \{([\s\S]*?)\n  \}/.exec(source);
  if (openDaily) context.openDaily = vm.runInNewContext(`(function (day = today) {${openDaily[1]}})`, context);
  const stopOpening = /function stopOpening\(\) \{([\s\S]*?)\n  \}/.exec(source);
  context.stopOpening = vm.runInNewContext(`(function () {${stopOpening![1]}})`, context);
  const click = vm.runInNewContext(`(${onClickExpr})`, context) as () => void;
  const controls = [
    { id: "quick", name: quickName, title: quickTitle, click },
    { id: "folder", name: "Daily", title: "Daily", click: () => {} },
  ];
  // The exact lookup used by the run-10 desktop walk.
  const chosen = controls.find((control) => control.title === "Daily" || control.name === "Daily")!;
  return { state, request, chosen };
}

test("Daily quick access is the control named Daily and opens today's note while a note load is pending", () => {
  const { state, request, chosen } = harness();
  assert.equal(chosen.id, "quick",
    "an exact 'Daily' lookup must reach the quick access, not the Explorer folder row");
  chosen.click();
  assert.equal(state.active, "daily", "the Daily view (today's note) must become active");
  assert.equal(state.day, today, "the view must open today, not a previously browsed day");
  assert.equal(state.busy, false, "a stale in-flight open must not keep the view busy");
  assert.equal(request.current, 8, "the in-flight note open must be invalidated so it cannot reopen the old note");

  // Pressing it again is idempotent: one note for today, no tab churn.
  chosen.click();
  assert.equal(state.active, "daily");
  assert.equal(state.day, today);
  assert.equal(request.current, 9);
});
