import assert from "node:assert/strict";
import { test } from "node:test";
import { ATOM, ATOM_KEY, EditMapError, buildPlain, buildUnit, byteAt, cellStep, changes, closesFence, continuation, dressed, fenceBody, markKey, readings, shiftMap, tableStep, utf16At, type CharMap, type Step } from "../src/edit-map.ts";
import * as editMap from "../src/edit-map.ts";

type UnitLike = Parameters<typeof buildUnit>[1];
type TableUnit = Parameters<typeof tableStep>[1];

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The bytes of a synthetic note. */
function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

/** The mark spans of a map: characters and bytes only. */
const spans = (map: CharMap) => map.containers.map(({ from, to, start, end }) => ({ from, to, start, end }));

/** A unit with the given fields; content defaults to the whole unit. */
function unit(fields: { kind: string; start: number; end: number } & Partial<UnitLike>): UnitLike {
  return {
    content_start: fields.start,
    content_end: fields.end,
    hash: "h",
    inline: [],
    ordered: false,
    task: null,
    ...fields,
  } as UnitLike;
}

/** A table unit with its cell ranges (absolute bytes). */
function tableUnit(cells: { start: number; end: number }[][], end: number): TableUnit {
  return {
    kind: "table",
    start: 0,
    end,
    content_start: 0,
    content_end: end,
    hash: "t",
    inline: [],
    cells: cells.map((row) => row.map((cell) => ({ ...cell, inline: [] }))),
  } as unknown as TableUnit;
}

/** Applies one step to a note the way the core does: utf16 to bytes, every line break to `eol`. */
function applyStep(source: string, step: Step, eol: "\n" | "\r\n"): string {
  const bytes = bytesOf(source);
  const start = byteAt(bytes, step.startUtf16);
  const end = byteAt(bytes, step.endUtf16);
  const text = step.text.replace(/\r?\n/g, eol);
  return decoder.decode(bytes.subarray(0, start)) + text + decoder.decode(bytes.subarray(end));
}

/** A paragraph over the whole of `text` (no line ending) as one text node. */
function paragraph(text: string, hash = "p"): UnitLike {
  return unit({ kind: "paragraph", start: 0, end: bytesOf(text).length, hash, inline: [
    { t: "text", text, start: 0, end: bytesOf(text).length },
  ] });
}

test("utf16At and byteAt map ASCII, Zoë, emoji, BOM and CRLF", () => {
  assert.equal(utf16At(bytesOf("abc"), 2), 2);
  assert.equal(byteAt(bytesOf("abc"), 2), 2);
  const zoe = bytesOf("Zoë");
  assert.equal(utf16At(zoe, 4), 3);
  assert.equal(byteAt(zoe, 3), 4);
  const emoji = bytesOf("👩x");
  assert.equal(utf16At(emoji, 4), 2);
  assert.equal(utf16At(emoji, 5), 3);
  assert.equal(byteAt(emoji, 3), 5);
  const bom = bytesOf("﻿a");
  assert.equal(utf16At(bom, 3), 1);
  assert.equal(byteAt(bom, 1), 3);
  const crlf = bytesOf("a\r\nb");
  assert.equal(utf16At(crlf, 3), 2);
  assert.equal(byteAt(crlf, 2), 3);
  assert.equal(byteAt(crlf, 1), 1);
});

test("utf16At and byteAt refuse offsets inside a pair, a sequence, a CRLF or past the end", () => {
  const emoji = bytesOf("👩");
  assert.throws(() => byteAt(emoji, 1), { code: "invalid_offset" });
  assert.throws(() => utf16At(bytesOf("ë"), 1), { code: "invalid_offset" });
  assert.throws(() => utf16At(bytesOf("a\r\nb"), 2), { code: "invalid_offset" });
  assert.throws(() => utf16At(bytesOf("abc"), 4), { code: "invalid_offset" });
  assert.throws(() => byteAt(bytesOf("abc"), 4), { code: "invalid_offset" });
  assert.ok(new EditMapError("overlap") instanceof Error);
});

