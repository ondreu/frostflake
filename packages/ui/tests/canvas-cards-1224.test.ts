import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeCurve, keepSame, parseCanvas, pictureBounds, snapMove, type CanvasNode, type Rect } from "../src/canvas.ts";
import { clipOf, pasteChanges, wholeClip, wordsClip } from "../src/canvas-clipboard.ts";
import { anchored, groupFit } from "../src/canvas-fit.ts";
import { CanvasGlide, onPixels, type GlideEdge } from "../src/canvas-glide.ts";
import { pageHead } from "../src/page-head.ts";
import { isEmbedAddress, refusesFrames } from "../src/web-embed-url.ts";

const card = (id: string, x: number, y: number, width = 100, height = 100): CanvasNode => ({ id, type: "text", text: id, x, y, width, height });

test("the picture of a canvas holds every connection, arrowheads and labels included", () => {
  // Bottom to top around both cards: the way leaves their box on every side.
  const nodes = [card("a", 0, 0, 200, 100), card("b", 600, 0, 200, 100)];
  const edge = { id: "e", fromNode: "a", toNode: "b", fromSide: "left" as const, toSide: "right" as const, fromArrow: false, toArrow: true };
  const box = pictureBounds({ nodes, edges: [edge] })!;
  const curve = edgeCurve(nodes[0], nodes[1], "left", "right");
  for (let at = 0; at < curve.length; at += 2) {
    assert.ok(curve[at] > box.x && curve[at] < box.x + box.width, `x ${curve[at]} in ${JSON.stringify(box)}`);
    assert.ok(curve[at + 1] > box.y && curve[at + 1] < box.y + box.height, `y ${curve[at + 1]}`);
  }
  assert.ok(box.x < 0 && box.x + box.width > 800);
  assert.equal(pictureBounds({ nodes: [], edges: [] }), null);
});

test("a moved card stops where its gap equals the one between two others, and in the middle of two", () => {
  const row: Rect[] = [{ x: 0, y: 0, width: 100, height: 100 }, { x: 160, y: 0, width: 100, height: 100 }];
  const options = { enabled: true, threshold: 6, spaced: row };
  // 60 between the first two, so the third belongs at 320.
  const after = snapMove({ x: 323, y: 31, width: 90, height: 70 }, row, options);
  assert.equal(after.box.x, 320);
  assert.deepEqual(after.gaps.map(({ axis, from, to }) => [axis, from, to]).sort(), [["x", 100, 160], ["x", 260, 320]].sort());
  const far: Rect[] = [{ x: 0, y: 0, width: 100, height: 100 }, { x: 500, y: 0, width: 100, height: 100 }];
  const between = snapMove({ x: 253, y: 31, width: 90, height: 70 }, far, { ...options, spaced: far });
  assert.equal(between.box.x, 255);
  assert.equal(between.gaps.length, 2);
  // With Alt nothing holds.
  assert.deepEqual(snapMove({ x: 323, y: 31, width: 90, height: 70 }, row, { ...options, enabled: false }).gaps, []);
});

test("fields and kinds of another program are noticed, so a cut never loses them", () => {
  const canvas = parseCanvas(JSON.stringify({ nodes: [
    { id: "a", type: "text", text: "A", x: 0, y: 0, width: 100, height: 100 },
    { id: "b", type: "text", text: "B", x: 0, y: 0, width: 100, height: 100, "x-plugin": { keep: true } },
    { id: "c", type: "text", text: "C", x: 0, y: 0, width: 100, height: 100, textSize: "large" },
    { id: "d", type: "text", text: "D", x: 0, y: 0, width: 100, height: 100, textSize: "enormous" },
  ], edges: [] }));
  const whole = (id: string) => wholeClip(clipOf(canvas, [id])!);
  assert.deepEqual([whole("a"), whole("b"), whole("c"), whole("d")], [true, false, true, false]);
  const pasted = pasteChanges(clipOf(canvas, ["c"])!, canvas, { x: 0, y: 0 }).changes[0] as { node: { textSize?: string } };
  assert.equal(pasted.node.textSize, "large");
});

test("a word pasted on the board is a new card with larger text; a passage has the usual size", () => {
  const size = (words: string) => (wordsClip(words)!.nodes[0] as { textSize?: string }).textSize;
  assert.equal(size("Milk"), "large");
  assert.equal(size("word ".repeat(100)), undefined);
  assert.equal(size("```task\nx\n```"), undefined);
});

test("a write changes only the cards it touched, so no other is drawn again", () => {
  const source = (text: string) => JSON.stringify({ nodes: [{ id: "a", type: "text", text, x: 0, y: 0, width: 9, height: 9 }, { id: "b", type: "text", text: "B", x: 0, y: 0, width: 9, height: 9 }], edges: [] });
  const before = parseCanvas(source("A"));
  const now = keepSame(before, parseCanvas(source("changed")));
  assert.equal(now.nodes[1], before.nodes[1]);
  assert.notEqual(now.nodes[0], before.nodes[0]);
  assert.equal((now.nodes[0] as { text: string }).text, "changed");
});

