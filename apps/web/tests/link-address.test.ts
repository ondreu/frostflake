import assert from "node:assert/strict";
import { test } from "node:test";
import { takeLink } from "../src/link-address.ts";

function tab(href: string) {
  const at = { href };
  const history = { replaceState: (_state: unknown, _title: string, url: string) => { at.href = new URL(url, at.href).href; } } as unknown as History;
  return { at, take: () => takeLink({ href: at.href } as Location, history) };
}

test("the secret leaves the address at once", () => {
  const { at, take } = tab("https://notes.example/?mode=private#the-secret");
  assert.deepEqual(take(), { address: "the-secret" });
  assert.equal(at.href, "https://notes.example/?mode=private&link=1");
});

test("a tab that is loaded again knows that there was a link", () => {
  const { take } = tab("https://notes.example/?mode=private#the-secret");
  take();
  assert.deepEqual(take(), { address: "" });
});

test("other addresses are left as they are", () => {
  for (const href of ["https://notes.example/#heading", "https://notes.example/?mode=private", "https://notes.example/?mode=demo#x"]) {
    const { at, take } = tab(href);
    assert.equal(take(), null);
    assert.equal(at.href, href);
  }
});

test("the address is emptied before the app, its worker or its log can see it", async () => {
  const { readFileSync } = await import("node:fs");
  const entry = readFileSync(new URL("../src/entry.ts", import.meta.url), "utf8");
  const take = entry.indexOf("takeLink(location");
  assert.ok(take > 0);
  for (const later of ["import(", "serviceWorker", "fetch(", "console."]) {
    const at = entry.indexOf(later);
    assert.ok(at < 0 || at > take, `${later} comes after it`);
  }
});
