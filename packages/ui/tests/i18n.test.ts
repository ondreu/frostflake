import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogueKeys, getLocale, hasKey, registerLocale, setLocale, t } from "../src/i18n.ts";

test("English defaults render unchanged, with parameters filled", () => {
  assert.equal(t("shell.settings"), "Settings");
  assert.equal(t("shell.context.show", { title: "context" }), "Show context");
  assert.equal(t("welcome.deleteConfirm", { name: "Work" }),
    "Delete Work and all its notes from this app? This cannot be undone.");
});

test("a registered locale overrides, and missing keys fall back to English", () => {
  registerLocale("xx-test", { "shell.settings": "XX Settings" });
  const previous = getLocale();
  setLocale("xx-test");
  try {
    assert.equal(t("shell.settings"), "XX Settings");
    assert.equal(t("shell.theme.dark"), "Dark theme");
    assert.equal(t("shell.context.close", { title: "context" }), "Close context");
  } finally {
    setLocale(previous);
  }
});

test("unknown placeholders are left as written, known values are not recursive", () => {
  assert.equal(t("shell.context.show"), "Show {title}");
  assert.equal(t("shell.context.show", { title: "{title}" }), "Show {title}");
});

test("every catalogue key has non-empty English copy and no duplicate-shaped gaps", () => {
  const keys = catalogueKeys();
  assert.ok(keys.length > 100);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) assert.ok(t(key).length > 0, key);
  assert.equal(hasKey("shell.settings"), true);
  assert.equal(hasKey("no.such.key"), false);
});