test("utf16At and byteAt round-trip every valid offset of a mixed note", () => {
  const bytes = bytesOf("a\r\nZoë👩﻿b\r\nc");
  const total = utf16At(bytes, bytes.length);
  let validBytes = 0;
  for (let byte = 0; byte <= bytes.length; byte += 1) {
    let unitsAt: number | null = null;
    try {
      unitsAt = utf16At(bytes, byte);
    } catch (error) {
      assert.ok(error instanceof EditMapError);
    }
    if (unitsAt === null) continue;
    validBytes += 1;
    assert.equal(byteAt(bytes, unitsAt), byte);
  }
  for (let u = 0; u <= total; u += 1) {
    let byte: number | null = null;
    try {
      byte = byteAt(bytes, u);
    } catch (error) {
      // The position between the two units of a surrogate pair has no byte.
      assert.ok(error instanceof EditMapError);
    }
    if (byte !== null) assert.equal(utf16At(bytes, byte), u);
  }
  assert.equal(total, 11);
  assert.equal(validBytes, 11);
});

test("markKey sorts by type and writes links with their href", () => {
  assert.equal(markKey([]), "");
  assert.equal(markKey([{ type: "strong" }, { type: "em" }]), "em+strong");
  assert.equal(markKey([{ type: "link", href: "https://a.example" }, { type: "code" }]), "code+link:https://a.example");
});

test("buildUnit maps a plain paragraph one character per byte", () => {
  const source = "Hello world";
  const { pieces, map } = buildUnit(bytesOf(source), paragraph(source));
  assert.deepEqual(pieces, [{ kind: "text", text: source, marks: [] }]);
  assert.equal(map.text, source);
  assert.deepEqual(map.left, [...Array(12).keys()]);
  assert.deepEqual(map.right, [...Array(12).keys()]);
  assert.deepEqual(spans(map), []);
});

test("buildUnit records strong and em containers and the gaps around their delimiters", () => {
  const source = "**bold** and *em*";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
    { t: "text", text: " and ", start: 8, end: 13 },
    { t: "em", children: [{ t: "text", text: "em", start: 14, end: 16 }], start: 13, end: 17 },
  ];
  const { pieces, map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 17, inline }));
  assert.equal(map.text, "bold and em");
  assert.deepEqual(map.marks.slice(0, 4), ["strong", "strong", "strong", "strong"]);
  assert.equal(map.marks[4], "");
  assert.equal(map.marks[9], "em");
  assert.deepEqual(spans(map), [
    { from: 0, to: 4, start: 0, end: 8 },
    { from: 9, to: 11, start: 13, end: 17 },
  ]);
  assert.deepEqual(map.right, [2, 3, 4, 5, 8, 9, 10, 11, 12, 14, 15, 17]);
  assert.deepEqual(map.left, [0, 3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 16]);
  assert.deepEqual(pieces[0], { kind: "text", text: "bold", marks: [{ type: "strong" }] });
});

test("buildUnit maps an escaped character to its raw span with the backslash", () => {
  const inline: UnitLike["inline"] = [{ t: "text", text: "a*b", start: 0, end: 4 }];
  const { map } = buildUnit(bytesOf("a\\*b"), unit({ kind: "paragraph", start: 0, end: 4, inline }));
  assert.equal(map.text, "a*b");
  assert.deepEqual(map.right, [0, 1, 3, 4]);
  assert.deepEqual(map.left, [0, 1, 3, 4]);
});

test("buildUnit treats a CRLF soft break as one space covering both bytes", () => {
  const source = "one\r\ntwo";
  const inline: UnitLike["inline"] = [{ t: "text", text: "one two", start: 0, end: 8 }];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 8, inline }));
  assert.equal(map.text, "one two");
  assert.equal(map.right[3], 3);
  assert.equal(map.left[4], 5);
  assert.equal(map.right[4], 5);
  assert.equal(map.right[7], 8);
});

test("buildUnit gives a link its href mark and a container over its text", () => {
  const source = "[ab](https://x.y)";
  const inline: UnitLike["inline"] = [{
    t: "link", href: "https://x.y", children: [{ t: "text", text: "ab", start: 1, end: 3 }], start: 0, end: 17,
  }];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 17, inline }));
  assert.equal(map.text, "ab");
  assert.equal(map.marks[0], "link:https://x.y");
  assert.deepEqual(spans(map), [{ from: 0, to: 2, start: 0, end: 17 }]);
});

