import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ATOM, ATOM_KEY, EditMapError, appendEdit, buildPlain, buildUnit, byteAt, cellStep, changes, continuation,
  crossUnitSteps, deleteBytes, enterStep, fenceBody, insertByte, joinNextSteps, joinSteps, markKey, matchPending, matchSavedPending, planUnit, rebaseMap,
  shiftMap, tableStep, utf16At, type CharMap, type Step,
} from "../src/edit-map.ts";
import * as editMap from "../src/edit-map.ts";

type UnitLike = Parameters<typeof buildUnit>[1];
type TableUnit = Parameters<typeof tableStep>[1];

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The bytes of a synthetic note. */
function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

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

/** Applies several steps (positions in the original note) from the last to the first. */
function applySteps(source: string, steps: Step[], eol: "\n" | "\r\n"): string {
  const ordered = [...steps].sort((a, b) => b.startUtf16 - a.startUtf16 || b.endUtf16 - a.endUtf16);
  return ordered.reduce((note, step) => applyStep(note, step, eol), source);
}

/** A paragraph over the whole of `text` (no line ending) as one text node. */
function paragraph(text: string, hash = "p"): UnitLike {
  return unit({ kind: "paragraph", start: 0, end: bytesOf(text).length, hash, inline: [
    { t: "text", text, start: 0, end: bytesOf(text).length },
  ] });
}

const TEXT_KINDS = new Set(["paragraph", "heading", "list_paragraph", "list_item", "quote"]);
const isText = (u: UnitLike): boolean => TEXT_KINDS.has(u.kind);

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
  assert.deepEqual(map.containers, []);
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
  assert.deepEqual(map.containers, [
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

test("buildUnit skips the quote marker after a soft break, so typing lands after it", () => {
  const source = "> a\r\n> b";
  const inline: UnitLike["inline"] = [{ t: "text", text: "a b", start: 2, end: 8 }];
  const quote = unit({ kind: "quote", start: 0, end: 8, content_start: 2, content_end: 8, inline });
  const { pieces, map } = buildUnit(bytesOf(source), quote);
  assert.deepEqual(pieces, [{ kind: "text", text: "a b", marks: [] }]);
  assert.deepEqual(map.right, [2, 3, 7, 8]);
  assert.deepEqual(map.left, [2, 3, 5, 8]);
  assert.equal(insertByte(map, 2, ""), 7);
});

test("buildUnit maps a code span with its backticks as gaps and records a code container", () => {
  const source = "`x` and y";
  const inline: UnitLike["inline"] = [
    { t: "code", text: "x", start: 0, end: 3 },
    { t: "text", text: " and y", start: 3, end: 9 },
  ];
  const { pieces, map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 9, inline }));
  assert.equal(map.text, "x and y");
  assert.equal(map.marks[0], "code");
  // The container covers only the editable content; the backticks are kept as
  // syntax and put back by markSplit when a break lands inside the span.
  assert.deepEqual(map.containers, [{
    from: 0, to: 1, start: 1, end: 2, syntaxStart: 0, syntaxEnd: 3,
  }]);
  assert.deepEqual(pieces[0], { kind: "text", text: "x", marks: [{ type: "code" }] });
  assert.deepEqual(map.right.slice(0, 2), [1, 3]);
});

test("buildUnit gives a link its href mark and a container over its text", () => {
  const source = "[ab](https://x.y)";
  const inline: UnitLike["inline"] = [{
    t: "link", href: "https://x.y", children: [{ t: "text", text: "ab", start: 1, end: 3 }], start: 0, end: 17,
  }];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 17, inline }));
  assert.equal(map.text, "ab");
  assert.equal(map.marks[0], "link:https://x.y");
  assert.deepEqual(map.containers, [{ from: 0, to: 2, start: 0, end: 17 }]);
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
  assert.deepEqual(map.containers, []);
  assert.equal(pieces.length, 1);
});

test("insertByte: plain text after a bold run goes after its closing delimiters", () => {
  // "a **b** c": the bold run is the characters 2..3.
  const source = "a **b** c";
  const inline: UnitLike["inline"] = [
    { t: "text", text: "a ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "b", start: 4, end: 5 }], start: 2, end: 7 },
    { t: "text", text: " c", start: 7, end: 9 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 9, inline }));
  assert.equal(insertByte(map, 3, ""), 7);
  assert.equal(insertByte(map, 3, "strong"), 5);
  assert.equal(insertByte(map, 2, "strong"), 4);
});

test("insertByte at position 0 goes before a bold run, or inside it with the same key", () => {
  const source = "**b** c";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "b", start: 2, end: 3 }], start: 0, end: 5 },
    { t: "text", text: " c", start: 5, end: 7 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 7, inline }));
  assert.equal(insertByte(map, 0, ""), 0);
  assert.equal(insertByte(map, 0, "strong"), 2);
});

test("insertByte at the edge of a container with another key goes past the closing delimiters", () => {
  const source = "**b**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "b", start: 2, end: 3 }], start: 0, end: 5 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 5, inline }));
  assert.equal(insertByte(map, 1, "em"), 5);
});

test("insertByte throws invalid_offset past the end of the map", () => {
  const { map } = buildUnit(bytesOf("ab"), paragraph("ab"));
  assert.throws(() => insertByte(map, 3, ""), { code: "invalid_offset" });
});