test("dragging one card asks only its own connections for their way", () => {
  const glide = new CanvasGlide();
  const asked: string[] = [];
  const edges: GlideEdge[] = [["one", "a", "b"], ["two", "c", "d"]].map(([id, from, to]) => ({ id, key: "k", ends: [from, to],
    curve: (box) => { asked.push(id); return edgeCurve(box(from)!, box(to)!, "right", "left"); } }));
  const at = (x: number): [string, Rect][] => ["a", "b", "c", "d"].map((id, index) => [id, { x: index * 300 + (id === "a" ? x : 0), y: 0, width: 100, height: 100 }]);
  glide.aim(at(0), edges);
  glide.changed();
  asked.length = 0;
  glide.aim(at(40), edges);
  while (glide.step(16));
  assert.ok(asked.length > 0 && asked.every((id) => id === "one"), asked.join());
  const changed = glide.changed();
  assert.deepEqual([[...changed.nodes], [...changed.edges]], [["a"], ["one"]]);
});

test("at rest the board stands on whole pixels of the screen, at any scale of it", () => {
  for (const ratio of [1, 1.25, 2]) {
    const { x, y, scale } = onPixels({ x: 10.37, y: -4.81, scale: 0.73 }, { x: 260.5, y: 48 }, ratio);
    for (const place of [(260.5 + x) * ratio, (48 + y) * ratio]) assert.ok(Math.abs(place - Math.round(place)) < 1e-6, `${place}`);
    assert.ok(Math.abs(x - 10.37) <= 0.5 / ratio + 1e-9 && scale === 0.73);
  }
});

test("a fitted card keeps the corner across from the one that was clicked, and a group goes around its cards", () => {
  const box = { x: 100, y: 100, width: 400, height: 300 };
  assert.deepEqual(anchored(box, "se", { width: 200, height: 150 }), { x: 100, y: 100, width: 200, height: 150 });
  assert.deepEqual(anchored(box, "nw", { width: 200, height: 150 }), { x: 300, y: 250, width: 200, height: 150 });
  const group: CanvasNode = { id: "g", type: "group", x: 0, y: 0, width: 900, height: 900 };
  assert.deepEqual(groupFit([group, card("a", 100, 100), card("b", 300, 200), card("out", 2000, 0)], group), { x: 60, y: 60, width: 380, height: 280 });
  assert.equal(groupFit([group], group), null);
});

test("a page's card has its title, a sentence and its picture, and nothing of its scripts", () => {
  const html = `<!doctype html><html><head><!-- <title>No</title> --><script>var a = "<title>Nor this</title>";</script>
    <title>Plain title</title><meta property="og:title" content="Snow &amp; ice"><meta name="description" content="  Two
    lines "><meta property="og:image" content="/cover.png?a=1&amp;b=2"></head><body><title>Later</title></body></html>`;
  assert.deepEqual(pageHead(html, "https://example.org/a/b"), { title: "Snow & ice", description: "Two lines", picture: "https://example.org/cover.png?a=1&b=2" });
  assert.deepEqual(pageHead("<title>Only &lt;this&gt;</title>", "https://example.org/"), { title: "Only <this>" });
  assert.deepEqual(pageHead('<meta property="og:image" content="javascript:alert(1)">', "https://example.org/"), {});
  assert.deepEqual(pageHead("", "https://example.org/"), {});
});

test("sites that refuse frames are known, their embed addresses are not refused", () => {
  for (const url of ["https://www.google.com/", "https://github.com/a/b", "https://search.brave.com/search?q=a", "https://brave.com"]) assert.ok(refusesFrames(url), url);
  for (const url of ["https://example.org/", "https://notgithub.com/", "https://open.spotify.com/embed/track/1"]) assert.ok(!refusesFrames(url), url);
  for (const url of ["https://player.vimeo.com/video/1", "https://www.google.com/maps/embed?pb=1", "https://example.org/embed/1"]) assert.ok(isEmbedAddress(url), url);
  assert.ok(!isEmbedAddress("https://example.org/embedded-systems"));
});

test("a card or connection with a value the app does not carry is copied, never cut", () => {
  const node = (id: string, extra = {}) => ({ id, type: "text", text: "a", x: 0, y: 0, width: 100, height: 60, ...extra });
  const whole = (nodes: object[], edges: object[] = []) => {
    const canvas = parseCanvas(JSON.stringify({ nodes, edges }));
    return wholeClip(clipOf(canvas, canvas.nodes.map(({ id }) => id))!);
  };
  const edge = (extra = {}) => [{ id: "e", fromNode: "a", toNode: "b", ...extra }];
  const pair = [node("a"), node("b")];
  assert.equal(whole(pair, edge()), true);
  assert.equal(whole(pair, edge({ fromSide: "top", toSide: "left", fromEnd: "none", toEnd: "arrow", color: "3", label: "so" })), true);
  assert.equal(whole(pair, edge({ fromEnd: "arrow", toEnd: "none" })), true);
  for (const extra of [{ fromSide: "middle" }, { toSide: 4 }, { fromEnd: "weird" }, { toEnd: "dot" }, { label: "" }, { color: "" }]) {
    assert.equal(whole(pair, edge(extra)), false, JSON.stringify(extra));
  }
  assert.equal(whole([node("a", { color: "2" })]), true);
  for (const extra of [{ color: "" }, { text: 5 }, { textSize: "huge" }, { own: 1 }]) assert.equal(whole([node("a", extra)]), false, JSON.stringify(extra));
  assert.equal(whole([{ ...node("g"), type: "group", text: undefined, backgroundStyle: "tile" }]), false);
  assert.equal(whole([{ ...node("f"), type: "file", text: undefined, file: "a.md", subpath: "" }]), false);
});
