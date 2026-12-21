import assert from "node:assert/strict";
import test from "node:test";
import {
  editorModel,
  flowchartLayout,
  mermaidFenceIndex,
  mermaidSourcePatch,
  nodeNameProblem,
  sameText,
} from "../src/mermaid-editor-model.ts";

test("mermaidFenceIndex counts only mermaid fences before a byte", () => {
  const source = "# Doc\r\n```mermaid\r\nflowchart LR\r\nA-->B\r\n```\r\n\r\n```js\r\ncode\r\n```\r\n\r\n~~~mermaid\r\ngraph TD\r\nX-->Y\r\n~~~\r\n";
  const first = source.indexOf("```mermaid");
  const second = source.indexOf("~~~mermaid");
  assert.equal(mermaidFenceIndex(source, first), 0);
  assert.equal(mermaidFenceIndex(source, source.indexOf("```js")), 1);
  assert.equal(mermaidFenceIndex(source, second), 1);
});

test("mermaidFenceIndex skips a diagram shown as text inside a longer fence", () => {
  const source = "# Žába\n\n````markdown\n```mermaid\ngraph TD\n```\n````\n\n```mermaid-notes\n```\n\n```mermaid\nflowchart LR\n```\n";
  const real = Buffer.byteLength(source.slice(0, source.lastIndexOf("```mermaid")));
  assert.equal(mermaidFenceIndex(source, real), 0);
  assert.equal(mermaidFenceIndex(source, Infinity), 1);
});

test("nodeNameProblem refuses names Mermaid cannot read", () => {
  for (const name of ["A", "čerpadlo", "a_b", "a-b", "1a", "endless"]) assert.equal(nodeNameProblem(name, ["B"]), null, name);
  for (const name of ["my node", "end", "Style", "a&b", "a--b", "a=b", "a@b", "a[b"]) assert.equal(nodeNameProblem(name, []), "syntax", name);
  assert.equal(nodeNameProblem("", []), "empty");
  assert.equal(nodeNameProblem("B", ["A", "B"]), "taken");
});

test("sameText ignores line endings only", () => {
  assert.ok(sameText("a\r\nb\n", "a\nb\n"));
  assert.ok(!sameText("a\nb", "a\nB"));
});

test("editorModel keeps parallel arrows apart by index", () => {
  const edge = { from: "A", to: "B", label: null, arrow: "-->", line: 1, segment: 0 };
  const model = editorModel({ kind: "flowchart", edges: [{ ...edge, index: 0 }, { ...edge, index: 1 }] });
  assert.deepEqual(model.edges.map((item) => item.index), [0, 1]);
});

test("mermaidSourcePatch changes only the edited line", () => {
  const old = "flowchart LR\n  A[Order] --> B{Stock?}\n  B --> C([Ship])\n";
  const next = "flowchart LR\n  A[Order] --> B{In stock?}\n  B --> C([Ship])\n";
  const patch = mermaidSourcePatch(old, 0, old.length, next);
  assert.deepEqual(patch, {
    startByte: old.indexOf("Stock?"),
    endByte: old.indexOf("Stock?") + 1,
    replacement: "In s",
  });
});

test("mermaidSourcePatch keeps CRLF and surrounding lines byte-exact", () => {
  const old = "flowchart TD\r\n  A[One]\r\n  B[Two]\r\n";
  const next = "flowchart TD\r\n  A[One]\r\n  B[Three]\r\n";
  const patch = mermaidSourcePatch(old, 0, old.length, next);
  assert.ok(patch);
  assert.equal(patch!.startByte, old.indexOf("wo"));
  assert.equal(patch!.endByte, old.indexOf("wo") + 2);
  assert.equal(patch!.replacement, "hree");
});