test("deleteBytes removes the delimiters of a bold run whose text is all deleted", () => {
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
  ];
  const { map } = buildUnit(bytesOf("**bold**"), unit({ kind: "paragraph", start: 0, end: 8, inline }));
  assert.deepEqual(deleteBytes(map, 0, 4), [0, 8]);
});

test("deleteBytes keeps the delimiters when only part of a bold run is deleted", () => {
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
  ];
  const { map } = buildUnit(bytesOf("**bold**"), unit({ kind: "paragraph", start: 0, end: 8, inline }));
  assert.deepEqual(deleteBytes(map, 0, 2), [2, 4]);
});

test("deleteBytes does not extend across a boundary between two links with the same href", () => {
  // "[a](u)[b](u)": deleting "a" must not eat the second link's opening "[".
  const source = "[a](u)[b](u)";
  const inline: UnitLike["inline"] = [
    { t: "link", href: "u", children: [{ t: "text", text: "a", start: 1, end: 2 }], start: 0, end: 6 },
    { t: "link", href: "u", children: [{ t: "text", text: "b", start: 7, end: 8 }], start: 6, end: 12 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 12, inline }));
  assert.deepEqual(deleteBytes(map, 0, 1), [0, 6]);
});

test("deleteBytes does not extend across a boundary between two adjacent strong nodes", () => {
  const source = "**a****b**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "a", start: 2, end: 3 }], start: 0, end: 5 },
    { t: "strong", children: [{ t: "text", text: "b", start: 7, end: 8 }], start: 5, end: 10 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 10, inline }));
  assert.deepEqual(deleteBytes(map, 0, 1), [0, 5]);
});

test("deleteBytes of a soft-break space in a quote also removes the next line's marker", () => {
  const inline: UnitLike["inline"] = [{ t: "text", text: "a b", start: 2, end: 8 }];
  const quote = unit({ kind: "quote", start: 0, end: 8, content_start: 2, content_end: 8, inline });
  const { map } = buildUnit(bytesOf("> a\r\n> b"), quote);
  assert.deepEqual(deleteBytes(map, 1, 2), [3, 7]);
});

test("deleteBytes throws invalid_offset when a deletion splits a surrogate pair", () => {
  const { map } = buildUnit(bytesOf("👩"), paragraph("👩"));
  assert.throws(() => deleteBytes(map, 0, 1), { code: "invalid_offset" });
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

test("planUnit types at the end of a CRLF paragraph before its line break", () => {
  const source = "Hi\r\n";
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 4, inline: [
    { t: "text", text: "Hi", start: 0, end: 2 },
  ] }));
  const { steps } = planUnit(bytesOf(source), "h", map, "Hi!", ["", "", ""]);
  assert.deepEqual(steps, [{ unitHash: "h", startUtf16: 2, endUtf16: 2, text: "!" }]);
  assert.equal(applyStep(source, steps[0], "\r\n"), "Hi!\r\n");
});

test("planUnit replaces a word as one step over its bytes", () => {
  const source = "one two";
  const { map } = buildUnit(bytesOf(source), paragraph(source));
  const newText = "one three";
  const { steps, planned } = planUnit(bytesOf(source), "p", map, newText, newText.split("").map(() => ""));
  assert.deepEqual(steps, [{ unitHash: "p", startUtf16: 5, endUtf16: 7, text: "hree" }]);
  assert.equal(planned.length, 1);
  assert.equal(applyStep(source, steps[0], "\n"), "one three");
});

test("planUnit deletes a whole wikilink when its atom is removed", () => {
  const source = "See [[Note]] now";
  const inline: UnitLike["inline"] = [
    { t: "text", text: "See ", start: 0, end: 4 },
    { t: "wikilink", target: "Note", label: "Note", start: 4, end: 12 },
    { t: "text", text: " now", start: 12, end: 16 },
  ];
  const { map } = buildUnit(bytesOf(source), unit({ kind: "paragraph", start: 0, end: 16, inline }));
  const newText = "See  now";
  const { steps } = planUnit(bytesOf(source), "p", map, newText, newText.split("").map(() => ""));
  assert.deepEqual(steps, [{ unitHash: "p", startUtf16: 4, endUtf16: 12, text: "" }]);
  assert.equal(applyStep(source, steps[0], "\n"), "See  now");
});

test("planUnit refuses an inserted atom", () => {
  const { map } = buildUnit(bytesOf("ab"), paragraph("ab"));
  const newText = `a${ATOM}b`;
  assert.throws(() => planUnit(bytesOf("ab"), "p", map, newText, ["", "", ""]), { code: "atom_inserted" });
});

test("planUnit merges two insertions at one byte into one step", () => {
  // A hand-built map whose two insertion points share one byte (zero-width characters).
  const map: CharMap = { text: "ab", marks: ["", ""], left: [0, 0, 2], right: [0, 0, 2], containers: [] };
  const newText = "XaYb";
  const { steps, planned } = planUnit(bytesOf("ab"), "p", map, newText, ["", "", "", ""]);
  assert.equal(planned.length, 2);
  assert.deepEqual(steps, [{ unitHash: "p", startUtf16: 0, endUtf16: 0, text: "XY" }]);
});

