// Settings: grouping, search, and the promise that no setting is lost: every
// stored setting keeps a control and every searchable row exists in the UI.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { comboKeys, groupPages, pageFor, searchSettings, SETTING_ENTRIES } from "../src/settings-catalog.ts";

const dir = new URL("../src/", import.meta.url);
const sources = readdirSync(dir).filter((name) => name.endsWith(".tsx"))
  .map((name) => readFileSync(new URL(name, dir), "utf8")).join("\n");
const settings = readFileSync(new URL("settings-store.ts", dir), "utf8");
const page = (id: string) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) });

test("pages land in their group whatever the order an app adds them in", () => {
  const groups = groupPages(["about", "sync", "ai", "editor", "vault", "appearance", "privacy"].map(page));
  assert.deepEqual(groups.map((group) => [group.id, group.pages.map((item) => item.id)]), [
    ["look", ["appearance", "editor"]], ["vault", ["vault", "sync"]], ["privacy", ["ai", "privacy"]], ["app", ["about"]],
  ]);
});

test("a page the catalog does not know is still shown, before About", () => {
  const groups = groupPages(["about", "experimental"].map(page));
  assert.deepEqual(groups.map((group) => group.id), ["other", "app"]);
  assert.equal(groups[0]!.pages[0]!.id, "experimental");
});

test("the old artifact permissions link opens Privacy", () => {
  assert.equal(pageFor("artifact-permissions"), "privacy");
  assert.equal(pageFor("sync"), "sync");
});

test("search finds settings by other words, ignores accents, and skips pages that are not there", () => {
  const pages = ["appearance", "editor", "files"].map(page);
  assert.deepEqual(searchSettings("dark", pages).map((hit) => hit.label), ["Theme"]);
  assert.equal(searchSettings("SPELLING", pages)[0]!.label, "Check spelling");
  assert.equal(searchSettings("exčalidraw", pages)[0]!.page, "files");
  assert.deepEqual(searchSettings("backup", pages), []);
  assert.deepEqual(searchSettings("  ", pages), []);
  assert.equal(searchSettings("editor", pages)[0]!.row, false, "the page itself comes first");
});

test("a row this app does not have is not found", () => {
  const rebuild = (without: string[]) => searchSettings("rebuild", [{ ...page("search"), without }]).map((hit) => hit.label);
  assert.deepEqual(rebuild([]), ["Saved for search"]);
  assert.deepEqual(rebuild(["Saved for search"]), []);
  const closed = (own: string[]) => searchSettings("background", [{ ...page("sync"), with: own }]).map((hit) => hit.label);
  assert.deepEqual(closed([]), [], "only a phone's app syncs while it is closed");
  assert.deepEqual(closed(["Sync while the app is closed"]), ["Sync while the app is closed"]);
});

test("every searchable setting names a row that exists", () => {
  const rows = new Set([...sources.matchAll(/t\("[^"]+", "([^"]+)"\)/g)].map((match) => match[1]));
  for (const entry of SETTING_ENTRIES) assert.ok(rows.has(entry.label), `no row titled ${entry.label}`);
});

test("every stored setting has a control", () => {
  const block = /export type Settings = \{([\s\S]*?)\n\};/.exec(settings)![1]!;
  const keys = [...block.matchAll(/^  (\w+): /gm)].map((match) => match[1]!);
  assert.ok(keys.length >= 32, `read ${keys.length} settings`);
  // From before a vault had its own rules: its rule cards start with these.
  const starts = ["inboxProcessing", "inboxFolder", "dailyFolder", "dailyFormat"];
  for (const key of keys.filter((name) => !starts.includes(name))) assert.match(sources, new RegExp(`update\\(\\{[^}]*\\b${key}\\b`), `nothing changes ${key}`);
});

test("saved settings keep their storage key and win over defaults", () => {
  assert.match(settings, /const KEY = "pkm-settings";/);
  assert.match(settings, /`pkm-line-mode:\$\{vaultKey\}`/);
  assert.match(settings, /\{ \.\.\.base, \.\.\.preferences/);
});

test("shortcut keys follow the platform", () => {
  assert.deepEqual(comboKeys("Mod Shift X", false), ["Ctrl", "Shift", "X"]);
  assert.deepEqual(comboKeys("Mod K", true), ["⌘", "K"]);
});
