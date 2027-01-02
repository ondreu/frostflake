import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SYNC_FORM,
  SYNC_CONFIG_PATH,
  formatSyncConfig,
  parseHidden, formatHidden, parseSyncConfig,
  withForm,
} from "../src/sync-config.ts";

test("a missing config shows the defaults and is created on the first change", () => {
  assert.equal(SYNC_CONFIG_PATH, ".frostflake/sync.json");
  const empty = parseSyncConfig(null);
  assert.deepEqual(empty.form, DEFAULT_SYNC_FORM);
  assert.equal(formatSyncConfig(empty), "{}\n", "unchanged defaults need no file");
  assert.equal(
    formatSyncConfig(withForm(empty, { sync_trash: false })),
    '{\n  "sync_trash": false\n}\n',
  );
});

test("unknown keys survive and defaults explicit in the file stay explicit", () => {
  const original = '{\n  "sync_trash": true,\n  "future": {"a": 1},\n  "exclude": []\n}\n';
  const parsed = parseSyncConfig(original);
  assert.deepEqual(parsed.form, DEFAULT_SYNC_FORM);
  assert.deepEqual([...parsed.present].sort(), ["exclude", "sync_trash"]);
  assert.deepEqual(parsed.others, { future: { a: 1 } });
  assert.equal(
    formatSyncConfig(withForm(parsed, { sync_trash: false })),
    '{\n  "future": {\n    "a": 1\n  },\n  "sync_trash": false,\n  "exclude": []\n}\n',
  );
});

test("only keys that differ from a default are added, in a stable order", () => {
  const parsed = parseSyncConfig('{"sync_obsidian": true}\n');
  assert.deepEqual([...parsed.present], ["sync_obsidian"]);
  assert.equal(formatSyncConfig(parsed), '{\n  "sync_obsidian": true\n}\n');
  const next = withForm(parsed, { sync_obsidian_plugins: false, include: ["Notes/keep.md"] });
  assert.equal(
    formatSyncConfig(next),
    '{\n  "sync_obsidian": true,\n  "sync_obsidian_plugins": false,\n  "include": [\n    "Notes/keep.md"\n  ]\n}\n',
  );
});

test("bad values fall back to defaults without losing unknown keys", () => {
  const parsed = parseSyncConfig('{"sync_trash": "no", "exclude": [1, "*.tmp"], "other": 7}');
  assert.deepEqual(parsed.form, { ...DEFAULT_SYNC_FORM, exclude: ["*.tmp"] });
  assert.equal(
    formatSyncConfig(parsed),
    '{\n  "other": 7,\n  "sync_trash": true,\n  "exclude": [\n    "*.tmp"\n  ]\n}\n',
  );
  assert.deepEqual(parseSyncConfig("{oops").form, DEFAULT_SYNC_FORM);
  assert.deepEqual(parseSyncConfig("[]").form, DEFAULT_SYNC_FORM);
});

test("what is not wanted on this device is kept apart from the rule of the vault", () => {
  assert.deepEqual(parseHidden('{"hide":["Medical/","#medical",5]}'), ["Medical/", "#medical"]);
  for (const nothing of [null, "", "{oops", "[]", '{"hide":"x"}']) assert.deepEqual(parseHidden(nothing), [], String(nothing));
  assert.equal(formatHidden('{"later":1,"hide":["a"]}', ["#b"]), '{\n  "later": 1,\n  "hide": [\n    "#b"\n  ]\n}\n');
  // What it said about files taken out of the folder is not known any more.
  for (const lost of ["{oops", null, "[]"]) assert.deepEqual(JSON.parse(formatHidden(lost, [])), { away: true, hide: [] });
  assert.deepEqual(JSON.parse(formatHidden('{"away":true,"hide":["a"]}', [])), { away: true, hide: [] });
});
