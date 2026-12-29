// New versions: the words and the choices the page makes, and the save before
// a restart. The real update is tried in scripts/desktop_update.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeLines, older, startUpdate, updateText, type UpdateHost, type UpdateTrouble, type UpdateView } from "../src/app-update.ts";
import { holdsLeave, readyToLeave, savesOnLeave } from "../src/leave-safely.ts";
import { noticeOf } from "../src/update-notice.ts";

const VIEW: UpdateView = {
  way: "itself", version: "0.1.10", channel: "nightly", automatic: true, phase: "idle",
  ready: null, coming: null, percent: null, newest: null, trouble: null, changes: null,
};
const view = (change: Partial<UpdateView> = {}) => ({ ...VIEW, ...change });
const NEXT = { version: "0.1.11", notes: "" };
const host = (now: UpdateView, restart = async () => {}): UpdateHost => ({ view: () => now, watch: () => () => {}, look: async () => {}, restart });

/** What `readyToLeave` needs of a page. */
const page = (fields: unknown[] = []) => ({ activeElement: null, documentElement: { inert: false }, querySelectorAll: () => fields }) as unknown as Document;

test("versions are compared as numbers", () => {
  assert.ok(older("0.1.9", "0.1.12"));
  assert.ok(!older("0.1.12", "0.1.9"));
  assert.ok(!older("0.1.9", "0.1.9"));
  assert.ok(older("0.9.500", "0.10.1"));
});

test("the notice shows once for a version, and only for what the person should know", () => {
  assert.equal(noticeOf(host(view()), []), null);
  assert.equal(noticeOf(host(view({ phase: "downloading", coming: "0.1.11" })), []), null);
  assert.deepEqual(noticeOf(host(view({ ready: NEXT })), []), { id: "ready 0.1.11", text: "Update ready", start: true });
  assert.equal(noticeOf(host(view({ ready: NEXT })), ["ready 0.1.11"]), null);
  assert.equal(noticeOf(host(view({ ready: { ...NEXT, version: "0.1.12" } })), ["ready 0.1.11"])?.id, "ready 0.1.12");
  for (const quiet of ["unreachable", "nothing", "interrupted", "failed"] as UpdateTrouble[]) assert.equal(noticeOf(host(view({ trouble: quiet })), []), null, quiet);
  for (const told of ["no_access", "disk_full", "signature"] as UpdateTrouble[]) assert.equal(noticeOf(host(view({ trouble: told })), [])?.start, false, told);
});

test("Settings says where the updates of each app come from", () => {
  assert.match(updateText(view({ way: "deb" })), /newer \.deb/);
  assert.match(updateText(view({ way: "flatpak" })), /newer \.flatpak/);
  assert.match(updateText(view({ way: "store" })), /store/);
  assert.match(updateText(view({ newest: "0.1.10" })), /newest version/);
  assert.match(updateText(view({ newest: "0.1.4" })), /older than yours.*keep yours/);
  assert.match(updateText(view({ way: "system", ready: NEXT })), /installer/);
  assert.match(updateText(view({ trouble: "signature", ready: NEXT })), /nothing was changed/);
  assert.deepEqual(changeLines("- Tables sort by date (#321)\n\n* Two\n"), ["Tables sort by date", "Two"]);
});

test("everything open is saved before the restart, also what a save leaves behind", async () => {
  const done: string[] = [];
  const one = savesOnLeave(async () => { await new Promise((next) => setTimeout(next, 20)); done.push("note"); });
  const two = savesOnLeave(() => { done.push("drawing"); });
  let asked = 0;
  const window = new EventTarget();
  // An editor that needs a moment more, as a real one does.
  window.addEventListener("beforeunload", (event) => { if (asked++ < 2) event.preventDefault(); });
  try {
    assert.equal(await readyToLeave(page(), window), null);
    assert.deepEqual(done.sort(), ["drawing", "note"]);
    assert.ok(asked >= 4, "the page was quiet twice in a row");
  } finally { one(); two(); }
});

test("a save that fails, an import or an answer being written stops the restart", async () => {
  const failing = savesOnLeave(async () => { throw new Error("disk full"); });
  assert.match(await readyToLeave(page(), new EventTarget()) ?? "", /not saved yet/);
  failing();
  let reason: string | null = "An import is running.";
  const release = holdsLeave(() => reason);
  assert.equal(await readyToLeave(page(), new EventTarget()), "An import is running.");
  reason = null;
  assert.equal(await readyToLeave(page(), new EventTarget()), null);
  release();
});

test("nothing can be typed between the save and the restart, and the page comes back when it fails", async () => {
  const shown = page(), root = shown.documentElement;
  let during = false, checks = 0;
  const ready = async () => { checks += 1; return null; };
  const failed = host(view({ trouble: "busy" }), async () => { during = root.inert; });
  assert.match(await startUpdate(failed, shown, ready), /still writing files/);
  assert.equal(during, true);
  assert.equal(root.inert, false);
  assert.equal(checks, 2);
  let restarted = false;
  const refused = host(view(), async () => { restarted = true; });
  assert.equal(await startUpdate(refused, shown, async () => "An import is running."), "An import is running.");
  assert.equal(restarted, false);
});
