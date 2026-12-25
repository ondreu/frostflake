import assert from "node:assert/strict";
import { test } from "node:test";
import { focusLater } from "../src/focus-later.ts";

/** A page with only a focus, and frames that come when told. */
function page() {
  const frames: (() => void)[] = [];
  const body = { name: "body" };
  const page = { body, activeElement: body as object | null };
  const element = (name: string) => ({ name, focus() { page.activeElement = this; } }) as unknown as HTMLElement;
  Object.assign(globalThis, { document: page, requestAnimationFrame: (run: () => void) => frames.push(run) });
  return { page, body, element, frame: () => { for (const run of frames.splice(0)) run(); } };
}

test("the focus goes on when the pressed control stays or leaves the page", () => {
  for (const stays of [true, false]) {
    const { page: here, body, element, frame } = page();
    const pressed = element("close"), next = element("next");
    here.activeElement = pressed;
    focusLater(() => next);
    if (!stays) here.activeElement = body;
    frame();
    assert.equal(here.activeElement, next);
  }
});

test("a late frame leaves the focus with what the user opened meanwhile", () => {
  const { page: here, element, frame } = page();
  const menu = element("menu");
  here.activeElement = element("close");
  focusLater(() => element("next"));
  menu.focus();
  frame();
  assert.equal(here.activeElement, menu);
});

test("a field that closes as it loses the focus does not take it back", () => {
  const { page: here, element, frame } = page();
  const other = element("other");
  // During a blur the page has no focused element.
  focusLater(() => element("title"));
  other.focus();
  frame();
  assert.equal(here.activeElement, other);
});