/** A note with `body` inside a fence, patched as the host does: by bytes. */
function applyToNote(body: string, next: string): { note: string; expected: string; written: string } {
  const before = "# Čerpadlo 🚰\n\n```mermaid\n";
  const after = "```\n\nZa diagramem: šířka.\n";
  const bytes = Buffer.from(before + body + after, "utf8");
  const start = Buffer.byteLength(before);
  const patch = mermaidSourcePatch(body, start, start + Buffer.byteLength(body), next);
  const note = patch
    ? Buffer.concat([bytes.subarray(0, patch.startByte), Buffer.from(patch.replacement), bytes.subarray(patch.endByte)]).toString("utf8")
    : bytes.toString("utf8");
  return { note, expected: before + next + after, written: patch?.replacement ?? "" };
}

test("mermaidSourcePatch counts bytes, not characters, around accented text and emoji", () => {
  const cases: [string, string][] = [
    ["flowchart LR\n  A[Čerpadlo šířka] --> B[Konec]\n", "flowchart LR\n  A[Čerpadlo šířka] --> B[Hotovo]\n"],
    ["flowchart LR\n  A[Start] --> B[Příliš žluťoučký]\n", "flowchart LR\n  A[Stop] --> B[Příliš žluťoučký]\n"],
    ["flowchart LR\n  A[😀] --> B\n", "flowchart LR\n  A[😁] --> B\n"],
    ["flowchart LR\n  A[🌀] --> B\n", "flowchart LR\n  A[😀] --> B\n"],
    ["flowchart LR\n  A[\u{1F600}] --> B\n", "flowchart LR\n  A[\u{1FA00}] --> B\n"],
  ];
  for (const [body, next] of cases) {
    const { note, expected } = applyToNote(body, next);
    assert.equal(note, expected);
  }
});

test("mermaidSourcePatch keeps CRLF when the text field hands back LF", () => {
  const body = "flowchart LR\r\n  A[Šroub] --> B\r\n  B --> C\r\n";
  const asField = (text: string) => text.replace(/\r\n/g, "\n");
  const { note, written } = applyToNote(body, asField(body).replace("A[Šroub]", "A[Matice]"));
  assert.ok(note.includes("flowchart LR\r\n  A[Matice] --> B\r\n  B --> C\r\n"));
  assert.equal(written, "Matice");
  assert.equal(mermaidSourcePatch(body, 0, Buffer.byteLength(body), asField(body)), null);
  const added = applyToNote(body, `${asField(body)}  C --> D\n`);
  assert.ok(added.note.includes("  B --> C\r\n  C --> D\r\n"));
});

test("mermaidSourcePatch returns null when the body is unchanged", () => {
  const body = "flowchart LR\n  A-->B\n";
  assert.equal(mermaidSourcePatch(body, 0, body.length, body), null);
});

test("editorModel reads flow, nodes and edges from the shared core model", () => {
  const model = {
    kind: "flowchart",
    direction: "LR",
    nodes: [
      { id: "A", label: "Capture", shape: "rect", line: 2, subgraph: null },
      { id: "B", label: "Review", shape: "diamond", line: 3, subgraph: null },
    ],
    edges: [{ from: "A", to: "B", label: null, arrow: "-->", line: 4, index: 0, segment: 0 }],
  };
  assert.deepEqual(editorModel(model), {
    direction: "LR",
    nodes: [
      { id: "A", label: "Capture", shape: "rect" },
      { id: "B", label: "Review", shape: "diamond" },
    ],
    edges: [{ index: 0, from: "A", to: "B", label: null }],
  });
});

test("flowchartLayout mirrors the approved reference values for both directions", () => {
  const ids = ["A", "B", "C"];
  assert.deepEqual(flowchartLayout(ids, "LR"), {
    A: { x: 70, y: 75 }, B: { x: 280, y: 75 }, C: { x: 490, y: 75 },
  });
  assert.deepEqual(flowchartLayout(ids, "TD"), {
    A: { x: 70, y: 75 }, B: { x: 70, y: 230 }, C: { x: 70, y: 385 },
  });
  assert.deepEqual(flowchartLayout([], "LR"), {});
});
