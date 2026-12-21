import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { headersForPath, parseCaddyHeaders } from "../web_sw_manifest_headers.mjs";

test("the Caddyfile headers mark only the signed-out page with Clear-Site-Data", async () => {
  const rules = parseCaddyHeaders(await readFile(new URL("../../deploy/web/Caddyfile", import.meta.url), "utf8"));
  const signedOut = headersForPath(rules, "/signed-out.html", "text/html");
  assert.equal(signedOut["clear-site-data"], '"cache", "cookies", "storage"');
  for (const pathname of ["/index.html", "/sw-manifest.json", "/assets/index.js", "/signed-out.html.bak"]) {
    const headers = headersForPath(rules, pathname, "text/html");
    assert.equal(headers["clear-site-data"], undefined, `${pathname} must not inherit Clear-Site-Data`);
  }
  assert.equal(headersForPath(rules, "/signed-out.html", "text/html")["cache-control"], "no-store");
});