test("rebaseMap after typing into a bold run equals the map of the new unit", () => {
  const source = "x **bo** y";
  const inline: UnitLike["inline"] = [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "bo", start: 4, end: 6 }], start: 2, end: 8 },
    { t: "text", text: " y", start: 8, end: 10 },
  ];
  const oldUnit = unit({ kind: "paragraph", start: 0, end: 10, inline });
  const { map } = buildUnit(bytesOf(source), oldUnit);
  const newText = "x bol y";
  const newMarks = ["", "", "strong", "strong", "strong", "", ""];
  const { steps, planned } = planUnit(bytesOf(source), "p", map, newText, newMarks);
  assert.deepEqual(steps, [{ unitHash: "p", startUtf16: 6, endUtf16: 6, text: "l" }]);
  const rebased = rebaseMap(map, planned, newMarks, "\n");

  const newSource = applyStep(source, steps[0], "\n");
  assert.equal(newSource, "x **bol** y");
  const newInline: UnitLike["inline"] = [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "bol", start: 4, end: 7 }], start: 2, end: 9 },
    { t: "text", text: " y", start: 9, end: 11 },
  ];
  const expected = buildUnit(bytesOf(newSource), unit({ kind: "paragraph", start: 0, end: 11, inline: newInline })).map;
  assert.equal(rebased.text, expected.text);
  assert.deepEqual(rebased.marks, expected.marks);
  assert.deepEqual(rebased.left, expected.left);
  assert.deepEqual(rebased.right, expected.right);
  assert.deepEqual(rebased.containers, expected.containers);
});

test("rebaseMap writes a CRLF line break as two bytes", () => {
  const map = buildUnit(bytesOf("ab"), paragraph("ab")).map;
  const newText = "a\nb";
  const { planned } = planUnit(bytesOf("ab"), "p", map, newText, ["", "", ""]);
  const rebased = rebaseMap(map, planned, ["", "", ""], "\r\n");
  assert.equal(rebased.text, "a\nb");
  assert.deepEqual(rebased.left, [0, 1, 3, 4]);
  assert.deepEqual(rebased.right, [0, 1, 3, 4]);
});

test("shiftMap moves every byte, including container bounds", () => {
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "b", start: 2, end: 3 }], start: 0, end: 5 },
  ];
  const { map } = buildUnit(bytesOf("**b**"), unit({ kind: "paragraph", start: 0, end: 5, inline }));
  const moved = shiftMap(map, 3);
  assert.deepEqual(moved.containers, [{ from: 0, to: 1, start: 3, end: 8 }]);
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

test("enterStep splits a paragraph with a blank line at the right utf16 offset of a CRLF note with a BOM", () => {
  const source = "﻿Hello\r\nWorld\r\n";
  const para = unit({ kind: "paragraph", hash: "p", start: 3, end: 17, content_start: 3, content_end: 15, inline: [
    { t: "text", text: "Hello World", start: 3, end: 15 },
  ] });
  const bytes = bytesOf(source);
  const { map } = buildUnit(bytes, para);
  assert.deepEqual(enterStep(bytes, para, map, 2, ""), {
    unitHash: "p", startUtf16: 3, endUtf16: 3, text: "\n\n",
  });
});

test("enterStep on a checked list item continues it with an unchecked box", () => {
  const source = "- [x] task";
  const item = unit({ kind: "list_item", hash: "i", start: 0, end: 10, content_start: 6, content_end: 10, inline: [
    { t: "text", text: "task", start: 6, end: 10 },
  ] });
  const bytes = bytesOf(source);
  const { map } = buildUnit(bytes, item);
  assert.deepEqual(enterStep(bytes, item, map, 4, ""), {
    unitHash: "i", startUtf16: 10, endUtf16: 10, text: "\n- [ ] ",
  });
});

test("enterStep on a quote and on a heading", () => {
  const quote = unit({ kind: "quote", hash: "q", start: 0, end: 5, content_start: 2, content_end: 5, inline: [
    { t: "text", text: "abc", start: 2, end: 5 },
  ] });
  const quoteBytes = bytesOf("> abc");
  const quoteMap = buildUnit(quoteBytes, quote).map;
  assert.equal(enterStep(quoteBytes, quote, quoteMap, 3, "").text, "\n> ");

  const heading = unit({ kind: "heading", hash: "h", start: 0, end: 5, content_start: 2, content_end: 5, inline: [
    { t: "text", text: "abc", start: 2, end: 5 },
  ] });
  const headingBytes = bytesOf("# abc");
  const headingMap = buildUnit(headingBytes, heading).map;
  assert.equal(enterStep(headingBytes, heading, headingMap, 3, "").text, "\n\n");
});

test("enterStep closes and reopens a strong mark around the break", () => {
  const source = "x **bold** y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 12, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "bold", start: 4, end: 8 }], start: 2, end: 10 },
    { t: "text", text: " y", start: 10, end: 12 },
  ] });
  const bytes = bytesOf(source);
  const step = enterStep(bytes, para, buildUnit(bytes, para).map, 4, "");
  assert.equal(step.text, "**\n\n**");
  assert.equal(applyStep(source, step, "\n"), "x **bo**\n\n**ld** y");
});

test("enterStep closes and reopens an em mark around the break", () => {
  const source = "x *bold* y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 10, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "em", children: [{ t: "text", text: "bold", start: 3, end: 7 }], start: 2, end: 8 },
    { t: "text", text: " y", start: 8, end: 10 },
  ] });
  const bytes = bytesOf(source);
  const step = enterStep(bytes, para, buildUnit(bytes, para).map, 4, "");
  assert.equal(applyStep(source, step, "\n"), "x *bo*\n\n*ld* y");
});

