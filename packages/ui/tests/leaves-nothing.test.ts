import assert from "node:assert/strict";
import { test } from "node:test";
import { hasSettings, keepsSettings } from "../src/settings-store.ts";
import { saveEditors, savesOnLeave } from "../src/leave-safely.ts";

test("a browser without settings is known, and reading them makes none", () => {
  const items = new Map<string, string>();
  const store = { getItem: (key: string) => items.get(key) ?? null };
  assert.equal(hasSettings(() => store), false);
  assert.equal(items.size, 0);
  assert.equal(hasSettings(() => ({ getItem: () => "{}" })), true);
  assert.equal(hasSettings(() => { throw new Error("blocked"); }), false, "a browser that keeps nothing has none");
});

test("every open editor hands over its words, twice, and a failure is told", async () => {
  let blurred = 0, saved = 0;
  const page = { activeElement: { blur: () => { blurred += 1; } } } as unknown as Document;
  const off = savesOnLeave(async () => { saved += 1; });
  assert.equal(await saveEditors(page), true);
  assert.deepEqual([blurred, saved], [1, 2]);
  const broken = savesOnLeave(async () => { throw new Error("no"); });
  assert.equal(await saveEditors(page), false);
  broken(); off();
});

test("only the welcome screen of an unused browser writes no settings", () => {
  const unused = () => ({ getItem: () => null }), used = () => ({ getItem: () => "{}" });
  assert.equal(keepsSettings(undefined, {}, unused), false);
  assert.equal(keepsSettings(undefined, {}, used), true);
  assert.equal(keepsSettings("vault", {}, unused), true);
  assert.equal(keepsSettings(undefined, { loadRemote: false }, unused), true, "a session's own rule, such as no remote content, counts everywhere in its tab");
});
