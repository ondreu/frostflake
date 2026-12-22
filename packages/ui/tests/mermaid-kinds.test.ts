import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { addNext, addTo, changeField, clear, connect, readDiagram, removeFrom } from "../src/mermaid-check.ts";
import { KINDS } from "../src/mermaid-kinds.ts";
import { movePart, nestPart, partOf, pictureMap, ruleOf, setField, text, title } from "../src/mermaid-parts.ts";

// The renderer the app uses, so "it draws" means what the person sees.
const { render } = createRequire(new URL("../../../apps/web/package.json", import.meta.url))("pele") as {
  render: (source: string) => { svg: string } };
const unescape = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const draw = async (source: string) => {
  try { return unescape(render(source).svg.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, "")); }
  catch { return null; }
};
const ids = (source: string) => [...new Set([...render(source).svg.matchAll(/data-id="([^"]*)"/g)].map((item) => unescape(item[1])))];

for (const kind of KINDS) {
  test(`${kind.name}: the starting diagram is read whole and its picture leads to its parts`, async () => {
    const doc = readDiagram(kind.template);
    assert.equal(doc.kind?.id, kind.id);
    assert.deepEqual(doc.opaque, []);
    assert.ok(await draw(kind.template) !== null, "it draws");
    const map = pictureMap(doc, ids(kind.template));
    if (kind.id !== "xychart") assert.ok(new Set(map.values()).size >= 2, "parts can be picked on the picture");
  });

  test(`${kind.name}: every field takes ordinary, accented and awkward text`, async () => {
    const doc = readDiagram(kind.template);
    const refused: string[] = [];
    for (const part of doc.parts) {
      for (const field of ruleOf(doc, part.kind)!.fields) {
        const values = field.type === "number" ? ["7"] : field.type === "range" ? ["0.3"] : field.type === "toggle" ? ["yes"]
          : field.type === "choice" ? (field.options ?? []).map(([value]) => value)
            : field.type === "text" && !field.more && !field.hint && field.mode !== "raw" ? ["Příliš žluťoučký kůň", "Tom & \"Jerry\" (2) [x]", "50 % | half", "end"]
              : field.type === "text" && !field.more && !field.hint && /label/.test(field.name) ? ["Příliš žluťoučký kůň", "Is it ready?"] : [];
        for (const value of values) {
          if (text(part.values[field.name]) === value) continue;
          const done = await changeField(doc, part, field.name, value, draw);
          if (!done) { refused.push(`${part.kind}.${field.name} = ${value}`); continue; }
          const next = partOf(readDiagram(done.text), done.focus)!;
          assert.equal(text(next.values[field.name]).trim(), value.trim(), `${part.kind}.${field.name}`);
          // Only the line of that part is different.
          if (part.line >= 0 && field.name !== "id") {
            const [a, b] = [doc.lines, done.text.split("\n")];
            assert.deepEqual(b.filter((_, line) => line !== part.line), a.filter((_, line) => line !== part.line), `${part.kind}.${field.name} = ${value}`);
          }
        }
      }
    }
    assert.deepEqual(refused.filter((item) => !(REFUSED[kind.id] ?? []).some((known) => item.startsWith(known))), []);
  });

  test(`${kind.name}: parts can be added, connected, moved and deleted, and it still draws`, async () => {
    const doc = readDiagram(kind.template);
    for (const rule of kind.rules) {
      if (!rule.add) continue;
      const parents = rule.inside && !rule.inside.includes("") ? doc.parts.filter((part) => rule.inside!.includes(part.kind)) : [null];
      for (const parent of parents) {
        if (rule.add(doc, parent) === null) continue;
        const done = await addTo(doc, rule.kind, { parent }, draw);
        assert.ok(done, `add ${rule.kind}`);
        const next = readDiagram(done.text);
        assert.equal(partOf(next, done.focus)?.kind, rule.kind, `the new ${rule.kind} is found`);
        assert.deepEqual(next.opaque, []);
        for (const line of doc.lines) assert.ok(next.lines.includes(line), `adding ${rule.kind} keeps "${line}"`);
      }
    }
    for (const part of doc.parts) {
      if (part.id && kind.link?.kinds.includes(part.kind)) {
        if (kind.link.next) {
          const next = await addNext(doc, part, draw);
          assert.ok(next, `add after ${part.id}`);
          assert.ok(partOf(readDiagram(next.text), next.focus)?.id, "the new part is found");
        }
        const other = doc.parts.slice(doc.parts.indexOf(part)).find((item) => item !== part && item.id && kind.link!.kinds.includes(item.kind) && item.kind === part.kind);
        if (other) assert.ok(await connect(doc, part.id, other.id!, draw), `connect ${part.id} and ${other.id}`);
      }
      const gone = await removeFrom(doc, part, false, draw);
      if (NEEDED[kind.id]?.includes(part.kind)) { assert.equal(gone, null); continue; }
      assert.ok(gone, `delete ${part.kind} ${title(doc, part)}`);
      if (part.id) assert.ok(!readDiagram(gone.text).parts.some((item) => item.id === part.id && item.kind === part.kind), `${part.id} is gone`);
      for (const by of [-1, 1] as const) {
        const moved = ruleOf(doc, part.kind)!.fixed ? null : movePart(doc, part, by);
        if (!moved) continue;
        assert.deepEqual([...moved.texts[0].split("\n")].sort(), [...doc.lines].sort(), "moving changes only the order");
        assert.equal(title(readDiagram(moved.texts[0]), partOf(readDiagram(moved.texts[0]), moved.focus)!), title(doc, part));
      }
    }
  });
}

/** Text a diagram type has no way to write. The editor says so and keeps what was there. */
const REFUSED: Record<string, string[]>  = { er: ["entity.label = 50 % | half"] };
/** Later lines depend on where these go, so they cannot be deleted first. */
const NEEDED: Record<string, string[]> = { gitgraph: ["checkout"] };

test("nesting an idea moves everything under it", () => {
  const doc = readDiagram("mindmap\n  Root\n    A\n      A1\n    B\n      B1\n");
  const b = doc.parts.find((part) => title(doc, part) === "B")!;
  const inside = nestPart(doc, b, 1)!;
  assert.equal(inside.texts[0], "mindmap\n  Root\n    A\n      A1\n      B\n        B1\n");
  const back = readDiagram(inside.texts[0]);
  assert.equal(nestPart(back, partOf(back, inside.focus)!, -1)!.texts[0], doc.text);
});

test("a part the text only mentions is written out when it gets a name of its own", () => {
  const doc = readDiagram("sequenceDiagram\n  Alice->>Bob: hi\n  Bob-->>Alice: hello\n");
  const bob = doc.parts.find((part) => part.id === "Bob")!;
  assert.equal(bob.line, -1);
  assert.equal(setField(doc, bob, "label", "Robert").texts[0],
    "sequenceDiagram\n  participant Alice\n  participant Bob as Robert\n  Alice->>Bob: hi\n  Bob-->>Alice: hello\n");
});

test("text no rule reads stays, byte for byte, and is listed as text", async () => {
  const source = "sequenceDiagram\n  A->>B: hi\n  links A: {\"x\": \"y\"}\n  %% a comment\n  B->>A: ok\n";
  const doc = readDiagram(source);
  assert.deepEqual(doc.opaque.map((line) => doc.lines[line].trim()), ["links A: {\"x\": \"y\"}"]);
  const message = doc.parts.find((part) => part.kind === "message")!;
  assert.equal((await changeField(doc, message, "label", "hello", draw))!.text, source.replace(": hi", ": hello"));
});

test("clearing an example leaves one thing that draws, in every kind of diagram", async () => {
  for (const kind of KINDS) {
    const doc = readDiagram(`${kind.template}\n`);
    const done = await clear(doc, draw);
    const left = readDiagram(done.text);
    assert.notEqual(await draw(done.text), null, `${kind.id} draws`);
    assert.ok(done.focus && partOf(left, done.focus), `${kind.id}: something is picked`);
    assert.ok(left.parts.length < doc.parts.length || doc.parts.filter((part) => part.line >= 0).length <= 2, `${kind.id}: ${doc.parts.length} -> ${left.parts.length}`);
  }
});

test("a text with several lines in quotes is one text in every type that draws it", async () => {
  const cases = {
    mindmap: 'mindmap\n  root((M))\n    c["`x\n    y`"]\n    d\n', kanban: 'kanban\n  Todo\n    t1["x\n    y"]\n', block: 'block-beta\n  a["x\n    y"] b\n',
    class: 'classDiagram\n  class A["x\n    y"]\n', state: 'stateDiagram-v2\n  state "x\n    y" as s\n  s --> t\n', pie: 'pie\n  "x\n    y" : 3\n  "z" : 2\n',
    c4: 'C4Context\n  Person(a, "x\n    y")\n', architecture: 'architecture-beta\n  service a(server)["x\n    y"]\n', treemap: 'treemap-beta\n"x\n    y": 3\n"z": 2\n',
    venn: 'venn-beta\n  set A["x\n    y"]\n', quadrant: 'quadrantChart\n  "x\n    y": [0.1, 0.2]\n',
  };
  for (const [kind, source] of Object.entries(cases)) {
    const doc = readDiagram(source);
    assert.deepEqual([doc.kind?.id, doc.opaque], [kind, []]);
    const part = doc.parts.find((item) => text(item.values.label ?? item.values.text ?? item.values.id).includes("\n"));
    assert.ok(part, `${kind}: the text is read whole`);
    const field = ruleOf(doc, part.kind)!.fields.find((item) => text(part.values[item.name]).includes("\n"))!;
    const done = await changeField(doc, part, field.name, "x\nnew", draw);
    assert.equal(done?.text, source.replace("x\n    y", "x\nnew"), kind);
  }
});