test("enterStep closes and reopens a link around the break, keeping its href", () => {
  const source = "x [bold](u) y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 13, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "link", href: "u", children: [{ t: "text", text: "bold", start: 3, end: 7 }], start: 2, end: 11 },
    { t: "text", text: " y", start: 11, end: 13 },
  ] });
  const bytes = bytesOf(source);
  const step = enterStep(bytes, para, buildUnit(bytes, para).map, 4, "");
  assert.equal(applyStep(source, step, "\n"), "x [bo](u)\n\n[ld](u) y");
});

test("enterStep closes and reopens a code span around the break", () => {
  const source = "x `bold` y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 10, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "code", text: "bold", start: 2, end: 8 },
    { t: "text", text: " y", start: 8, end: 10 },
  ] });
  const bytes = bytesOf(source);
  const step = enterStep(bytes, para, buildUnit(bytes, para).map, 4, "");
  assert.equal(applyStep(source, step, "\n"), "x `bo`\n\n`ld` y");
});

test("planUnit writes an unmarked break inside a bold run as one close/reopen patch", () => {
  const source = "x **bold** y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 12, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "bold", start: 4, end: 8 }], start: 2, end: 10 },
    { t: "text", text: " y", start: 10, end: 12 },
  ] });
  const bytes = bytesOf(source);
  const map = buildUnit(bytes, para).map;
  const newText = "x bo\n\nld y";
  const newMarks = ["", "", "strong", "strong", "", "", "strong", "strong", "", ""];
  const { steps, planned } = planUnit(bytes, "p", map, newText, newMarks);
  assert.deepEqual(steps, [{ unitHash: "p", startUtf16: 6, endUtf16: 6, text: "**\n\n**" }]);
  assert.equal(applyStep(source, steps[0], "\n"), "x **bo**\n\n**ld** y");
  assert.equal(planned[0].text, "\n\n");
});

test("planUnit then rebaseMap put the caret after the reopened mark, so the next key lands in the split run", () => {
  const source = "x **bold** y";
  const para = unit({ kind: "paragraph", hash: "p", start: 0, end: 12, inline: [
    { t: "text", text: "x ", start: 0, end: 2 },
    { t: "strong", children: [{ t: "text", text: "bold", start: 4, end: 8 }], start: 2, end: 10 },
    { t: "text", text: " y", start: 10, end: 12 },
  ] });
  const bytes = bytesOf(source);
  const map = buildUnit(bytes, para).map;
  const newText = "x bo\n\nld y";
  const newMarks = ["", "", "strong", "strong", "", "", "strong", "strong", "", ""];
  const { steps, planned } = planUnit(bytes, "p", map, newText, newMarks);
  const saved = applyStep(source, steps[0], "\n");
  assert.equal(saved, "x **bo**\n\n**ld** y");
  const rebased = rebaseMap(map, planned, newMarks, "\n");
  assert.equal(rebased.text, newText);
  // The editor inserts only "\n\n"; the patch also writes "**" on each side.
  // Position 6 is the first character of "ld", at byte 12 (after the reopened mark).
  assert.equal(rebased.right[6], 12);
  assert.equal(rebased.left[6], 12);
  assert.equal(insertByte(rebased, 6, "strong"), 12);
  assert.equal(insertByte(rebased, 6, ""), 12);

  const savedBytes = bytesOf(saved);
  const second = unit({ kind: "paragraph", hash: "p2", start: 10, end: saved.length, inline: [
    { t: "strong", children: [{ t: "text", text: "ld", start: 12, end: 14 }], start: 10, end: 16 },
    { t: "text", text: " y", start: 16, end: 18 },
  ] });
  const map2 = buildUnit(savedBytes, second).map;
  const { steps: nextSteps } = planUnit(savedBytes, "p2", map2, "Xld y", ["strong", "strong", "strong", "", ""]);
  assert.deepEqual(nextSteps, [{ unitHash: "p2", startUtf16: 12, endUtf16: 12, text: "X" }]);
  assert.equal(applyStep(saved, nextSteps[0], "\n"), "x **bo**\n\n**Xld** y");
});

test("joinSteps joins a paragraph to the paragraph before it across a blank line", () => {
  const source = "A\r\n\r\nB\r\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 3, content_start: 0, content_end: 1 }),
    unit({ kind: "blank", hash: "b", start: 3, end: 5, content_start: 3, content_end: 3 }),
    unit({ kind: "paragraph", hash: "p2", start: 5, end: 8, content_start: 5, content_end: 6 }),
  ];
  const steps = joinSteps(bytesOf(source), units, 2, isText);
  assert.deepEqual(steps, [
    { unitHash: "p1", startUtf16: 1, endUtf16: 2, text: "" },
    { unitHash: "b", startUtf16: 2, endUtf16: 3, text: "" },
  ]);
  assert.equal(applySteps(source, steps!, "\r\n"), "AB\r\n");
});

test("joinSteps turns a heading after a paragraph into one join and one prefix step", () => {
  const source = "A\r\n# T\r\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 3, content_start: 0, content_end: 1 }),
    unit({ kind: "heading", hash: "h", start: 3, end: 8, content_start: 5, content_end: 6 }),
  ];
  const steps = joinSteps(bytesOf(source), units, 1, isText);
  assert.equal(steps?.length, 2);
  assert.equal(applySteps(source, steps!, "\r\n"), "AT\r\n");
});

