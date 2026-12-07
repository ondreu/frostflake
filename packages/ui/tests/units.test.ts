import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPatch, dateLink, diff, findUnit, hunks, relativeDate, inline, lineEnding, properties, sessionPatch, sliceBytes, tableCells, taskToggle,
  utf8Length, visible, type Unit,
} from "../src/units.ts";

/** Applies a patch to a whole note (bytes from 0). */
function apply(source: string, patch: ReturnType<typeof sessionPatch>) {
  assert.ok(patch);
  return applyPatch(source, 0, patch);
}

test("a session patch touches only the changed bytes and keeps other line endings", () => {
  const note = "# Plan\r\n\r\nFirst line\r\nsecond Zoë line\nthird\r\n";
  const at = utf8Length("# Plan\r\n\r\n");
  const base = note.slice("# Plan\r\n\r\n".length);
  // Typed in the visible text: one word changed, one line added.
  const edited = visible(base).replace("second Zoë", "second Zoë 👩‍👩‍👧").replace("third", "third\nfourth");
  const patch = sessionPatch(at, base, edited, lineEnding(base));
  const after = apply(note, patch);
  assert.equal(after, "# Plan\r\n\r\nFirst line\r\nsecond Zoë 👩‍👩‍👧 line\nthird\r\nfourth\r\n");
  // Only the changed span differs; the LF line kept its LF.
  assert.ok(patch!.startByte > at);
  assert.equal(sliceBytes(after, 0, patch!.startByte), sliceBytes(note, 0, patch!.startByte));
});

test("no change, or retyping the same text, sends nothing", () => {
  assert.equal(sessionPatch(0, "a\r\nb\r\n", "a\nb\n", "\r\n"), null);
  assert.equal(sessionPatch(5, "", "", "\n"), null);
});

test("duplicate lines with different endings keep their own endings (Iris's case)", () => {
  const base = "a\r\nx\r\nx\nc\r\n";
  const patch = sessionPatch(0, base, "A\nx\nx\nC\n", "\r\n");
  assert.equal(apply(base, patch), "A\r\nx\r\nx\nC\r\n");
  // An inserted line between duplicates: only the new line is new.
  const inserted = sessionPatch(0, base, "a\nx\nnew\nx\nc\n", "\r\n");
  assert.equal(apply(base, inserted), "a\r\nx\r\nnew\r\nx\nc\r\n");
  // No final newline stays without one.
  assert.equal(apply("a\r\nb", sessionPatch(0, "a\r\nb", "A\nb\nD", "\r\n")), "A\r\nb\r\nD");
});

test("hunks are exact and keep surrogate pairs whole", () => {
  assert.deepEqual(hunks("abcdef", "aXcdeY"), [{ start: 1, end: 2, text: "X" }, { start: 5, end: 6, text: "Y" }]);
  assert.deepEqual(hunks("same", "same"), []);
  for (const [before, after] of [["a😀b", "a😃b"], ["😀😀", "😀😃"], ["x👩‍👩‍👧y", "x👩‍👩‍👦y"]]) {
    for (const hunk of hunks(before, after)) {
      assert.ok(!/^[\uDC00-\uDFFF]/.test(before.slice(hunk.start)) || hunk.start === before.length, JSON.stringify(hunk));
      assert.ok(!/^[\uDC00-\uDFFF]/.test(before.slice(hunk.end)) || hunk.end === before.length, JSON.stringify(hunk));
    }
  }
});

test("deleting across a CRLF removes both bytes", () => {
  const base = "one\r\ntwo\r\n";
  const patch = sessionPatch(0, base, "onetwo\n", "\r\n");
  assert.equal(apply(base, patch), "onetwo\r\n");
  assert.deepEqual(patch, { startByte: 3, endByte: 5, replacement: "" });
});

test("the diff never splits a surrogate pair", () => {
  const change = diff("a👩b", "a👨b");
  assert.equal(change.text.length, 2);
  assert.equal(change.end - change.start, 2);
  const tail = diff("x😀", "x😃");
  assert.equal(tail.text, "😃");
});

