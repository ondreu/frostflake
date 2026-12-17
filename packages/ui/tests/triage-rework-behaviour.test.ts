import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { test } from "node:test";
import type { NoteHost } from "../src/host.ts";
import { createArtifactBridge } from "../src/artifact-bridge.ts";
import * as copy from "../src/display-copy.ts";

// Import the real shared UI modules; the Vite-only `?raw` imports are resolved
// to file contents by the fixture loader. No source string is re-implemented.
register(new URL("./fixtures/raw-loader.mjs", import.meta.url), import.meta.url);
const { getHearthTemplate } = await import("../src/hearth-templates.ts");

const read = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing start marker ${start}`);
  const to = text.indexOf(end, from);
  assert.ok(to > from, `missing end marker ${end}`);
  return text.slice(from, to);
};

/** A tiny DOM sufficient to run a Hearth card's own shipped script. */
class CardNode {
  tag: string;
  attrs: Record<string, string> = {};
  children: CardNode[] = [];
  handlers = new Map<string, (() => unknown)[]>();
  value = "";
  private text = "";
  constructor(tag: string) { this.tag = tag; }
  setAttribute(name: string, value: string) { this.attrs[name] = String(value); }
  appendChild(child: CardNode) { this.children.push(child); return child; }
  addEventListener(type: string, handler: () => unknown) {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }
  get textContent() { return this.text || this.children.map((child) => child.textContent).join(""); }
  set textContent(value: string) { this.text = String(value); this.children = []; }
  get innerText() { return this.textContent; }
  async fire(type: string) { for (const handler of this.handlers.get(type) ?? []) await handler(); }
}

function mountCard(source: string) {
  const byId = new Map<string, CardNode>();
  for (const match of source.matchAll(/<([a-z]+)\b([^>]*)>/gi)) {
    const id = /\bid="([^"]+)"/.exec(match[2])?.[1];
    if (id) byId.set(id, new CardNode(match[1]));
  }
  const document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new CardNode(tag),
  };
  return { byId, document };
}

function runCard(source: string, frostflake: unknown) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(source)?.[1];
  assert.ok(script, "the shipped card must contain an executable script");
  const mounted = mountCard(source);
  new Function("document", "frostflake", script)(mounted.document, frostflake);
  return mounted;
}

/** Compute the cascade for one element from the production stylesheet. */
type CascadeElement = { tag: string; classes: string[]; ancestors: { tag: string; classes: string[] }[] };
function cssRules(css: string) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => {
    const props: Record<string, string> = {};
    for (const declaration of match[2].split(";")) {
      const colon = declaration.indexOf(":");
      if (colon > 0) props[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
    return { selector: match[1].trim().replace(/\s+/g, " "), props };
  });
}
function matchSelector(selector: string, element: CascadeElement): number {
  const chain = [...element.ancestors, { tag: element.tag, classes: element.classes }];
  const tokens = selector.split(" ").filter(Boolean);
  let index = chain.length - 1;
  let score = 0;
  for (let position = tokens.length - 1; position >= 0; position -= 1) {
    const token = tokens[position];
    const target = chain[index];
    if (!target) return 0;
    const cls = [...token.matchAll(/\.([-\w]+)/g)].map((match) => match[1]);
    const tag = token.replace(/\.[-\w]+/g, "");
    if (!cls.every((name) => target.classes.includes(name))) return 0;
    if (tag && tag !== target.tag) return 0;
    score += cls.length * 100 + (tag ? 1 : 0);
    index -= 1;
  }
  return score;
}
function computedStyle(css: string, element: CascadeElement): Record<string, string> {
  const result: Record<string, string> = {};
  const matched = cssRules(css)
    .map((rule) => rule.selector.split(",").map((part) => ({ score: matchSelector(part.trim(), element), props: rule.props })))
    .flat()
    .filter((entry) => entry.score > 0)
    .sort((a, b) => a.score - b.score);
  for (const entry of matched) Object.assign(result, entry.props);
  return result;
}

function bridgeOptions(host: Partial<NoteHost>, extra: Record<string, unknown> = {}) {
  return {
    host: host as NoteHost, artifactId: "card", contentHash: "hash", vaultKey: "vault",
    canWrite: () => true, hasPermission: () => true, approveAction: async () => true, ...extra,
  };
}

test("R6-3 (behavioural): a non-permission capture error stays visible in the card status", async () => {
  const template = getHearthTemplate("quick-capture");
  assert.ok(template, "quick-capture must be a shipped template");
  const mounted = runCard(template!.source, {
    action: {
      captureInbox: async () => { throw new Error("The vault is read-only."); },
      openNote: async () => {},
    },
  });
  const input = mounted.byId.get("capture-text")!;
  assert.ok(input, "the card must have a capture field");
  input.value = "Remember the bins";
  await mounted.byId.get("capture")!.fire("click");
  assert.equal(mounted.byId.get("status")!.textContent, "The vault is read-only.",
    "the status must show the host's message after a non-permission failure");
});

test("R6-3 (behavioural): a permission denial still says nothing was saved", async () => {
  const template = getHearthTemplate("quick-capture");
  const mounted = runCard(template!.source, {
    action: {
      captureInbox: async () => { throw new Error("Permission denied."); },
      openNote: async () => {},
    },
  });
  mounted.byId.get("capture-text")!.value = "Remember the bins";
  await mounted.byId.get("capture")!.fire("click");
  assert.equal(mounted.byId.get("status")!.textContent, "Not allowed — nothing was saved.");
});

test("R6-2 (behavioural): two identical captures on the same day both create a note", async () => {
  const paths: string[] = [];
  const host: Partial<NoteHost> = {
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    createNote: async ({ title, folder }) => {
      const path = `${folder}/${title}.md`;
      if (paths.includes(path)) throw new Error(`${path} is already in this vault.`);
      paths.push(path);
      return { path, revision: "r1" };
    },
    readNote: async (path) => ({ path, source: "Remember the bins\n", revision: "r1" }),
    planPropertyEdit: async () => null,
  };
  const bridge = createArtifactBridge(bridgeOptions(host, { today: () => "2026-12-17" }));
  const capture = () => bridge.dispatch(
    { type: "action", name: "capture-inbox", args: { text: "Remember the bins" } },
    { trustedGesture: true },
  );
  const first = await capture();
  const second = await capture();
  assert.equal(first.ok, true, "first capture must succeed");
  assert.equal(second.ok, true, "a second identical capture must not clash with the first");
  assert.equal(paths.length, 2);
  assert.notEqual(paths[0], paths[1], "the two notes need distinct paths");
});

test("R5-16 (behavioural): the Recovery words label is not the four-column word grid", () => {
  const sync = read("sync-setup.tsx");
  const wordsField = /<label className="([^"]*)">\s*\{t\("sync\.restore\.words"/.exec(sync);
  assert.ok(wordsField, "the Recovery words field must carry a scoped marker");
  const labelClass = wordsField![1];
  const css = read("ui.css");
  const formAncestor = { tag: "form", classes: ["sync-setup", "restore-kit"] };
  const labelStyle = computedStyle(css, { tag: "label", classes: [labelClass], ancestors: [formAncestor] });
  const wordStyle = computedStyle(css, { tag: "ol", classes: ["kit-words"], ancestors: [{ tag: "section", classes: ["sync-setup"] }] });
  assert.match(wordStyle["grid-template-columns"] ?? "", /repeat\(4/, "the word grid itself must stay four columns");
  assert.notEqual(labelStyle["grid-template-columns"], wordStyle["grid-template-columns"],
    `the label computed grid (${labelStyle["grid-template-columns"]}) must not inherit the word grid (${wordStyle["grid-template-columns"]})`);
  assert.notEqual(labelClass, "kit-words", "the label must not claim the word-grid class");
  const textareaStyle = computedStyle(css, {
    tag: "textarea", classes: [], ancestors: [formAncestor, { tag: "label", classes: [labelClass] }],
  });
  assert.equal(textareaStyle.width, "100%", "the words textarea must fill the form");
});

test("R5-8 (behavioural): the on-demand folder form can target an existing folder", () => {
  const explorer = read("explorer.tsx");
  const form = between(explorer, '<form className="explorer-new-folder"', "</form>");
  assert.match(form, /<select/, "the on-demand form must offer a parent chooser, without a permanent row");
  assert.match(form, /folderParentChoices\(/, "the chooser must use the real folder list");
  assert.equal(typeof copy.folderParentChoices, "function", "the folder list helper must be real code");
  if (typeof copy.folderParentChoices !== "function") return;
  const choices = copy.folderParentChoices(["", "Projects", "Projects/Archive"]);
  assert.deepEqual(choices, ["", "Projects", "Projects/Archive"]);
  const plan = copy.planNewFolder(choices[1], "Ideas", []);
  assert.deepEqual(plan, { folder: "Projects/Ideas", note: "Projects/Ideas/New note.md" });
});

test("R5-15 (behavioural): the Explorer trash notice is one plain Undo control", () => {
  const label = copy.explorerDeleteNotice((_key, fallback) => fallback);
  assert.doesNotMatch(label.toLowerCase(), /moved to trash/, "the global status says it once already");
  assert.equal(label, "Undo", "the notice control carries only the action word");
});