test("joinSteps joins a list item to the item before it", () => {
  const source = "- a\r\n- b\r\n";
  const units = [
    unit({ kind: "list_item", hash: "i1", start: 0, end: 5, content_start: 2, content_end: 3 }),
    unit({ kind: "list_item", hash: "i2", start: 5, end: 10, content_start: 7, content_end: 8 }),
  ];
  const steps = joinSteps(bytesOf(source), units, 1, isText);
  assert.equal(steps?.length, 2);
  assert.equal(applySteps(source, steps!, "\r\n"), "- ab\r\n");
});

test("joinSteps after a table gives only the prefix step, or null without a prefix", () => {
  const source = "| a |\r\n|---|\r\nB\r\n# T\r\n";
  const table = unit({ kind: "table", hash: "t", start: 0, end: 14, content_start: 0, content_end: 12 });
  const paragraphAfter = unit({ kind: "paragraph", hash: "p", start: 14, end: 17, content_start: 14, content_end: 15 });
  const headingAfter = unit({ kind: "heading", hash: "h", start: 17, end: 22, content_start: 19, content_end: 20 });
  const bytes = bytesOf(source);
  assert.equal(joinSteps(bytes, [table, paragraphAfter], 1, isText), null);
  assert.deepEqual(joinSteps(bytes, [table, headingAfter], 1, isText), [
    { unitHash: "h", startUtf16: utf16At(bytes, 17), endUtf16: utf16At(bytes, 19), text: "" },
  ]);
});

test("joinNextSteps joins the next text unit into this one, and is null for a non-text next unit", () => {
  const source = "A\r\n\r\nB\r\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 3, content_start: 0, content_end: 1 }),
    unit({ kind: "blank", hash: "b", start: 3, end: 5, content_start: 3, content_end: 3 }),
    unit({ kind: "paragraph", hash: "p2", start: 5, end: 8, content_start: 5, content_end: 6 }),
  ];
  const steps = joinNextSteps(bytesOf(source), units, 0, isText);
  assert.equal(steps?.length, 2);
  assert.equal(applySteps(source, steps!, "\r\n"), "AB\r\n");
  const tableFirst = [
    unit({ kind: "table", hash: "t", start: 0, end: 5, content_start: 0, content_end: 4 }),
    unit({ kind: "paragraph", hash: "p", start: 5, end: 8, content_start: 5, content_end: 6 }),
  ];
  const nonText = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 3, content_start: 0, content_end: 1 }),
    unit({ kind: "table", hash: "t", start: 3, end: 8, content_start: 3, content_end: 7 }),
  ];
  assert.equal(joinNextSteps(bytesOf("| a |\r\n|x|\r\n"), nonText, 0, isText), null);
  assert.notEqual(joinNextSteps(bytesOf("| a |\r\nabc\r\n"), tableFirst, 0, isText), null);
});

test("appendEdit after the last paragraph of a CRLF note gives the closing text with LF", () => {
  const source = "# T\r\n\r\nBody\r\n";
  const heading = unit({ kind: "heading", hash: "h", start: 0, end: 5, content_start: 2, content_end: 3 });
  const blank = unit({ kind: "blank", hash: "b", start: 5, end: 7, content_start: 5, content_end: 5 });
  const body = unit({ kind: "paragraph", hash: "p", start: 7, end: 13, content_start: 7, content_end: 11 });
  const result = appendEdit(bytesOf(source), [heading, blank, body], body, "Closing line.");
  assert.deepEqual(result, { step: { unitHash: "p", startUtf16: 10, endUtf16: 10, text: "\nClosing line.\n" } });
  assert.equal(applySteps(source, [(result as { step: Step }).step], "\r\n"), "# T\r\n\r\nBody\r\n\r\nClosing line.\r\n");
});

test("appendEdit after a middle paragraph keeps the blank line that follows it", () => {
  const source = "A\r\n\r\nB\r\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 3, content_start: 0, content_end: 1 }),
    unit({ kind: "blank", hash: "b", start: 3, end: 5, content_start: 3, content_end: 3 }),
    unit({ kind: "paragraph", hash: "p2", start: 5, end: 8, content_start: 5, content_end: 6 }),
  ];
  const result = appendEdit(bytesOf(source), units, units[0], "New.");
  assert.ok("step" in result);
  assert.equal(applyStep(source, result.step, "\r\n"), "A\r\n\r\nNew.\r\n\r\nB\r\n");
});

test("appendEdit in an empty note is a patch at the start", () => {
  assert.deepEqual(appendEdit(new Uint8Array(0), [], null, "Hello"), {
    patch: { startByte: 0, endByte: 0, replacement: "Hello\n" },
  });
});

