import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasEdge, CanvasNode } from "../src/canvas.ts";
import { clipOf, copied, pasteChanges, readClip, wholeClip, wordsClip } from "../src/canvas-clipboard.ts";

const place = { width: 100, height: 60 };
const nodes: CanvasNode[] = [
  { ...place, id: "g", type: "group", x: 0, y: 0, width: 600, height: 400, label: "Plans" },
  { ...place, id: "a", type: "text", x: 20, y: 20, text: "# One\n", color: "3" },
  { ...place, id: "b", type: "file", x: 220, y: 20, file: "Notes/Two.md", subpath: "#Part" },
  { ...place, id: "c", type: "link", x: 1000, y: 0, url: "https://example.org/", color: "#abc" },
];
const edges: CanvasEdge[] = [
  { id: "e", fromNode: "a", toNode: "b", fromSide: "right", fromArrow: true, toArrow: false, label: "then", color: "#aabbcc" },
  { id: "f", fromNode: "b", toNode: "c", fromArrow: false, toArrow: true },
];

test("a copied group takes what stands in it, and the connections between copied cards alone", () => {
  const clip = clipOf({ nodes, edges }, ["g"])!;
  assert.deepEqual(clip.nodes.map((node) => node.id), ["g", "a", "b"]);
  assert.deepEqual(clip.edges.map((edge) => edge.id), ["e"]);
  assert.equal(clipOf({ nodes, edges }, []), null);
});

test("a group with a background image is not cut, for a paste has no place for it", () => {
  assert.equal(wholeClip(clipOf({ nodes, edges }, ["g"])!), true);
  const pictured = nodes.map((node) => node.id === "g" ? { ...node, background: "Map.png" } as CanvasNode : node);
  assert.equal(wholeClip(clipOf({ nodes: pictured, edges }, ["g"])!), false);
  assert.equal(wholeClip(clipOf({ nodes: pictured, edges }, ["a"])!), true);
});

test("a paste adds the cards under new ids, in their places to one another, with their connections", () => {
  const { changes, ids } = pasteChanges(clipOf({ nodes, edges }, ["a", "b"])!, { nodes, edges }, { x: 2000, y: 2000 });
  assert.equal(new Set([...ids, ...nodes.map((node) => node.id)]).size, 6);
  const [a, b, edge] = changes as any[];
  assert.deepEqual({ ...a.node, id: "" }, { id: "", type: "text", text: "# One\n", color: "3", x: a.node.x, y: a.node.y, ...place });
  assert.deepEqual([b.node.x - a.node.x, b.node.y - a.node.y, b.node.file, b.node.subpath], [200, 0, "Notes/Two.md", "#Part"]);
  assert.ok(Math.abs(a.node.x + 150 - 2000) <= 10 && Math.abs(a.node.y + 30 - 2000) <= 10, "around the place asked for");
  assert.deepEqual({ ...edge.edge, id: "" }, { id: "", fromNode: a.node.id, toNode: b.node.id, fromSide: "right", fromEnd: "arrow", toEnd: "none", label: "then", color: "#aabbcc" });
});

test("a paste onto cards goes beside them, and a color the core does not take stays behind", () => {
  const clip = clipOf({ nodes, edges }, ["c"])!;
  const { changes } = pasteChanges(clip, { nodes, edges }, { x: 1050, y: 30 });
  const [added] = changes as any[];
  assert.deepEqual([added.node.x, added.node.y, added.node.color], [1040, 40, undefined]);
});

test("a clipboard that keeps only words still gives back the cards; other words become a card", () => {
  const { words, data } = copied(clipOf({ nodes, edges }, ["a", "b"])!);
  assert.equal(words, "# One\n\n[[Notes/Two#Part]]");
  assert.equal(readClip(data, "")!.nodes.length, 2);
  assert.equal(readClip("", words.replace(/\n/g, "\r\n"))!.nodes.length, 2);
  assert.equal(readClip("", "something else"), null);
  assert.equal(readClip("{broken", ""), null);
  assert.deepEqual([wordsClip("Buy milk\r\nand bread")!.nodes[0]].map((node: any) => [node.type, node.text]), [["text", "Buy milk\nand bread"]]);
  assert.equal(wordsClip(" https://example.org/a \n")!.nodes[0].type, "link");
  assert.equal(wordsClip(" \n"), null);
});