test("a task toggle is one byte, and a unit is found again by its hash", () => {
  assert.deepEqual(taskToggle({ offset: 13, checked: true }), { startByte: 13, endByte: 14, replacement: " " });
  assert.deepEqual(taskToggle({ offset: 3, checked: false }), { startByte: 3, endByte: 4, replacement: "x" });
  const unit = (start: number, hash: string): Unit => ({
    kind: "paragraph", start, end: start + 1, content_start: start, content_end: start + 1,
    level: 0, ordered: false, task: null, hash,
  });
  const units = [unit(0, "a"), unit(10, "b"), unit(40, "b")];
  assert.equal(findUnit(units, "b", 35)?.start, 40);
  assert.equal(findUnit(units, "c", 0), null);
});

test("inline Markdown renders for display only", () => {
  assert.deepEqual(inline("a **b** `c*` [[Note|n]] #tag [l](https://x.y) ==m=="), [
    { t: "text", text: "a " },
    { t: "strong", children: [{ t: "text", text: "b" }] },
    { t: "text", text: " " },
    { t: "code", text: "c*" },
    { t: "text", text: " " },
    { t: "wikilink", target: "Note", label: "n" },
    { t: "text", text: " " },
    { t: "tag", tag: "tag" },
    { t: "text", text: " " },
    { t: "link", href: "https://x.y", children: [{ t: "text", text: "l" }] },
    { t: "text", text: " " },
    { t: "mark", children: [{ t: "text", text: "m" }] },
  ]);
  // Not markup: snake_case words, a lone star, a heading-like number.
  assert.deepEqual(inline("snake_case_word 2 * 3 #1"), [{ t: "text", text: "snake_case_word 2 * 3 #1" }]);
  assert.deepEqual(inline("a  \nb"), [{ t: "text", text: "a" }, { t: "br" }, { t: "text", text: "b" }]);
});

test("comments and inline fields", () => {
  assert.deepEqual(inline("Review [due:: 2026-12-06] %% private %% (prio:: high)"), [
    { t: "text", text: "Review " },
    { t: "field", key: "due", value: "2026-12-06" },
    { t: "text", text: " " },
    { t: "comment", text: "private" },
    { t: "text", text: " " },
    { t: "field", key: "prio", value: "high" },
  ]);
});

test("table cells and properties", () => {
  assert.deepEqual(tableCells("| a | b \\| c |"), ["a", "b | c"]);
  assert.deepEqual(properties("title: Plan\r\ntags:\r\n  - a\r\n  - b\r\n"), [["title", "Plan"], ["tags", ["a", "b"]]]);
  assert.deepEqual(properties("tags: [daily, \"journal\"]\nname: 'Zoë'\n"), [["tags", ["daily", "journal"]], ["name", "Zoë"]]);
});