test("appendEdit in a frontmatter-only CRLF note is a patch with CRLF line endings", () => {
  const source = "---\r\ntitle: x\r\n---\r\n";
  const frontmatter = unit({ kind: "frontmatter", hash: "f", start: 0, end: source.length });
  assert.deepEqual(appendEdit(bytesOf(source), [frontmatter], null, "Body"), {
    patch: { startByte: source.length, endByte: source.length, replacement: "\r\nBody\r\n" },
  });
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

test("editing inside a code span next to bold keeps its backtick delimiters", () => {
  // A code span's node range includes its backticks. The editor's editable
  // text does not, so a plan must never replace the delimiters with typed text.
  const source = "awd``awdawdaw``**da**``wd``";
  const bytes = bytesOf(source);
  const at = (text: string, from = 0) => {
    const start = source.indexOf(text, from);
    return { start, end: start + text.length };
  };
  const unit = {
    kind: "paragraph", start: 0, end: source.length, content_start: 0, content_end: source.length,
    hash: "h", inline: [
      { t: "text", text: "awd", start: 0, end: 3 },
      { t: "code", text: "awdawdaw", ...at("``awdawdaw``") },
      { t: "strong", ...at("**da**"), children: [{ t: "text", text: "da", ...at("da", 14) }] },
      { t: "code", text: "wd", ...at("``wd``") },
    ],
  } as UnitLike;
  const { map } = buildUnit(bytes, unit);
  assert.equal(map.text, "awdawdawdawdawd");
  const after = `${map.text.slice(0, -2)}XX`;
  const { steps } = planUnit(bytes, "h", map, after, map.marks);
  const saved = applySteps(source, steps, "\n");
  assert.equal(saved, "awd``awdawdaw``**da**``XX``");
});

test("Enter between plain paragraphs keeps each typed line as its own block", () => {
  assert.equal(editMap.pendingSeparator(null), "\n\n", "plain paragraphs are separate blocks");
  assert.equal(editMap.pendingSeparator("list_item"), "\n", "task continuations stay in the list");
  assert.equal(editMap.pendingSeparator("quote"), "\n", "quote lines stay in the quote");
  assert.equal(editMap.pendingSeparator(null, "- typed item one"), "\n", "a typed list stays in one block");
  assert.equal(editMap.pendingSeparator(null, "plain text"), "\n\n");
  assert.equal(editMap.pendingSeparator(null, "```js"), "\n", "a fence body stays in the fence");
  assert.equal(editMap.pendingSeparator(null, "$$"), "\n", "math body stays in the block");

  const source = "alpha\n\nbeta\n\ngamma\n";
  const paras = ["alpha", "beta", "gamma"].map((text, i) => {
    const start = source.indexOf(text);
    return unit({
      kind: "paragraph", start, end: start + text.length,
      content_start: start, content_end: start + text.length,
      inline: [{ t: "text", text, start, end: start + text.length }],
    });
  });
  const match = matchPending(bytesOf(source), paras, "alpha\n\nbeta\n\ngamma", 0);
  assert.ok(match, "the saved paragraphs must be found, not reported as lost");
  assert.ok("units" in match, "three pending lines became three units");
  assert.deepEqual(match.units.map((item) => item.hash), paras.map((item) => item.hash));
});

test("matchSavedPending prefers the text typed during a save, but keeps the part that was written", () => {
  const saved = bytesOf("Base paragraph.\n\nFirst\n");
  const units = [
    unit({ kind: "paragraph", start: 0, end: 16, content_start: 0, content_end: 15, inline: [
      { t: "text", text: "Base paragraph.", start: 0, end: 15 },
    ] }),
    unit({ kind: "paragraph", start: 17, end: 23, content_start: 17, content_end: 22, inline: [
      { t: "text", text: "First", start: 17, end: 22 },
    ] }),
  ];
  // "First" was captured and saved; " second" was typed while the write was in flight.
  const stale = matchSavedPending(saved, units, "First", "First second", 16);
  assert.ok(stale);
  assert.equal(stale.unit.kind, "paragraph");
  assert.equal(stale.map.text, "First");
  assert.equal(stale.baseText, "First", "the in-flight text stays dirty in the editor");

  // On a retry the bytes can already hold the in-flight text; then it is saved.
  const currentBytes = bytesOf("Base paragraph.\n\nFirst second\n");
  const currentUnits = [
    units[0],
    unit({ kind: "paragraph", start: 17, end: 30, content_start: 17, content_end: 29, inline: [
      { t: "text", text: "First second", start: 17, end: 29 },
    ] }),
  ];
  const current = matchSavedPending(currentBytes, currentUnits, "First", "First second", 16);
  assert.ok(current);
  assert.equal(current.map.text, "First second");
  assert.equal(current.baseText, "First second");
});

test("matchPending matches the raw markdown a new paragraph typed into", () => {
  const heading = unit({ kind: "heading", start: 0, end: 7, content_start: 2, content_end: 7, inline: [
    { t: "text", text: "Title", start: 2, end: 7 },
  ] });
  const match = matchPending(bytesOf("# Title"), [heading], "# Title", 0);
  assert.ok(match);
  assert.equal(match.unit.kind, "heading");
  assert.equal(match.map.text, "Title");

  const item = unit({ kind: "list_item", start: 0, end: 7, content_start: 3, content_end: 7, ordered: true, inline: [
    { t: "text", text: "item", start: 3, end: 7 },
  ] });
  const ordered = matchPending(bytesOf("1. item"), [item], "1. item", 0);
  assert.ok(ordered);
  assert.equal(ordered.unit.kind, "list_item");
  assert.equal(ordered.unit.ordered, true);
});


test("matchPending finds a typed list whose Enter stayed in the pending text", () => {
  const source = "# Bullets\n\nBase para.\n\n- typed item one\ntyped item two\n";
  const items = [
    unit({ kind: "list_item", start: 23, end: 39, content_start: 25, content_end: 39, inline: [
      { t: "text", text: "typed item one", start: 25, end: 39 },
    ] }),
    unit({ kind: "list_paragraph", start: 40, end: 54, content_start: 40, content_end: 54, inline: [
      { t: "text", text: "typed item two", start: 40, end: 54 },
    ] }),
  ];
  const match = matchPending(bytesOf(source), items, "- typed item one\ntyped item two", 16);
  assert.ok(match, "the saved list item must be found, not discarded");
  assert.ok("units" in match, "the pending text saved as two units: item plus continuation");
  assert.deepEqual(match.units.map((u) => u.kind), ["list_item", "list_paragraph"]);
  assert.equal(match.map.text, "typed item one\ntyped item two");
});

test("matchPending finds a typed fence and a math block saved from a pending paragraph", () => {
  const fenceSource = "# B2\n\nBase.\n\n```js\nconst typed = 2;\n```\n";
  const fence = unit({ kind: "fence", start: 13, end: 38, content_start: 13, content_end: 38, inline: [] });
  const fenceMatch = matchPending(bytesOf(fenceSource), [fence], "```js\nconst typed = 2;", 9);
  assert.ok(fenceMatch, "the saved fence must be found, not discarded");
  assert.equal(fenceMatch.unit.kind, "fence");

  const mathSource = "# B2\n\nBase.\n\n$$\ny2typed\n$$\n";
  const math = unit({ kind: "math_block", start: 13, end: 27, content_start: 16, content_end: 25, inline: [
    { t: "text", text: "y2typed", start: 16, end: 25 },
  ] });
  const mathMatch = matchPending(bytesOf(mathSource), [math], "$$\ny2typed", 9);
  assert.ok(mathMatch, "the saved math block must be found, not discarded");
  assert.equal(mathMatch.unit.kind, "math_block");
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

test("crossUnitSteps deletes a selection spanning two paragraphs as one edit", () => {
  const source = "Alpha\r\n\r\nBeta\r\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 7, content_start: 0, content_end: 5 }),
    unit({ kind: "blank", hash: "b", start: 7, end: 9, content_start: 7, content_end: 7 }),
    unit({ kind: "paragraph", hash: "p2", start: 9, end: 15, content_start: 9, content_end: 13 }),
  ];
  units[0].inline = [{ t: "text", text: "Alpha", start: 0, end: 5 }];
  units[2].inline = [{ t: "text", text: "Beta", start: 9, end: 13 }];
  const bytes = bytesOf(source);
  const maps = [buildUnit(bytes, units[0]).map, buildUnit(bytes, units[2]).map];
  // From "lpha" in Alpha (visible offset 1) to "Be" in Beta (visible offset 2).
  const steps = crossUnitSteps(bytes, units, maps, 0, 1, 2, 2, "", isText);
  assert.ok(steps);
  assert.equal(applySteps(source, steps, "\r\n"), "Ata\r\n");
});

test("crossUnitSteps replaces a selection spanning three units with typed text", () => {
  const source = "One\n\nTwo\n\nThree\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 4, content_start: 0, content_end: 3 }),
    unit({ kind: "blank", hash: "b1", start: 4, end: 5, content_start: 4, content_end: 4 }),
    unit({ kind: "paragraph", hash: "p2", start: 5, end: 9, content_start: 5, content_end: 8 }),
    unit({ kind: "blank", hash: "b2", start: 9, end: 10, content_start: 9, content_end: 9 }),
    unit({ kind: "paragraph", hash: "p3", start: 10, end: 16, content_start: 10, content_end: 15 }),
  ];
  units[0].inline = [{ t: "text", text: "One", start: 0, end: 3 }];
  units[4].inline = [{ t: "text", text: "Three", start: 10, end: 15 }];
  const bytes = bytesOf(source);
  const maps = [buildUnit(bytes, units[0]).map, buildUnit(bytes, units[4]).map];
  const steps = crossUnitSteps(bytes, units, maps, 0, 1, 4, 3, " X ", isText);
  assert.ok(steps);
  assert.equal(applySteps(source, steps, "\n"), "O X ee\n");
});

test("crossUnitSteps refuses a selection touching a table or a fence", () => {
  const source = "A\n\n| a |\n|---|\n| b |\n\nB\n";
  const table = unit({ kind: "table", hash: "t", start: 3, end: 19, content_start: 3, content_end: 18 });
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 2, content_start: 0, content_end: 1 }),
    unit({ kind: "blank", hash: "b1", start: 2, end: 3, content_start: 2, content_end: 2 }),
    table,
    unit({ kind: "blank", hash: "b2", start: 19, end: 20, content_start: 19, content_end: 19 }),
    unit({ kind: "paragraph", hash: "p2", start: 20, end: 22, content_start: 20, content_end: 21 }),
  ];
  units[0].inline = [{ t: "text", text: "A", start: 0, end: 1 }];
  units[4].inline = [{ t: "text", text: "B", start: 20, end: 21 }];
  const bytes = bytesOf(source);
  const maps = [buildUnit(bytes, units[0]).map, buildUnit(bytes, units[4]).map];
  assert.equal(crossUnitSteps(bytes, units, maps, 0, 0, 4, 1, "", isText), null);
});