test("buildUnit makes wikilinks and tags single read-only atoms", () => {
  const source = "[[N]] #t";
  const inline: UnitLike["inline"] = [
    { t: "wikilink", target: "N", label: "N", start: 0, end: 5 },
    { t: "text", text: " ", start: 5, end: 6 },
    { t: "tag", tag: "t", start: 6, end: 8 },
  ];
  const { pieces, map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 8, inline }));
  assert.equal(map.text, `${ATOM} ${ATOM}`);
  assert.deepEqual(map.marks, [ATOM_KEY, "", ATOM_KEY]);
  assert.deepEqual(map.right, [0, 5, 6, 8]);
  assert.deepEqual(map.left, [0, 5, 6, 8]);
  assert.equal(pieces[0].kind, "atom");
  assert.equal(pieces[2].kind, "atom");
});

test("buildUnit turns a text node that cannot be aligned into one atom piece", () => {
  const node: UnitLike["inline"][number] = { t: "text", text: "xyz", start: 0, end: 2 };
  const { pieces, map } = buildUnit(bytesOf("ab"), unit({ kind: "paragraph", start: 0, end: 2, inline: [node] }));
  assert.deepEqual(pieces, [{ kind: "atom", node }]);
  assert.equal(map.text, ATOM);
  assert.deepEqual(map.left, [0, 2]);
  assert.deepEqual(map.right, [0, 2]);
});

test("fenceBody reads the info string and a closed body without the break before the closing fence", () => {
  const source = "```js\r\ncode\r\n```\r\n";
  const fence = unit({ kind: "fence", start: 0, end: 18, content_start: 0, content_end: 16 });
  // "code" only: the CRLF before the closing fence is not part of the editable body.
  assert.deepEqual(fenceBody(bytesOf(source), fence), { start: 7, end: 11, info: "js", closed: true });
  const two = "```\nab\ncd\n```";
  const twoFence = unit({ kind: "fence", start: 0, end: two.length, content_start: 0, content_end: two.length });
  assert.deepEqual(fenceBody(bytesOf(two), twoFence), { start: 4, end: 9, info: "", closed: true });
});

test("fenceBody without a closing line runs to the end of the content", () => {
  const source = "```\r\nabc";
  const fence = unit({ kind: "fence", start: 0, end: 8 });
  assert.deepEqual(fenceBody(bytesOf(source), fence), { start: 5, end: 8, info: "", closed: false });
});

test("fenceBody of an empty closed fence is empty", () => {
  const source = "```\r\n```";
  const fence = unit({ kind: "fence", start: 0, end: 8 });
  assert.deepEqual(fenceBody(bytesOf(source), fence), { start: 5, end: 5, info: "", closed: true });
});

test("fenceBody without any line ending has an empty body", () => {
  const source = "```js";
  const fence = unit({ kind: "fence", start: 0, end: 5 });
  assert.deepEqual(fenceBody(bytesOf(source), fence), { start: 5, end: 5, info: "js", closed: false });
});

test("buildPlain maps CRLF to one newline and a surrogate pair to two units", () => {
  const { pieces, map } = buildPlain(bytesOf("a\r\n👩"), 0, 7);
  assert.equal(map.text, "a\n👩");
  assert.deepEqual(map.marks, ["", "", "", ""]);
  assert.deepEqual(map.right, [0, 1, 3, NaN, 7]);
  assert.deepEqual(map.left, [0, 1, 3, NaN, 7]);
  assert.deepEqual(spans(map), []);
  assert.equal(pieces.length, 1);
});

test("changes reports insertions, deletions and replacements in order", () => {
  const none = (text: string) => text.split("").map(() => "");
  assert.deepEqual(changes("ab", none("ab"), "aXb", none("aXb")), [{ from: 1, to: 1, newFrom: 1, newTo: 2 }]);
  assert.deepEqual(changes("abc", none("abc"), "ac", none("ac")), [{ from: 1, to: 2, newFrom: 1, newTo: 1 }]);
  assert.deepEqual(changes("cat", none("cat"), "cot", none("cot")), [{ from: 1, to: 2, newFrom: 1, newTo: 2 }]);
  assert.deepEqual(changes("a", [""], "a", ["strong"]), [{ from: 0, to: 1, newFrom: 0, newTo: 1 }]);
  assert.deepEqual(changes("ab", ["", ""], "ab", ["", ""]), []);
});

