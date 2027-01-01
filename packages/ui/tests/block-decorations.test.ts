import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The editor's own packages are the web app's.
const web = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
registerHooks({ resolve: (name, context, next) => name.startsWith("@tiptap/pm/") ? next(new URL(`file://${web.resolve(name).replace(/\.cjs$/, ".js")}`).href, context) : next(name, context) });
const { Schema } = await import("@tiptap/pm/model");
const { EditorState } = await import("@tiptap/pm/state");
const { readSpaces, rereadSpaces } = await import("../src/block-decorations.ts");

const schema = new Schema({ nodes: {
  doc: { content: "block+" }, text: {},
  textUnit: { group: "block", content: "text*", attrs: { kind: { default: "paragraph" } } },
  atomUnit: { group: "block", atom: true, attrs: { kind: { default: "table" } } },
} });
const block = (kind: string) => ["table", "task", "math_block"].includes(kind) ? schema.nodes.atomUnit.create({ kind }) : schema.nodes.textUnit.create({ kind }, schema.text("words"));
const KINDS = ["paragraph", "list_item", "heading", "table", "task", "math_block"];
const shown = (set: ReturnType<typeof readSpaces>) => set.find().map(({ from, to, spec }) => [from, to, spec.space]).sort((a, b) => a[0] - b[0]);

test("the spaces after any edit are those the whole note would be given", () => {
  let seed = 7;
  const random = (below: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return Math.floor(seed / 2 ** 31 * below); };
  let state = EditorState.create({ doc: schema.nodes.doc.create(null, Array.from({ length: 40 }, () => block(KINDS[random(6)]!))) });
  let set = readSpaces(state.doc);
  for (let step = 0; step < 600; step += 1) {
    const at = random(state.doc.childCount), tr = state.tr;
    let pos = 0;
    for (let index = 0; index < at; index += 1) pos += state.doc.child(index).nodeSize;
    const node = state.doc.child(at), what = random(4);
    if (what === 0) tr.insert(pos, block(KINDS[random(6)]!));
    else if (what === 1 && state.doc.childCount > 5) tr.delete(pos, pos + node.nodeSize);
    else if (what === 2) tr.replaceWith(pos, pos + node.nodeSize, block(KINDS[random(6)]!));
    else if (node.isTextblock) tr.insertText("x", pos + 1);
    state = state.apply(tr);
    set = rereadSpaces(set, tr);
    assert.deepEqual(shown(set), shown(readSpaces(state.doc)), `step ${step}`);
  }
});

test("a letter does not go through all spaces for each block", () => {
  const time = (blocks: number) => {
    const doc = schema.nodes.doc.create(null, Array.from({ length: blocks }, (_, at) => block(at % 2 ? "list_item" : "paragraph")));
    const state = EditorState.create({ doc }), tr = state.tr.insertText("x", 1);
    const set = rereadSpaces(readSpaces(doc), tr);
    let asked = 0;
    // What is asked of the set is counted, as times vary.
    const local = (set as unknown as { local: unknown[] }).local;
    (set as unknown as { local: unknown[] }).local = new Proxy(local, { get: (list, key) => { if (/^\d+$/.test(String(key))) asked += 1; return Reflect.get(list, key); } });
    tr.doc.forEach((node, offset) => { set.forChild(offset, node); });
    return asked;
  };
  assert.equal(time(400), 0);
});