test("crossUnitSteps refuses endpoints outside their units", () => {
  const source = "Alpha\n\nBeta\n";
  const units = [
    unit({ kind: "paragraph", hash: "p1", start: 0, end: 6, content_start: 0, content_end: 5 }),
    unit({ kind: "blank", hash: "b", start: 6, end: 7, content_start: 6, content_end: 6 }),
    unit({ kind: "paragraph", hash: "p2", start: 7, end: 12, content_start: 7, content_end: 11 }),
  ];
  units[0].inline = [{ t: "text", text: "Alpha", start: 0, end: 5 }];
  units[2].inline = [{ t: "text", text: "Beta", start: 7, end: 11 }];
  const bytes = bytesOf(source);
  const maps = [buildUnit(bytes, units[0]).map, buildUnit(bytes, units[2]).map];
  assert.equal(crossUnitSteps(bytes, units, maps, 0, 99, 2, 1, "", isText), null);
  assert.equal(crossUnitSteps(bytes, units, maps, 0, 1, 2, 99, "", isText), null);
});

// A formatting command changes the marks and leaves the text alone. These
// pin the Markdown delimiters that must reach the file; the toolbar used to
// write the same text back with no marks at all.
function markPlan(source: string, inline: UnitLike["inline"], marks: string[]): { step: Step; note: string } {
  const bytes = bytesOf(source);
  const unit = { kind: "paragraph", start: 0, end: bytes.length, hash: "p", inline } as UnitLike;
  const { map } = buildUnit(bytes, unit);
  const { steps } = planUnit(bytes, "p", map, map.text, marks);
  assert.equal(steps.length, 1);
  return { step: steps[0], note: applyStep(source, steps[0], "\n") };
}

