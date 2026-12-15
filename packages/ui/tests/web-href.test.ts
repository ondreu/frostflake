// #14: only http(s) links open outside the app; other schemes are refused.
import assert from "node:assert/strict";
import test from "node:test";
import { webHref } from "../src/units.ts";

test("web addresses are normalised for opening", () => {
  assert.equal(webHref("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(webHref("http://example.com"), "http://example.com/");
});

test("other schemes, relative links and credentials are refused", () => {
  for (const href of ["javascript:alert(1)", "data:text/plain,x", "file:///etc/passwd", "mailto:a@b.c",
    "tauri://localhost", "ipc://localhost", "/note", "example.com", "https://user:pw@example.com"]) {
    assert.equal(webHref(href), null, href);
  }
});