test("changes keeps a surrogate pair whole inside one hunk", () => {
  const marks = (text: string) => text.split("").map(() => "");
  assert.deepEqual(
    changes("👩x", marks("👩x"), "👧x", marks("👧x")),
    [{ from: 0, to: 2, newFrom: 0, newTo: 2 }],
  );
});

test("shiftMap moves every byte, including container bounds", () => {
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "b", start: 2, end: 3 }], start: 0, end: 5 },
  ];
  const { map } = buildUnit(bytesOf("**b**"), unit({ kind: "paragraph", start: 0, end: 5, inline }));
  const moved = shiftMap(map, 3);
  assert.deepEqual(spans(moved), [{ from: 0, to: 1, start: 3, end: 8 }]);
  assert.deepEqual(moved.left, map.left.map((v) => v + 3));
  assert.deepEqual(moved.right, map.right.map((v) => v + 3));
  assert.equal(moved.text, map.text);
});

test("continuation keeps indentation and bullets and advances numbers and tasks", () => {
  assert.equal(continuation("- "), "- ");
  assert.equal(continuation("  * [x] "), "  * [ ] ");
  assert.equal(continuation("9. "), "10. ");
  assert.equal(continuation("3) [ ] "), "4) [ ] ");
});

test("cellStep writes into an empty cell after its one space", () => {
  const source = "|  |";
  const step = cellStep(bytesOf(source), unit({ kind: "table", hash: "t", start: 0, end: 4 }), { start: 1, end: 1 }, "1");
  assert.deepEqual(step, { unitHash: "t", startUtf16: 2, endUtf16: 2, text: "1" });
  assert.equal(applyStep(source, step, "\n"), "| 1 |");
});

test("tableStep applies each operation to the whole table text", () => {
  const source = "| Part | Qty |\r\n|:--|--:|\r\n| Valve | 2 |\r\n| Pump |  |\r\n";
  const cells = [
    [{ start: 2, end: 6 }, { start: 9, end: 12 }],
    [{ start: 29, end: 34 }, { start: 37, end: 38 }],
    [{ start: 44, end: 48 }, { start: 50, end: 50 }],
  ];
  const table = tableUnit(cells, source.length);
  const bytes = bytesOf(source);
  const run = (op: Parameters<typeof tableStep>[2]) => {
    const step = tableStep(bytes, table, op);
    return step === null ? null : applyStep(source, step, "\r\n");
  };

  assert.equal(
    run({ kind: "addRow" }),
    "| Part | Qty |\r\n|:--|--:|\r\n| Valve | 2 |\r\n| Pump |  |\r\n|   |   |\r\n",
  );
  assert.equal(run({ kind: "removeRow", row: 1 }), "| Part | Qty |\r\n|:--|--:|\r\n| Pump |  |\r\n");
  assert.equal(run({ kind: "removeRow", row: 0 }), null);
  assert.equal(run({ kind: "removeRow", row: 3 }), null);
  assert.equal(
    run({ kind: "addColumn" }),
    "| Part | Qty |   |\r\n|:--|--:| --- |\r\n| Valve | 2 |   |\r\n| Pump |  |   |\r\n",
  );
  assert.equal(run({ kind: "removeColumn", column: 0 }), "| Qty |\r\n|--:|\r\n| 2 |\r\n|   |\r\n");
  assert.equal(run({ kind: "removeColumn", column: 1 }), "| Part |\r\n|:--|\r\n| Valve |\r\n| Pump  |\r\n");
  assert.equal(run({ kind: "removeColumn", column: 2 }), null);
});

test("tableStep refuses to remove the only column", () => {
  const source = "| a |\r\n|---|\r\n";
  const table = tableUnit([[{ start: 2, end: 3 }]], source.length);
  assert.equal(tableStep(bytesOf(source), table, { kind: "removeColumn", column: 0 }), null);
});

