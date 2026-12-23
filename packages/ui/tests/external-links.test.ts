import assert from "node:assert/strict";
import { test } from "node:test";
import { openLinksWith } from "../src/external-links.ts";

function click(href: string | null, over: object = {}) {
  const opened: string[] = [];
  let listen: (event: unknown) => void = () => {};
  openLinksWith({ addEventListener: (_: string, listener: never) => { listen = listener; } } as never, async (address) => { opened.push(address); });
  let prevented = false;
  const link = href === null ? null : { getAttribute: () => href };
  listen({ defaultPrevented: false, button: 0, target: { closest: () => link }, preventDefault: () => { prevented = true; }, ...over });
  return { opened, prevented };
}

test("a web link goes to the system's browser", () => {
  assert.deepEqual(click("https://github.com/ondreu/frostflake"), { opened: ["https://github.com/ondreu/frostflake"], prevented: true });
});

test("links the app handles, and addresses that are not on the web, are left alone", () => {
  assert.deepEqual(click("https://example.com", { defaultPrevented: true }).opened, []);
  for (const href of ["#note", "javascript:alert(1)", "file:///etc/passwd", null]) assert.deepEqual(click(href), { opened: [], prevented: false }, String(href));
  assert.deepEqual(click("https://example.com", { button: 2 }).opened, []);
});