test("random edits: the patched note reads as typed, and kept lines keep their endings", () => {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  const pieces = ["a", "Zoë", "👩‍👩‍👧", " ", "\n", "\r\n", "x", "line"];
  for (let round = 0; round < 3000; round += 1) {
    let base = "";
    for (let k = next() % 12; k > 0; k -= 1) base += pieces[next() % pieces.length];
    let edited = visible(base);
    for (let k = 1 + (next() % 3); k > 0; k -= 1) {
      const chars = Array.from(edited);
      const at = next() % (chars.length + 1);
      const cut = Math.min(chars.length - at, next() % 3);
      chars.splice(at, cut, ...(next() % 2 ? [pieces[next() % 5].replace("\r\n", "\n")] : []));
      edited = chars.join("");
    }
    const prefix = "﻿head\r\n";
    const at = utf8Length(prefix);
    const patch = sessionPatch(at, base, edited, "\r\n");
    const result = patch ? applyPatch(prefix + base, 0, patch) : prefix + base;
    assert.equal(visible(result.slice(prefix.length)), edited, JSON.stringify({ base, edited }));
    assert.ok(result.startsWith(prefix));
    // Same bytes as one patch per hunk, applied from the last.
    let separate = base;
    for (const hunk of hunks(visible(base), edited).reverse()) {
      const index = (v: number) => { let s2 = 0, r = 0; while (s2 < v && r < base.length) { r += base.startsWith("\r\n", r) ? 2 : 1; s2 += 1; } return r; };
      separate = separate.slice(0, index(hunk.start)) + hunk.text.replace(/\n/g, "\r\n") + separate.slice(index(hunk.end));
    }
    assert.equal(result.slice(prefix.length), separate, JSON.stringify({ base, edited }));
    // A line kept whole keeps its own ending when it is the only line of
    // its content on both sides.
    for (const line of visible(base).split("\n").slice(0, -1)) {
      if (!line || visible(base).split("\n").filter((l) => l === line).length !== 1) continue;
      if (edited.split("\n").filter((l) => l === line).length !== 1) continue;
      if (!edited.includes(line + "\n")) continue;
      const own = new RegExp(`(?:^|\\n)${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\r\\n|\\n)`).exec(base)?.[1];
      const now = new RegExp(`(?:^|\\n)${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\r\\n|\\n)`).exec(result.slice(prefix.length))?.[1];
      if (own && now) assert.equal(now, own, JSON.stringify({ base, edited, result, line }));
    }
  }
});

test("date links read as relative dates", () => {
  const today = new Date(2026, 11, 7, 23, 30); // local time, late evening
  assert.equal(dateLink("2026-12-05"), "2026-12-05");
  assert.equal(dateLink("Daily/2026-12-05.md"), "2026-12-05");
  assert.equal(dateLink("2026-02-30"), null);
  assert.equal(dateLink("Meeting 2026-12-05"), null);
  assert.equal(relativeDate("2026-12-07", today), "Today");
  assert.equal(relativeDate("2026-12-06", today), "Yesterday");
  assert.equal(relativeDate("2026-12-08", today), "Tomorrow");
  assert.equal(relativeDate("2026-12-04", today), "3 days ago");
  assert.equal(relativeDate("2026-12-10", today), "In 3 days");
  assert.equal(relativeDate("2026-11-20", today), "Nov 20");
  assert.equal(relativeDate("2025-12-05", today), "Dec 5, 2025");
});

test("folder pages from flat paths: folders first, hidden skipped, only notes and bases", async () => {
  const { folderPage } = await import("../src/tree.ts");
  const paths = ["b.md", "A.md", "Daily/2026-12-05.md", "Daily/Old/x.md", ".obsidian/app.json", "pic.png", "Zeta/y.md", "Tasks.base", "Parts.csv", "Map.canvas"];
  assert.deepEqual(folderPage(paths, ""), {
    folder: "",
    entries: [
      { kind: "folder", path: "Daily", name: "Daily" },
      { kind: "folder", path: "Zeta", name: "Zeta" },
      { kind: "note", path: "A.md", name: "A.md" },
      { kind: "note", path: "b.md", name: "b.md" },
      { kind: "canvas", path: "Map.canvas", name: "Map.canvas" },
      { kind: "sheet", path: "Parts.csv", name: "Parts.csv" },
      { kind: "base", path: "Tasks.base", name: "Tasks.base" },
    ],
    next_cursor: null,
  });
  assert.deepEqual(folderPage(paths, "Daily").entries.map((entry) => entry.path), ["Daily/Old", "Daily/2026-12-05.md"]);
});

