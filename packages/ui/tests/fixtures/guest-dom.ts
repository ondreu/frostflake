import assert from "node:assert/strict";
import vm from "node:vm";

/** Enough of a document to run a card's own shipped script in Node. */
export class GuestNode {
  parent: GuestNode | null = null;
  tag: string; attrs: Record<string, string> = {}; childNodes: GuestNode[] = [];
  handlers = new Map<string, (() => unknown)[]>(); value = ""; #text = "";
  constructor(tag: string) { this.tag = tag; }
  setAttribute(name: string, value: string) { this.attrs[name] = String(value); if (name === "value") this.value = String(value); }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  removeAttribute(name: string) { delete this.attrs[name]; }
  appendChild(child: GuestNode) { child.remove(); child.parent = this; this.childNodes.push(child); return child; }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter((child) => child !== this); this.parent = null; }
  replaceChild(child: GuestNode, old: GuestNode) { child.parent = this; old.parent = null; this.childNodes = this.childNodes.map((node) => node === old ? child : node); return old; }
  addEventListener(type: string, handler: () => unknown) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]); }
  get textContent(): string { return this.#text || this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value: string) { this.#text = String(value); this.childNodes = []; }
  get hidden() { return "hidden" in this.attrs; }
  async fire(type = "click") { for (const handler of this.handlers.get(type) ?? []) await handler(); await settle(); }
  all(test: (node: GuestNode) => boolean): GuestNode[] {
    return this.childNodes.flatMap((child) => [...(test(child) ? [child] : []), ...child.all(test)]);
  }
  part(name: string) { return this.all((node) => node.attrs["data-ui"] === name); }
}
export const settle = async () => { for (let turn = 0; turn < 12; turn++) await new Promise((done) => setImmediate(done)); };

/** Runs a card and returns its elements by id, plus `refresh`, the host's only standing event. */
export async function runCard(source: string, frostflake: Record<string, any>, now?: string | (() => string)) {
  const script = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join("\n");
  assert.ok(script, "the card has an executable script");
  const ids = new Map<string, GuestNode>(), document = new GuestNode("document");
  for (const [, tag, attributes] of source.matchAll(/<([a-z]+)\b([^>]*\bid="[^>]*)>/g)) {
    const node = new GuestNode(tag);
    for (const [, name, value] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.setAttribute(name, value ?? "");
    ids.set(node.attrs.id, node);
  }
  const timers: { run: () => unknown; delay: number; cleared?: boolean }[] = [];
  class Clock extends Date { constructor(...args: [number]) { if (args.length) super(...args); else super(typeof now === "function" ? now() : now ?? "2026-12-22T09:00:00"); }
    static now() { return new Clock(...([] as unknown as [number])).getTime(); } }
  vm.runInNewContext(script, {
    document: Object.assign(document, { getElementById: (id: string) => ids.get(id) ?? null, createElement: (tag: string) => new GuestNode(tag) }),
    frostflake: { host: { canWrite: async () => true }, query: {}, action: {}, ...frostflake }, Date: Clock,
    setTimeout: (run: () => unknown, delay: number) => { timers.push({ run, delay }); return timers.length; }, clearTimeout: (id: number) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
  });
  await settle();
  /** Lets the one waiting timer run, as after its delay. */
  const tick = async () => { const waiting = timers.filter((timer) => !timer.cleared); assert.equal(waiting.length, 1, "one timer waits"); waiting[0].cleared = true; await waiting[0].run(); await settle(); return waiting[0].delay; };
  const waiting = () => timers.filter((timer) => !timer.cleared).length;
  return { tick, waiting, get: (id: string) => { const node = ids.get(id); assert.ok(node, `the card has #${id}`); return node; }, refresh: () => document.fire("refresh"),
    hide: (hidden: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, value: hidden }); return document.fire("visibilitychange"); } };
}
