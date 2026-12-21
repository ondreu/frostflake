import assert from "node:assert/strict";
import test from "node:test";
import { readDiagram } from "../src/mermaid-check.ts";
import { removeFlow, setFlowField } from "../src/mermaid-flow.ts";
import { rename, type Doc } from "../src/mermaid-parts.ts";

const box = (doc: Doc, id: string) => doc.parts.find((part) => part.id === id)!;
const arrow = (doc: Doc, from: string, to: string, nth = 0) => doc.parts.filter((part) => part.values.from === from && part.values.to === to)[nth];
const shape = (doc: Doc) => ({
  boxes: Object.fromEntries(doc.parts.filter((part) => part.kind === "box").map((part) => [part.id, part.values.label])),
  arrows: doc.parts.filter((part) => part.kind === "arrow").map((part) => `${part.values.from}${part.values.line === "dotted" ? "." : "-"}${part.values.label || ""}>${part.values.to}`),
});

test("every way to write boxes and arrows is read", () => {
  const doc = readDiagram("graph LR;\n  A-->B-->C; B-.->|maybe|D\n  A & E[\"x [y]\"] -- some text --> F{{hex}} & G[/lean/]\n  G == thick ==> H((o)):::big\n  H --x I@{ shape: cyl, label: \"Data\" }\n  I <--> J~~~K\n  e1@--> A\n");
  assert.deepEqual(doc.opaque.map((line) => doc.lines[line].trim()), ["e1@--> A"]);
  assert.deepEqual(shape(doc), {
    boxes: { A: "A", B: "B", C: "C", D: "D", E: "x [y]", F: "hex", G: "lean", H: "o", I: "Data", J: "J", K: "K" },
    arrows: ["A->B", "B->C", "B.maybe>D", "A-some text>F", "A-some text>G", "E-some text>F", "E-some text>G", "G-thick>H", "H->I", "I->J", "J->K"],
  });
  assert.equal(box(doc, "I").values.shape, "cylinder");
});

test("a text changes in place, wherever the box is on the line", () => {
  const source = "flowchart TD\n  A[One] --> B{Two} & C([Three]):::x -->|ok| D\n";
  const doc = readDiagram(source);
  assert.equal(setFlowField(doc, box(doc, "C"), "label", "Tři").texts[0], source.replace("Three", "Tři"));
  assert.equal(setFlowField(doc, box(doc, "D"), "label", "Four").texts[0], source.replace("| D", "| D[Four]"));
  assert.equal(setFlowField(doc, box(doc, "B"), "shape", "circle").texts[0], source.replace("{Two}", "((Two))"));
  assert.equal(rename(doc, box(doc, "D"), "end-1").texts[0], source.replace("| D", "| end-1"));
});

test("deleting an arrow keeps its boxes and the styles of the others", () => {
  const doc = readDiagram("flowchart LR\n  A[One] --> B[Two] --> C[Three]\n  C --> A\n  linkStyle 0,2 stroke:red\n  linkStyle 1 stroke:blue\n");
  assert.equal(removeFlow(doc, arrow(doc, "A", "B")).texts[0],
    "flowchart LR\n  A[One]\n  B[Two] --> C[Three]\n  C --> A\n  linkStyle 1 stroke:red\n  linkStyle 0 stroke:blue\n");
  const twice = readDiagram("flowchart LR\n  A --> B\n  A -.->|x| B\n");
  assert.equal(removeFlow(twice, arrow(twice, "A", "B", 1)).texts[0], "flowchart LR\n  A --> B\n");
  assert.equal(removeFlow(twice, arrow(twice, "A", "B", 0)).texts[0], "flowchart LR\n  A -.->|x| B\n");
});

test("deleting a box takes its arrows and styles, and nothing else", () => {
  const doc = readDiagram("flowchart LR\n  A[One] --> B[Two] --> C[Three]\n  style B fill:#eee\n  class A,B big\n  %% B stays in a comment\n");
  assert.equal(removeFlow(doc, box(doc, "B")).texts[0],
    "flowchart LR\n  A[One]\n  C[Three]\n  class A big\n  %% B stays in a comment\n");
});

test("a box moves into a group and out again with its arrows", () => {
  const doc = readDiagram("flowchart LR\n  A[One] --> B[Two]\n  subgraph g1[Team]\n    C[Three] --> D[Four]\n  end\n  linkStyle 1 stroke:red\n");
  const into = readDiagram(setFlowField(doc, box(doc, "B"), "group", "g1").texts[0]);
  assert.equal(box(into, "B").parent, box(into, "g1").key);
  assert.deepEqual(shape(into), shape(doc));
  const out = readDiagram(setFlowField(doc, box(doc, "C"), "group", "").texts[0]);
  assert.equal(box(out, "C").parent, null);
  assert.equal(box(out, "D").parent, box(out, "g1").key);
  assert.deepEqual(shape(out), shape(doc));
  assert.match(out.text, /linkStyle 1 stroke:red/);
});