test("sheet columns are named like a spreadsheet's", async () => {
  const { columnName, isSheet } = await import("../src/grid.ts");
  assert.deepEqual([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnName),
    ["A", "B", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  assert.equal(isSheet("Data/Parts.CSV"), true);
  assert.equal(isSheet("Data/Parts.md"), false);
});

test("the quick switcher ranks names before paths and finds accents", async () => {
  const { rankPaths } = await import("../src/switch.ts");
  const paths = [
    "Daily/2026-12-05.md", "Research/Café sources.md", "Archive/Old survey.md",
    "Research/Survey plan.md", "Data/Parts.csv", "Views/Surveys.base", "Inbox/Cáfé ideas.md",
  ];
  assert.deepEqual(rankPaths(paths, "survey"),
    ["Views/Surveys.base", "Research/Survey plan.md", "Archive/Old survey.md"]);
  // Accents and either Unicode form are ignored.
  assert.deepEqual(rankPaths(paths, "cafe"), ["Inbox/Cáfé ideas.md", "Research/Café sources.md"]);
  // An exact path comes first; letters in order match as a last resort.
  assert.equal(rankPaths(paths, "daily/2026-12-05.md")[0], "Daily/2026-12-05.md");
  assert.equal(rankPaths(paths, "Daily/2026-12-05")[0], "Daily/2026-12-05.md");
  assert.deepEqual(rankPaths(paths, "dprts"), ["Data/Parts.csv"]);
  // Several words must all match.
  assert.deepEqual(rankPaths(paths, "survey plan"), ["Research/Survey plan.md"]);
  assert.deepEqual(rankPaths(paths, "nothing here"), []);
  // Nothing typed: recent files first, then by path.
  assert.deepEqual(rankPaths(paths, "", ["Data/Parts.csv"], 3),
    ["Data/Parts.csv", "Archive/Old survey.md", "Daily/2026-12-05.md"]);
});

test("the graph layout is deterministic, inside the frame, and keeps links short", async () => {
  const { layout } = await import("../src/graph-layout.ts");
  // Two triangles joined by one edge, plus a node on its own.
  const edges = [[0, 1], [1, 2], [2, 0], [3, 4], [4, 5], [5, 3], [2, 3]].map(([source, target]) => ({ source, target }));
  const first = layout(7, edges);
  assert.deepEqual(layout(7, edges), first);
  for (const point of first) {
    assert.ok(point.x >= 0.07 && point.x <= 0.93 && point.y >= 0.07 && point.y <= 0.93, JSON.stringify(point));
  }
  const distance = (a: number, b: number) => Math.hypot(first[a].x - first[b].x, first[a].y - first[b].y);
  const linked = edges.reduce((sum, { source, target }) => sum + distance(source, target), 0) / edges.length;
  assert.ok(linked < distance(0, 5), `linked ${linked} vs apart ${distance(0, 5)}`);
  // No two nodes on top of each other.
  for (let a = 0; a < 7; a += 1) for (let b = a + 1; b < 7; b += 1) assert.ok(distance(a, b) > 0.05);
  assert.deepEqual(layout(0, []), []);
  assert.deepEqual(layout(1, []), [{ x: 0.5, y: 0.5 }]);
});

test("color schemes set the base colors and derive the rest", async () => {
  const { themeVariables } = await import("../src/theme.ts");
  const base = { accent: "teal", canvas: "dirty", shadows: true, bodySize: 16, lineWidth: 760 };
  // The default look sets no colors at all, from either spelling.
  for (const settings of [base, { ...base, theme: "default", accent: "theme", canvas: "theme" }]) {
    const vars = themeVariables(settings, false);
    assert.deepEqual(Object.keys(vars).sort(), ["--body-size", "--line-width"]);
  }
  // Catppuccin in dark mode: its canvas, panel, text, and accent exactly.
  const mocha = themeVariables({ ...base, theme: "catppuccin", accent: "theme", canvas: "theme" }, true);
  assert.equal(mocha["--bg"], "#11111B");
  assert.equal(mocha["--panel"], "#1E1E2E");
  assert.equal(mocha["--ink"], "#CDD6F4");
  assert.equal(mocha["--accent"], "#CBA6F7");
  assert.equal(mocha["--on-accent"], "#0F1B19");
  assert.match(mocha["--muted"], /^color-mix\(in oklab, #CDD6F4 66%, #1E1E2E\)$/);
  // A swatch chosen under a scheme replaces only the accent.
  const solarized = themeVariables({ ...base, theme: "solarized", accent: "moss", canvas: "theme" }, false);
  assert.equal(solarized["--accent"], "#5C7A4A");
  assert.equal(solarized["--bg"], "#EEE8D5");
  assert.equal(solarized["--ink"], "#586E75");
  // A custom accent is lifted in dark mode; shadows can be turned off.
  const custom = themeVariables({ ...base, accent: "#123456", shadows: false }, true);
  assert.equal(custom["--accent"], "color-mix(in oklab, #123456 70%, white)");
  assert.equal(custom["--shadow"], "none");
  assert.equal(custom["--ink"], undefined);
});

test("a canvas file is read into nodes and edges, skipping what cannot be drawn", async () => {
  const { parseCanvas, canvasColor, bounds, fit, edgeGeometry, facing, isCanvas } = await import("../src/canvas.ts");
  const source = "\uFEFF" + JSON.stringify({
    nodes: [
      { id: "t", type: "text", text: "# Pump\n\nCheck seals", x: 0, y: 0, width: 200, height: 100, color: "4" },
      { id: "g", type: "group", label: "Plant", x: -40, y: -40, width: 600, height: 300 },
      { id: "f", type: "file", file: "Research/Spills.md", subpath: "#Steps", x: 300, y: 0, width: 200, height: 100 },
      { id: "l", type: "link", url: "https://example.org", x: 0, y: 400, width: 200, height: 60, color: "#ABC" },
      { id: "t", type: "text", text: "duplicate", x: 0, y: 0, width: 10, height: 10 },
      { id: "s", type: "sticker", x: 0, y: 0, width: 10, height: 10 },
      { id: "n", type: "text", text: "no size", x: 0, y: 0 },
    ],
    edges: [
      { id: "e1", fromNode: "t", toNode: "f", label: "see" },
      { id: "e2", fromNode: "f", fromSide: "bottom", toNode: "l", toSide: "top", fromEnd: "arrow", toEnd: "none", color: "1" },
      { id: "e3", fromNode: "t", toNode: "missing" },
    ],
  });
  const canvas = parseCanvas(source);
  // The file's order, which is the z-order.
  assert.deepEqual(canvas.nodes.map((node) => node.id), ["t", "g", "f", "l"]);
  assert.deepEqual(canvas.edges.map((edge) => [edge.id, edge.fromArrow, edge.toArrow]), [["e1", false, true], ["e2", true, false]]);
  assert.equal(canvas.problems.length, 4);
  assert.match(canvas.problems.join(" "), /share the id t/);
  assert.match(canvas.problems.join(" "), /does not join/);
  assert.equal(canvasColor("4"), "#3E9B4F");
  assert.equal(canvasColor("#ABC"), "#ABC");
  assert.equal(canvasColor("red"), undefined);
  assert.equal(canvasColor("7"), undefined);
  assert.deepEqual(bounds(canvas.nodes), { x: -40, y: -40, width: 600, height: 500 });
  const view = fit(bounds(canvas.nodes), 1000, 600);
  assert.ok(view.scale > 0 && view.scale <= 1);
  // The box lands inside the view.
  assert.ok(view.x + -40 * view.scale >= 0 && view.y + -40 * view.scale >= 0);
  const [t, f] = [canvas.nodes[0], canvas.nodes[2]];
  assert.equal(facing(t, f), "right");
  assert.equal(facing(f, t), "left");
  assert.match(edgeGeometry(t, f).path, /^M 200 50 C /);
  assert.ok(edgeGeometry(t, f).path.endsWith("300 50"));
  assert.equal(isCanvas("Maps/Plant.Canvas"), true);
  assert.deepEqual(parseCanvas(""), { nodes: [], edges: [], problems: [] });
  assert.throws(() => parseCanvas("{nodes:"), /not valid JSON/);
  assert.throws(() => parseCanvas("[1]"), /not a canvas/);
  // Iris's review: nothing dropped silently.
  const quiet = parseCanvas(JSON.stringify({
    nodes: [
      { id: "a", type: "text", x: 0, y: 0, width: 10, height: 10 },
      { id: "g", type: "group", label: "G", background: "bg.png", backgroundStyle: "cover", x: 0, y: 0, width: 99, height: 99 },
    ],
    edges: [
      { id: "e", fromNode: "a", toNode: "g", toEnd: "triangle" },
      { id: "e", fromNode: "g", toNode: "a" },
    ],
  }));
  assert.equal(quiet.nodes[0].type === "text" && quiet.nodes[0].text, "");
  assert.equal(quiet.edges.length, 1);
  assert.equal(quiet.edges[0].toArrow, true);
  assert.equal(quiet.problems.length, 4);
  assert.match(quiet.problems.join(" "), /no text.*background image of the group G.*“triangle”.*share the id e/s);
});

test("a Mermaid flowchart is parsed and laid out in layers without overlaps", async () => {
  const { parseFlowchart, layoutFlowchart, diagramKind } = await import("../src/mermaid.ts");
  const chart = parseFlowchart([
    "%% a comment",
    "flowchart LR",
    "  A[Start] --> B{Is it ok?}",
    "  B -->|Yes| C([Done]); B -- No --> D[(Store)] -.-> A",
    "  E & F ==> C",
    '  my-node["Say ""hi""<br>twice"] --- A',
    "  subgraph S [Group one]",
    "    E",
    "  end",
    "  classDef x fill:#f00",
    "  A -->",
  ].join("\n"));
  assert.ok(chart);
  assert.equal(chart.direction, "LR");
  assert.deepEqual(chart.nodes.map((node) => [node.id, node.shape]), [
    ["A", "rect"], ["B", "diamond"], ["C", "stadium"], ["D", "cylinder"], ["E", "rect"], ["F", "rect"], ["my-node", "rect"]]);
  assert.equal(chart.nodes[6].label, 'Say ""hi""\ntwice');
  assert.deepEqual(chart.edges.map((edge) => `${edge.from}${edge.line[0]}${edge.end === "arrow" ? ">" : "-"}${edge.to}:${edge.label ?? ""}`),
    ["As>B:", "Bs>C:Yes", "Bs>D:No", "Dd>A:", "Et>C:", "Ft>C:", "my-nodes-A:"]);
  assert.deepEqual(chart.groups, [{ id: "S", label: "Group one", nodes: ["E"] }]);
  assert.equal(chart.skipped.length, 2);
  assert.match(chart.skipped.join(" "), /does not read: A -->/);
  assert.match(chart.skipped.join(" "), /Styles are not applied/);

  const layout = layoutFlowchart(chart);
  const at = (id: string) => layout.nodes.find((node) => node.id === id)!;
  // Left to right: every forward edge goes right; the cycle back to A is kept.
  assert.ok(at("A").x < at("B").x && at("B").x < at("C").x && at("B").x < at("D").x);
  for (const a of layout.nodes) for (const b of layout.nodes) {
    if (a === b) continue;
    const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    assert.ok(apart, `${a.id} overlaps ${b.id}`);
  }
  for (const node of layout.nodes) {
    assert.ok(node.x >= 0 && node.y >= 0 && node.x + node.width <= layout.width && node.y + node.height <= layout.height);
  }
  // An edge starts on its node's border.
  const edge = layout.edges[0];
  assert.ok(Math.abs(edge.points[0].x - (at("A").x + at("A").width)) < 0.01);
  // An edge out of a diamond starts on the diamond, not its bounding box.
  const diamond = at("B");
  const out = layout.edges[1].points[0];
  const reach = Math.abs(out.x - (diamond.x + diamond.width / 2)) / (diamond.width / 2)
    + Math.abs(out.y - (diamond.y + diamond.height / 2)) / (diamond.height / 2);
  assert.ok(Math.abs(reach - 1) < 1e-6, String(reach));
  // Top to bottom by default; another diagram kind is not a flowchart.
  const down = layoutFlowchart(parseFlowchart("graph\nX-->Y")!);
  assert.ok(down.nodes[0].y < down.nodes[1].y);
  assert.equal(parseFlowchart("sequenceDiagram\nA->>B: hi"), null);
  assert.equal(diagramKind("%% x\nsequenceDiagram\nA->>B: hi"), "sequenceDiagram");
});

test("Mermaid: semicolons in labels, entities, subgraph links, shapes, ends, and limits (Iris's review)", async () => {
  const { parseFlowchart, layoutFlowchart, tooLarge } = await import("../src/mermaid.ts");
  const brief = (code: string) => {
    const chart = parseFlowchart(code)!;
    return {
      nodes: chart.nodes.map((node) => `${node.id}:${node.shape}:${node.label}`),
      edges: chart.edges.map((edge) => `${edge.from}${edge.fromGroup ? "*" : ""} ${edge.line} ${edge.start}/${edge.end} ${edge.to}${edge.toGroup ? "*" : ""}`),
      skipped: chart.skipped,
    };
  };
  assert.deepEqual(brief('flowchart LR\nA["A dec char:#9829;"] --> B; B --> C["one; two #quot;q#quot;"]'), {
    nodes: ["A:rect:A dec char:♥", "B:rect:B", 'C:rect:one; two "q"'],
    edges: ["A solid none/arrow B", "B solid none/arrow C"], skipped: [],
  });
  // Links to a subgraph join its box; no stray nodes named like it.
  const groups = parseFlowchart("flowchart TB\nsubgraph one\n  A-->B\nend\nsubgraph two\n  C-->D\nend\none-->two\nC-->one")!;
  assert.deepEqual(groups.nodes.map((node) => node.id), ["A", "B", "C", "D"]);
  assert.deepEqual(brief("flowchart TB\nsubgraph one\n  A-->B\nend\nsubgraph two\n  C-->D\nend\none-->two").edges.slice(2), ["one* solid none/arrow two*"]);
  const laid = layoutFlowchart(groups);
  const box = (id: string) => laid.groups.find((group) => group.id === id)!;
  const link = laid.edges.find((edge) => edge.fromGroup && edge.toGroup)!;
  assert.ok(Math.abs(link.points[0].y - (box("one").y + box("one").height)) < 0.01, "leaves the first box");
  assert.ok(Math.abs(link.points[1].y - box("two").y) < 0.01, "enters the second box");
  // Shapes, the @{ } form, double circles, and trapezoids.
  assert.deepEqual(brief('flowchart TD\nA@{ shape: diamond, label: "Decision" }\nZ@{ shape: bolt }\nD(((Stop)))\nE[/Christmas\\]\nF[\\Go shopping/]').nodes,
    ["A:diamond:Decision", "Z:rect:Z", "D:double-circle:Stop", "E:trapezoid:Christmas", "F:trapezoid-alt:Go shopping"]);
  // Circle, cross, both-way, and invisible links.
  assert.deepEqual(brief("flowchart LR\nA --o B\nB --x C\nA~~~D\nA o--o E\nA <--> G").edges, [
    "A solid none/circle B", "B solid none/cross C", "A invisible none/none D", "A solid circle/circle E", "A solid arrow/arrow G"]);
  // A line not read leaves nothing behind; accessibility lines are not nodes;
  // formatting, subgraph directions, front matter, and themes are named.
  const misc = parseFlowchart('---\ntitle: X\n---\n%%{init: {}}%%\nflowchart LR\naccTitle: Orders\nA["`**bold**`"] --> B["<b>x</b>"]\nQ --> R -->\nsubgraph outer\n subgraph inner\n  direction LR\n  P --> S\n end\nend')!;
  assert.deepEqual(misc.nodes.map((node) => node.label), ["bold", "x", "P", "S"]);
  assert.equal(misc.title, "Orders");
  assert.equal(misc.skipped.length, 6);
  // A nested subgraph's nodes are inside its parent's box.
  const nested = layoutFlowchart(misc);
  const [outer, inner] = [nested.groups.find((g) => g.id === "outer")!, nested.groups.find((g) => g.id === "inner")!];
  assert.ok(outer.x < inner.x && outer.y < inner.y && outer.x + outer.width > inner.x + inner.width);
  // A long chain lays out without deep recursion; too large is said in words.
  const chain = (n: number) => "flowchart LR\n" + Array.from({ length: n }, (_, i) => `N${i}-->N${i + 1}`).join("\n");
  assert.equal(layoutFlowchart(parseFlowchart(chain(399))!).nodes.length, 400);
  assert.match(tooLarge(parseFlowchart(chain(6000))!) ?? "", /6001 steps and 6000 links/);
  assert.throws(() => layoutFlowchart(parseFlowchart(chain(6000))!), /shown as text/);
  // Long links within the limits stay fast.
  const wide = chain(399) + "\n" + Array.from({ length: 800 }, (_, i) => `N${i % 5}-->N${399 - (i % 7)}`).join("\n");
  const started = performance.now();
  layoutFlowchart(parseFlowchart(wide)!);
  assert.ok(performance.now() - started < 1500, `${performance.now() - started} ms`);
});

/** A synthetic Obsidian Excalidraw note; its drawing was packed with LZ-String 1.5.0. */
const DRAWING_NOTE = (await import("node:fs")).readFileSync(new URL("./fixtures/Pump.excalidraw.md", import.meta.url), "utf8");

test("an Excalidraw note is unpacked and read; what is not drawn is named", async () => {
  const { isDrawing, drawingJson, parseDrawing, drawingBounds, decompressFromBase64 } = await import("../src/excalidraw.ts");
  assert.equal(isDrawing(DRAWING_NOTE), true);
  assert.equal(isDrawing("# Plain\n\nexcalidraw-plugin: no front matter\n"), false);
  const found = drawingJson(DRAWING_NOTE);
  assert.ok("json" in found);
  const drawing = parseDrawing(found.json);
  assert.deepEqual(drawing.elements.map((element) => `${element.type}:${element.id}`),
    ["rectangle:box", "text:label", "ellipse:oval", "arrow:arrow", "text:note"]);
  const [box, label, oval, arrow, note] = drawing.elements;
  assert.equal(box.fill, "#a5d8ff");
  assert.equal(box.rounded, true);
  assert.equal(oval.strokeStyle, "dashed");
  assert.ok(arrow.type === "arrow" && arrow.endArrow === "triangle" && arrow.startArrow === null);
  assert.ok(label.type === "text" && label.align === "center" && label.text === "Pump");
  assert.ok(note.type === "text" && note.text === "Check seals\nbefore winter");
  assert.equal(drawing.background, "#ffffff");
  assert.deepEqual(drawing.problems, ["The hand-drawn look is drawn with clean lines.", "Images are not shown."]);
  assert.deepEqual(drawingBounds(drawing.elements), { x: 0, y: 0, width: 460, height: 170 });
  // A plain json block, a missing block, and damaged data, in words.
  assert.deepEqual(drawingJson("## Drawing\n```json\n{\"elements\":[]}\n```\n"), { json: "{\"elements\":[]}" });
  assert.match((drawingJson("# Excalidraw Data\n") as { error: string }).error, /no drawing data/);
  assert.match((drawingJson("## Drawing\n```compressed-json\n!!!\n```\n") as { error: string }).error, /could not be unpacked/);
  assert.throws(() => parseDrawing("{}"), /no elements/);
  assert.equal(decompressFromBase64(""), "");
});
