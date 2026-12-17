import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import vm from "node:vm";

// Vite's `?raw` imports are resolved so the node suite can exercise the real
// shipped card sources instead of a copy of the strings.
register(new URL("./fixtures/raw-loader.mjs", import.meta.url), import.meta.url);
const templates = await import("../src/hearth-templates.ts");

const seedFile = (name: string) =>
  readFileSync(new URL(`../../../crates/pkm-core/src/hearth_templates/${name}`, import.meta.url), "utf8");

type Element = {
  value: string; textContent: string; listeners: Map<string, (event?: unknown) => unknown>;
  setAttribute(name: string, value: string): void;
  appendChild(child: Element): Element;
  addEventListener(name: string, handler: (event?: unknown) => unknown): void;
  click(): Promise<unknown>;
};

function runGuest(source: string, frostflake: Record<string, unknown>) {
  const script = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "the template has an executable script");
  const elements = new Map<string, Element>();
  const document = {
    getElementById(id: string) {
      let node = elements.get(id);
      if (!node) {
        node = {
          id: "", value: "", textContent: "", listeners: new Map(),
          setAttribute() {}, appendChild(child: Element) { return child; },
          addEventListener(name: string, handler: (event?: unknown) => unknown) { this.listeners.set(name, handler); },
          async click() { await this.listeners.get("click")?.(); },
        } as Element;
        elements.set(id, node);
      }
      return node;
    },
    createElement(tag: string) {
      return { id: tag, value: "", textContent: "", listeners: new Map(), setAttribute() {},
        appendChild(child: Element) { return child; }, addEventListener() {}, async click() {} } as Element;
    },
  };
  vm.runInNewContext(script, { document, frostflake, Map, Object, Math, Date, JSON,
    setInterval: () => 0, clearInterval: () => {}, window: { addEventListener: () => {} } });
  return elements;
}

test("run8 #1 (RED): a freshly seeded raw Notes template is trusted and renders the Show label", () => {
  const seed = seedFile("notes.html");
  // On main this is false: the seed is the raw Rust include, while the trusted
  // source is the rewritten copy, so the card never autoruns and the watchdog
  // stops it after 5 s.
  assert.equal(templates.isTrustedHearthTemplate("notes", seed), true,
    "a brand-new vault's raw seed must be recognized as the current template");
  const current = templates.normalizeHearthTemplateSource("notes", seed);
  assert.match(current, /<label for="source">Show<\/label>/, "one title, with a Show control label");
  assert.doesNotMatch(current, /<label for="source">Notes<\/label>/, "the select must not repeat the title");
  const main = current.match(/<main>([\s\S]*?)<\/main>/)?.[1] ?? "";
  assert.equal((main.match(/>Notes</g) ?? []).length, 1, "only the card heading says Notes");
});

test("run8 #1 (RED): a stale raw Quick capture seed waits for allowance, not Saving", async () => {
  const seed = seedFile("quick-capture.html");
  assert.equal(templates.isTrustedHearthTemplate("quick-capture", seed), true,
    "an existing vault's raw seed must recover without a manual edit");
  const normalized = templates.normalizeHearthTemplateSource("quick-capture", seed);
  assert.match(normalized, /Waiting for you to allow this…/, "the waiting copy must reach the rendered source");
  assert.doesNotMatch(normalized, /status\.textContent = "Saving…"/, "Saving… must not show while the prompt is open");

  let grant: (value: { warning?: string }) => void = () => {};
  const pending = new Promise<{ warning?: string }>((resolve) => { grant = resolve; });
  const frostflake = { action: { captureInbox: async () => pending } };
  const ui = runGuest(normalized, frostflake);
  ui.get("capture-text")!.value = "Run 8 capture test";
  const clicked = ui.get("capture")!.click();
  assert.equal(ui.get("status")!.textContent, "Waiting for you to allow this…",
    "the card says it is waiting while the Allow dialog is open");
  grant({});
  await clicked;
  assert.equal(ui.get("status")!.textContent, "Saved to Inbox.", "it resumes after the grant");
});

test("run8 #1 (RED): upgrading a stored seed preserves its NDJSON state records byte for byte", () => {
  const seed = seedFile("notes.html");
  const record = '{"id":"pin-1","ts":"2026-12-17T10:00:00Z","d":"v","v":true}';
  const stored = seed.replace('data-frostflake-state="ndjson">\n</script>',
    `data-frostflake-state="ndjson">\n${record}\n</script>`);
  assert.notEqual(stored, seed, "fixture actually has a state body");
  const upgraded = templates.normalizeHearthTemplateSource("notes", stored);
  assert.ok(upgraded.includes(record), "state records must survive the in-memory upgrade");
  assert.equal(templates.hearthSourceWithoutState(upgraded),
    templates.hearthSourceWithoutState(templates.getHearthTemplate("notes")!.source),
    "the code and markup must become the current trusted source");
});

test("run8 #1 (RED): a genuinely edited card is still untrusted", () => {
  const edited = seedFile("notes.html").replace("Load notes", "Load my notes");
  assert.equal(templates.isTrustedHearthTemplate("notes", edited), false,
    "an edited card must not inherit the seed's trust");
  assert.equal(templates.normalizeHearthTemplateSource("notes", edited), edited,
    "an edited card's source must not be rewritten");
});

test("run8 #2 (RED): the Trash view does not repeat the header status in the body", async () => {
  const mod = await import("../src/editor-status.ts").catch(() => null);
  assert.ok(mod, "the body-status predicate must exist");
  assert.equal(mod.showBodyStatus({ noteShown: false, attachmentShown: false, baseShown: false,
    overlayShown: false, trashShown: true }), false,
    "Trash keeps only the single document-header status node");
  assert.equal(mod.showBodyStatus({ noteShown: false, attachmentShown: false, baseShown: false,
    overlayShown: false, trashShown: false }), true,
    "the plain empty workspace still shows one body status");
  assert.equal(mod.showBodyStatus({ noteShown: true, attachmentShown: false, baseShown: false,
    overlayShown: false, trashShown: false }), false);
});