test("removing a frame keeps its boxes; removing the group takes them", () => {
  const doc = readDiagram("flowchart LR\n  A --> g1\n  subgraph g1[Team]\n    C[Three] --> D\n  end\n  D --> A\n");
  assert.equal(removeFlow(doc, box(doc, "g1"), true).texts[0], "flowchart LR\n    C[Three] --> D\n  D --> A\n");
  assert.deepEqual(shape(readDiagram(removeFlow(doc, box(doc, "g1")).texts[0])), { boxes: { A: "A" }, arrows: [] });
});

test("an arrow gets another end, on its own line", () => {
  const doc = readDiagram("flowchart LR\n  A[One] --> B[Two] --> C\n  linkStyle 1 stroke:red\n");
  const next = readDiagram(setFlowField(doc, arrow(doc, "A", "B"), "to", "C").texts[0]);
  assert.deepEqual(shape(next), { boxes: { A: "One", B: "Two", C: "C" }, arrows: ["A->C", "B->C"] });
  assert.match(next.text, /linkStyle 1 stroke:red/);
});

test("a group with only a title gets a name of its own when the title changes", () => {
  const doc = readDiagram("flowchart LR\n  subgraph Our team\n    A --> B\n  end\n");
  const group = doc.parts.find((part) => part.kind === "group")!;
  const next = readDiagram(setFlowField(doc, group, "label", "Their team").texts[0]);
  assert.equal(next.parts.find((part) => part.kind === "group")!.values.label, "Their team");
});

test("deleting an arrow leaves no second mention of a box that has a line in its group", () => {
  const source = "flowchart LR\n  subgraph g[Home]\n    a[Order]\n  end\n  a --> b[Pack]\n";
  const doc = readDiagram(source);
  assert.equal(removeFlow(doc, doc.parts.find((part) => part.kind === "arrow")!).texts[0], source.replace("a --> b[Pack]", "b[Pack]"));
});

test("a label with several lines in quotes is one label, and every edit keeps it", () => {
  const long = '"One\n    two --> three\n  four [x]"';
  const source = `flowchart TD\n  A[${long}] --> B[Two]\n  B -->|"yes\n  or no"| C\n  B -- "p --> q\n  r" --> D\n  subgraph g["Top\n  floor"]\n    E@{ shape: cyl, label: "a\n  b" }\n  end\n  F[five\n  six\n  seven]\n`;
  const doc = readDiagram(source);
  assert.deepEqual(doc.opaque, []);
  assert.equal(doc.lines.join("\n"), source);
  assert.deepEqual(shape(doc), {
    boxes: { A: "One\n    two --> three\n  four [x]", B: "Two", C: "C", D: "D", E: "a\n  b", F: "five\n  six\n  seven" },
    arrows: ["A->B", "B-yes\n  or no>C", "B-p --> q\n  r>D"],
  });
  assert.equal(box(doc, "g").values.label, "Top\n  floor");
  assert.equal(setFlowField(doc, box(doc, "B"), "label", "New").texts[0], source.replace("Two", "New"));
  assert.equal(setFlowField(doc, box(doc, "A"), "label", "One\ntwo").texts[0], source.replace(long, '"One\ntwo"'));
  assert.equal(setFlowField(doc, box(doc, "A"), "shape", "circle").texts[0], source.replace(`[${long}]`, `((${long}))`));
  assert.equal(setFlowField(doc, arrow(doc, "B", "C"), "line", "dotted").texts[0], source.replace('-->|"yes', '-.->|"yes'));
  assert.equal(removeFlow(doc, box(doc, "C")).texts[0], source.replace('  B -->|"yes\n  or no"| C\n', ""));
  assert.equal(removeFlow(doc, arrow(doc, "A", "B")).texts[0].includes(`  A[${long}]\n`), true);
  assert.equal(rename(doc, box(doc, "A"), "start").texts[0], source.replace("A[", "start["));
});

test("a lone quote or an unfinished shape joins nothing", () => {
  for (const source of ['flowchart TD\n  A[5" pipe] --> B\n  C[6" pipe] --> D\n', 'flowchart TD\n  A["One --> B\n  C --> D\n', "flowchart TD\n  A[One\n  B[Two] --> C\n", 'sequenceDiagram\n  A->>B: "one\n  B->>A: two"\n']) {
    assert.deepEqual(readDiagram(source).lines, source.split("\n"));
  }
});

test("formatted labels stay formatted when the words or the shape change", () => {
  const source = 'flowchart TD\n  A["`One **bold**\n  two`"] --> B\n';
  const doc = readDiagram(source);
  assert.equal(box(doc, "A").values.label, "One **bold**\n  two");
  assert.equal(setFlowField(doc, box(doc, "A"), "label", "One **big**\ntwo").texts[0], source.replace("bold**\n  two", "big**\ntwo"));
  assert.equal(setFlowField(doc, box(doc, "A"), "shape", "round").texts[0], source.replace('["', '("').replace('"]', '")'));
});