test("planUnit writes bold around a newly marked word", () => {
  const source = "one two three";
  const inline: UnitLike["inline"] = [{ t: "text", text: source, start: 0, end: source.length }];
  const marks = ["", "", "", "", "strong", "strong", "strong", "", "", "", "", "", ""];
  assert.equal(markPlan(source, inline, marks).note, "one **two** three");
});

test("planUnit writes inline code around a newly marked run", () => {
  const source = "x and y";
  const inline: UnitLike["inline"] = [{ t: "text", text: source, start: 0, end: source.length }];
  const marks = source.split("").map(() => "code");
  assert.equal(markPlan(source, inline, marks).note, "`x and y`");
});

test("planUnit removes the delimiters of a fully unmarked bold run", () => {
  const source = "**bold**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
  ];
  const marks = ["", "", "", ""];
  assert.equal(markPlan(source, inline, marks).note, "bold");
});

test("planUnit splits a bold run when only its middle loses bold", () => {
  const source = "**bold**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
  ];
  const marks = ["strong", "", "", "strong"];
  assert.equal(markPlan(source, inline, marks).note, "**b**ol**d**");
});

test("planUnit replaces bold delimiters with italic delimiters", () => {
  const source = "**bold**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "bold", start: 2, end: 6 }], start: 0, end: 8 },
  ];
  const marks = ["em", "em", "em", "em"];
  assert.equal(markPlan(source, inline, marks).note, "*bold*");
});

test("planUnit nests italic inside bold when both marks apply", () => {
  const source = "**a**";
  const inline: UnitLike["inline"] = [
    { t: "strong", children: [{ t: "text", text: "a", start: 2, end: 3 }], start: 0, end: 5 },
  ];
  const marks = ["em+strong"];
  assert.equal(markPlan(source, inline, marks).note, "***a***");
});

test("planUnit leaves bytes outside the formatted span untouched", () => {
  const source = "a \\* literal and two";
  const visible = "a * literal and two";
  const inline: UnitLike["inline"] = [{ t: "text", text: visible, start: 0, end: bytesOf(source).length }];
  const marks = visible.split("").map((_, index) => index >= visible.indexOf("two") ? "strong" : "");
  assert.equal(markPlan(source, inline, marks).note, "a \\* literal and **two**");
});

test("planUnit keeps bold around a whole inline code span (editor polish, finding 5)", () => {
  // Bold applied to an inline code span used to drop the bold: wrapMarks
  // returned only the code fence when a run carried code plus other marks.
  const source = "a `code` b";
  const inline: UnitLike["inline"] = [
    { t: "text", text: "a ", start: 0, end: 2 },
    { t: "code", text: "code", start: 2, end: 8 },
    { t: "text", text: " b", start: 8, end: 10 },
  ];
  const marks = ["", "", "code+strong", "code+strong", "code+strong", "code+strong", "", ""];
  assert.equal(markPlan(source, inline, marks).note, "a **`code`** b");
});

test("planUnit writes a new code span literally, without escapes (editor polish, finding 5)", () => {
  assert.equal(markPlan("a_b", [{ t: "text", text: "a_b", start: 0, end: 3 }], ["code", "code", "code"]).note, "`a_b`");
});

test("planUnit removes an inline code span's backticks when code is cleared (editor polish, finding 5)", () => {
  const source = "a `code` b";
  const inline: UnitLike["inline"] = [
    { t: "text", text: "a ", start: 0, end: 2 },
    { t: "code", text: "code", start: 2, end: 8 },
    { t: "text", text: " b", start: 8, end: 10 },
  ];
  assert.equal(markPlan(source, inline, ["", "", "", "", "", "", "", ""]).note, "a code b");
});

test("typing into an empty quote lands after its marker (editor polish, finding 6)", () => {
  // The core reports an empty quote's content from the `>` marker: "> \n" has
  // content 0..2. Text typed into it used to be written before the marker.
  const source = "> \n";
  const { map } = buildUnit(bytesOf(source), unit({ kind: "quote", start: 0, end: 3, content_start: 0, content_end: 2, inline: [] }));
  assert.equal(insertByte(map, 0, ""), 2);
  const { steps } = planUnit(bytesOf(source), "h", map, "Hi", ["", ""]);
  assert.equal(applySteps(source, steps, "\n"), "> Hi\n");
});
