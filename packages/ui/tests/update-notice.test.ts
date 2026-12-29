// The notice itself, on the few parts of a page it touches.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setUpdateHost, type UpdateView } from "../src/app-update.ts";
import { watchUpdateNotice } from "../src/update-notice.ts";

class Node {
  children: Node[] = []; dataset: Record<string, string> = {}; textContent = ""; className = ""; type = ""; disabled = false; inert = false;
  parent: Node | null = null; pressed: (() => void) | null = null;
  tag: string;
  constructor(tag = "") { this.tag = tag; }
  append(...nodes: Node[]) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this); this.parent = null; }
  setAttribute() {}
  addEventListener(_: string, press: () => void) { this.pressed = press; }
  all(): Node[] { return [this, ...this.children.flatMap((node) => node.all())]; }
}

test("a restart that did not happen says why, in the notice it was asked from", async () => {
  const body = new Node("body"), kept = new Map<string, string>();
  Object.assign(globalThis, {
    document: { body, removeEventListener() {}, documentElement: new Node(), activeElement: null, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], createElement: (tag: string) => new Node(tag) },
    window: new EventTarget(),
    sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
  });
  let view = { way: "itself", version: "0.1.1", phase: "idle", ready: { version: "0.1.2", notes: "" }, trouble: null } as unknown as UpdateView;
  const watching: (() => void)[] = [];
  const say = (change: Partial<UpdateView>) => { view = { ...view, ...change }; for (const changed of watching) changed(); };
  setUpdateHost({
    view: () => view, watch: (changed) => { watching.push(changed); return () => {}; }, look: async () => {},
    async restart() { say({ phase: "restarting" }); say({ phase: "idle", trouble: "disk_full" }); },
  });
  watchUpdateNotice();
  const text = () => body.children.map((banner) => banner.children[0].textContent).join("|");
  const button = (name: string) => body.all().find((node) => node.tag === "button" && node.textContent === name)!;
  assert.equal(text(), "Update ready");
  button("Restart").pressed!();
  assert.equal(text(), "Saving everything…");
  while (text() === "Saving everything…") await new Promise((next) => setTimeout(next, 20));
  assert.match(text(), /not enough space/);
  assert.equal(button("Restart").disabled, false, "it can be tried again");
  button("Later").pressed!();
  // The full disk is still worth a word of its own.
  assert.match(text(), /not enough space/);
  button("Close").pressed!();
  assert.equal(body.children.length, 0);
});
