import assert from "node:assert/strict";
import test from "node:test";
import {
  editorModel,
  flowchartLayout,
  mermaidFenceIndex,
  mermaidSourcePatch,
} from "../src/mermaid-editor-model.ts";

test("mermaidFenceIndex counts only mermaid fences before a byte", () => {
  const source = "# Doc\r\n```mermaid\r\nflowchart LR\r\nA-->B\r\n```\r\n\r\n```js\r\ncode\r\n```\r\n\r\n~~~mermaid\r\ngraph TD\r\nX-->Y\r\n~~~\r\n";
  const first = source.indexOf("```mermaid");
  const second = source.indexOf("~~~mermaid");
  assert.equal(mermaidFenceIndex(source, first), 0);
  assert.equal(mermaidFenceIndex(source, source.indexOf("```js")), 1);
  assert.equal(mermaidFenceIndex(source, second), 1);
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
    edges: [{ from: "A", to: "B", label: null }],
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
