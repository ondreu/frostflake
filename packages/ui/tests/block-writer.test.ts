import assert from "node:assert/strict";
import { test } from "node:test";
import { buildUnit, type CharMap } from "../src/edit-map.ts";
import { barsEscaped, emptyLinesAgree, emptyLinesBetween, planDocument, sliceMap, type LiveBlock } from "../src/block-writer.ts";
import { applyPatches } from "../src/history.ts";

// Plain-text notes only: every shape of Markdown is tried against the real
// core by scripts/block_writer_property.mjs.
const encoder = new TextEncoder();

function note(source: string) {
  const bytes = encoder.encode(source);
  let at = 0;
  const units = source.split(/(?<=\n)/).flatMap((line) => {
    const start = at;
    at += encoder.encode(line).length;
    const text = line.replace(/\r?\n$/, "");
    if (!text) return [];
    const lead = /^(?:# |- |> )?/.exec(text)![0];
    const kind = ({ "# ": "heading", "- ": "list_item", "> ": "quote" } as Record<string, string>)[lead] ?? "paragraph";
    const content = start + lead.length;
    const end = start + encoder.encode(text).length;
    return [{ kind, level: lead === "# " ? 1 : 0, start, end: at, content_start: content, content_end: end, hash: String(start), ordered: false, task: null,
      inline: [{ t: "text", text: text.slice(lead.length), start: content, end }], cells: [], aligns: [] }];
  }) as unknown as Parameters<typeof planDocument>[1];
  const blocks = units.map((unit): LiveBlock => {
    const { map } = buildUnit(bytes, unit);
    return { type: unit.kind as LiveBlock["type"], unit, lead: null, map, text: map.text, marks: [...map.marks] };
  });
  return { blocks, write: () => applyPatches(source, planDocument(bytes, units, blocks).patches) };
}
const type = (block: LiveBlock, text: string, marks = "") => { block.text = text; block.marks = Array(text.length).fill(marks); };
const fresh = (kind: LiveBlock["type"], lead: string, text: string, map: CharMap | null = null): LiveBlock =>
  ({ type: kind, unit: null, lead, map, text, marks: Array(text.length).fill("") });

test("a note nobody edited is written back byte for byte", () => {
  for (const source of ["a\n\n\n\nb  \n", "\ufeff# T\r\n\r\ntext\r\n", "- a\n- b\n\n> q", "a"]) assert.equal(note(source).write(), source);
});

test("only the edited block's bytes change, line endings included", () => {
  const made = note("one  \r\n\r\ntwo\r\n\r\n\r\nthree\r\n");
  type(made.blocks[1], "twos");
  assert.equal(made.write(), "one  \r\n\r\ntwos\r\n\r\n\r\nthree\r\n");
});

test("a new block gets the blank line it needs, in the note's own line ending", () => {
  const made = note("one\r\n\r\ntwo\r\n");
  made.blocks.splice(1, 0, fresh("paragraph", "", "new"));
  assert.equal(made.write(), "one\r\n\r\nnew\r\n\r\ntwo\r\n");
});

test("an empty new paragraph is not written, an empty list item is", () => {
  const made = note("one\n");
  made.blocks.push(fresh("paragraph", "", ""));
  assert.equal(made.write(), "one\n");
  made.blocks[1] = fresh("list_item", "- ", "");
  assert.equal(made.write(), "one\n\n- \n");
});

test("splitting a paragraph and deleting blocks keep the rest of the note", () => {
  const made = note("first line\n\nsecond\n\nthird\n");
  const [one] = made.blocks;
  const right = fresh("paragraph", "", "line", sliceMap(one.map!, 6, 10));
  one.map = sliceMap(one.map!, 0, 6);
  type(one, "first ");
  made.blocks.splice(1, 1, right); // "second" is deleted
  assert.equal(made.write(), "first \n\nline\n\nthird\n");
});

test("text that would open another block is escaped where the block starts", () => {
  const made = note("one\n");
  made.blocks.push(fresh("paragraph", "", "- not a list"), fresh("paragraph", "", "# nor a heading"));
  assert.equal(made.write(), "one\n\n\\- not a list\n\n\\# nor a heading\n");
});

test("marks never take in the spaces at their edges", () => {
  const made = note("one\n");
  const block = fresh("paragraph", "", "a bold b");
  block.marks = ["", "strong", "strong", "strong", "strong", "strong", "strong", ""];
  made.blocks.push(block);
  assert.equal(made.write(), "one\n\na **bold** b\n");
});

test("a line made an item leaves the blank line above a list nobody touched", () => {
  const made = note("one\n\ntwo\n\n- a\n- b\n");
  for (const block of made.blocks.slice(2)) block.clean = true;
  Object.assign(made.blocks[0], { type: "list_item", lead: "- " });
  Object.assign(made.blocks[1], { type: "list_item", lead: "- " });
  assert.equal(made.write(), "- one\n- two\n\n- a\n- b\n");
});

/** The first block with `added` typed at `at` (the end by default). */
const typed = (source: string, added: string, at = Infinity, marks?: string): string => {
  const made = note(source);
  const [block] = made.blocks;
  const place = Math.min(at, block.text.length);
  block.text = block.text.slice(0, place) + added + block.text.slice(place);
  block.marks.splice(place, 0, ...Array(added.length).fill(marks ?? ""));
  return made.write();
};

test("hidden bytes at the edges of a text stay when something is typed there", () => {
  assert.equal(typed("words ^my-id\n", "X"), "wordsX ^my-id\n");
  assert.equal(typed("words <u>x</u>\n", "X"), "words <u>x</u>X\n");
  assert.equal(typed("- H<sub>2</sub>\n", "X"), "- H<sub>2</sub>X\n");
  assert.equal(typed("- <u>x</u> w\n", "X", 0), "- X<u>x</u> w\n");
});

test("a typed backslash stays a backslash", () => {
  assert.equal(typed("abc\n", "\\*"), "abc\\\\\\*\n");
  assert.equal(typed("abc\n", "\\"), "abc\\\n");
  const made = note("one\n");
  const block = fresh("paragraph", "", "ab\\ c");
  block.marks = ["strong", "strong", "strong", "", ""];
  made.blocks.push(block);
  assert.equal(made.write(), "one\n\n**ab\\\\** c\n");
});

test("a bracket typed in a link's text does not end the link", () => {
  for (const [text, want] of [["te]xt", "te\\]xt"], ["te[xt", "te\\[xt"], ["te[a]xt", "te\\[a\\]xt"]]) {
    const made = note("one\n");
    const block = fresh("paragraph", "", text);
    block.marks = Array(text.length).fill("link:u");
    made.blocks.push(block);
    assert.equal(made.write(), `one\n\n[${want}](u)\n`);
  }
});

test("a bar typed in a table cell keeps the backslash before it", () => {
  assert.equal(barsEscaped(typed("a\n", "\\|").trim()), "a\\\\\\|");
  assert.equal(barsEscaped("a | b \\| c"), "a \\| b \\| c");
});

/** A note that is one quote, with its markers left in the text as the core leaves them. */
const quoted = (source: string, added: string, at = Infinity): string => {
  const bytes = encoder.encode(source);
  const start = source.startsWith("\uFEFF") ? 3 : 0;
  const shown = source.replace(/^\uFEFF/, "").replace(/\r?\n$/, "");
  const end = start + shown.length;
  const text = shown.replace(/^> /, "").replace(/\r?\n(?:> ?)?/g, "");
  const unit = { kind: "quote", level: 0, start, end: bytes.length, content_start: start, content_end: end, hash: "q", ordered: false, task: null,
    inline: [{ t: "text", text, start, end }], cells: [], aligns: [] } as unknown as Parameters<typeof planDocument>[1][number];
  const { map } = buildUnit(bytes, unit);
  const place = Math.min(at, map.text.length);
  const raws = Array.from({ length: map.text.length }, (_unused, i) => new TextDecoder().decode(bytes.subarray(map.right[i], map.left[i + 1])));
  const block: LiveBlock = { type: "quote", unit, lead: null, map, text: map.text.slice(0, place) + added + map.text.slice(place), marks: [...map.marks], raws };
  block.marks.splice(place, 0, ...Array(added.length).fill(""));
  raws.splice(place, 0, ...Array(added.length).fill(""));
  return applyPatches(source, planDocument(bytes, [unit], [block]).patches);
};

test("a fence that nothing closes in a quote gets no closing line", () => {
  for (const source of ["> a\n> ```\n> b\n", "> a\n> ~~~\n> b\n", "> a\n> `````\n> b\n", "> a\r\n> ```\r\n> b\r\n", "> > a\n> > ```\n> > b\n"]) {
    assert.equal(quoted(source, "Z"), source.replace(/b(?=\r?\n)/, "bZ"));
  }
});

test("typing in a quote's empty code goes between its fences", () => {
  for (const [source, want] of [
    ["> ```\n> ```\n", "> ```\n> Q\n> ```\n"], ["> ~~~js\r\n> ~~~\r\n", "> ~~~js\r\n> Q\r\n> ~~~\r\n"],
    ["> `````\n> `````\n", "> `````\n> Q\n> `````\n"], ["> ```\n> \n> ```\n", "> ```\n> Q\n> ```\n"],
    ["> ```\n", "> ```\n> Q\n"], ["> ```\n>\n> ```\n", "> ```\n> Q\n> ```\n"], ["> > ```\n> > ```\n", "> > ```\n> > Q\n> > ```\n"],
  ]) assert.equal(quoted(source, "Q"), want);
});

test("a file's byte order mark before a quote stays one", () => {
  for (const source of ["\uFEFF> a\n> b\n", "\uFEFF> a\r\n> b\r\n", "\uFEFF> ```\n> b\n> ```\n", "\uFEFF> > - b\n", "\uFEFF> b\n"]) {
    assert.equal(quoted(source, "Z"), source.replace(/b(?=\r?\n)/, "bZ"));
  }
  assert.equal(quoted("\uFEFF> ```\n> ```\n", "Q"), "\uFEFF> ```\n> Q\n> ```\n");
});

test("the markers of a quote's quote are not text", () => {
  for (const source of [
    "> > - a\n> >   - b\n", "> > - a\n> > - b\n", ">> - a\n>> - b\n", "> > > - a\n> > > - b\n", "> > - [ ] a\n> > - [x] b\n",
    "> > # a\n> > b\n", "> > ```js\n> > a\n> > ```\n> > b\n", "> - a\n>   > - b\n", "> > - a\r\n> > - b\r\n",
  ]) {
    assert.equal(quoted(source, "Z"), source.replace(/b(?=\r?\n)/, "bZ"));
    const a = /[-#] |```/.test(source.split("\n")[0]) && !source.includes("#") && !source.includes("```") ? 2 : 1;
    assert.equal(quoted(source, "Z", a), source.replace(/a(?=\r?\n)/, "aZ"));
  }
});

/** The blocks of a note with its empty lines, as the note editor holds them. */
function lined(source: string) {
  const bytes = encoder.encode(source);
  const { blocks } = note(source);
  const all = blocks.flatMap((block, i) => [
    ...Array.from({ length: i ? emptyLinesBetween(bytes, blocks[i - 1].unit!, block.unit!) : 0 }, () => fresh("paragraph", "", "")), block]);
  return { bytes, blocks: all, write: () => applyPatches(source, planDocument(bytes, blocks.map((block) => block.unit!), all, true).patches) };
}

test("empty lines between blocks stay in the note, in its own line ending", () => {
  const made = lined("one\r\n\r\ntwo\r\n");
  assert.ok(emptyLinesAgree(made.bytes, made.blocks));
  made.blocks.splice(1, 0, fresh("paragraph", "", ""), fresh("paragraph", "", ""));
  assert.ok(!emptyLinesAgree(made.bytes, made.blocks));
  assert.equal(made.write(), "one\r\n\r\n\r\n\r\ntwo\r\n");
});

test("empty lines that are there are shown, and go when they are deleted", () => {
  const made = lined("one\n\n\n\ntwo\n\nthree\n");
  assert.equal(made.blocks.length, 5);
  assert.equal(made.write(), "one\n\n\n\ntwo\n\nthree\n");
  made.blocks.splice(1, 1);
  assert.equal(made.write(), "one\n\n\ntwo\n\nthree\n");
  made.blocks.splice(1, 1);
  assert.equal(made.write(), "one\n\ntwo\n\nthree\n");
});

test("an empty line between new blocks and items is kept, one at the end is only a place to type", () => {
  const made = lined("- a\n- b\n");
  made.blocks.splice(1, 0, fresh("paragraph", "", ""));
  made.blocks.push(fresh("paragraph", "", ""));
  assert.equal(made.write(), "- a\n\n\n- b\n");
  made.blocks.push(fresh("paragraph", "", "c"), fresh("paragraph", "", ""));
  assert.equal(made.write(), "- a\n\n\n- b\n\n\nc\n");
});

test("a place to type between two blocks is no empty line of the note", () => {
  const made = lined("one\n\ntwo\n");
  made.blocks.splice(1, 0, { ...fresh("paragraph", "", ""), place: true });
  assert.ok(emptyLinesAgree(made.bytes, made.blocks));
  assert.equal(made.write(), "one\n\ntwo\n");
});