test("tableStep adds a row after a last line without a line ending, without adding one to the new row", () => {
  const source = "| a |\r\n|---|\r\n| b |";
  const table = tableUnit([[{ start: 2, end: 3 }], [{ start: 16, end: 17 }]], source.length);
  const step = tableStep(bytesOf(source), table, { kind: "addRow" });
  assert.ok(step);
  assert.equal(applyStep(source, step, "\r\n"), "| a |\r\n|---|\r\n| b |\r\n|   |");
});

// A formatting command changes the marks and leaves the text alone. These
// pin the Markdown delimiters that must reach the file; the toolbar used to
// write the same text back with no marks at all.
test("shiftMap moves every byte a mark span knows, so a mark can still be opened again after a save above it", () => {
  const bytes = bytesOf("[a](u) `b`");
  const { map } = buildUnit(bytes, unit({ kind: "paragraph", start: 0, end: 10, inline: [
    { t: "link", href: "u", children: [{ t: "text", text: "a", start: 1, end: 2 }], start: 0, end: 6 },
    { t: "text", text: " ", start: 6, end: 7 }, { t: "code", text: "b", start: 7, end: 10 },
  ] }));
  const moved = shiftMap(map, 5);
  map.containers.forEach((each, i) => {
    const after = moved.containers[i];
    assert.equal(after.type, each.type);
    assert.equal(after.href, each.href);
    for (const key of ["start", "end", "openEnd", "closeStart", "syntaxStart", "syntaxEnd"] as const) {
      assert.equal(after[key], each[key] === undefined ? undefined : each[key]! + 5, key);
    }
  });
});

const shownOf = (kind: string, source: string, contentStart = 0) => {
  const end = bytesOf(source).length;
  return buildUnit(bytesOf(source), unit({ kind, start: 0, end, content_start: contentStart, content_end: end,
    inline: [{ t: "text", text: source.slice(contentStart), start: contentStart, end }] }));
};

test("HTML tags and entities are read, never shown", () => {
  const { pieces, map } = shownOf("paragraph", "H<sub>2</sub>O &amp; x");
  assert.equal(map.text, `H2O ${ATOM} x`);
  assert.deepEqual(pieces[1], { kind: "atom", node: { t: "glyph", text: "&", start: 0, end: 0 }, marks: [] });
  assert.deepEqual(dressed(bytesOf("H<sub>2</sub>O &amp; x"), map), [{ from: 1, to: 2, tag: "sub" }]);
  assert.equal(shownOf("paragraph", "List<String> a < b").map.text, "List<String> a < b", "only what dresses words is a tag");
  assert.equal(readings("a &nosuch; b").length, 0);
});

test("a block's id and a heading's closing marks are not part of its text", () => {
  assert.equal(shownOf("paragraph", "words ^my-id").map.text, "words");
  const { map } = shownOf("heading", "## Head ##", 3);
  assert.equal(map.text, "Head");
  assert.equal(map.right[4], 7, "typing at the end goes before the closing marks");
  assert.equal(shownOf("heading", "## C#", 3).map.text, "C#");
});

test("a code block is closed only by its own fence", () => {
  assert.equal(closesFence("~~~", "```"), false);
  assert.equal(closesFence("````js", "```"), false);
  assert.equal(closesFence("```js", "````"), true);
  assert.equal(closesFence("  ~~~", "~~~ "), true);
  for (const [source, code] of [["~~~\ncode\n```", "code\n```"], ["````\ncode\n```", "code\n```"], ["~~~\ncode\n~~~", "code"]]) {
    const bytes = new TextEncoder().encode(source);
    const body = fenceBody(bytes, { kind: "fence", content_start: 0, content_end: bytes.length } as Parameters<typeof fenceBody>[1]);
    assert.equal(new TextDecoder().decode(bytes.subarray(body.start, body.end)), code);
  }
});

test("an escaped backslash is one character with both its bytes", () => {
  const bytes = bytesOf("a \\\\ b");
  const { map } = buildUnit(bytes, { kind: "paragraph", content_start: 0, content_end: 6, start: 0, end: 6,
    inline: [{ t: "text", text: "a \\ b", start: 0, end: 6 }] } as unknown as UnitLike);
  assert.deepEqual([map.text, map.left, map.right], ["a \\ b", [0, 1, 2, 4, 5, 6], [0, 1, 2, 4, 5, 6]]);
});
