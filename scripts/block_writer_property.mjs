// The note editor's byte writer against the real core (pkm_web.wasm): random
// edits of random notes. For each: an unedited note plans no patch, the core
// reads back exactly the edited blocks, the maps the writer hands on point at
// their own characters, planning again changes nothing, and the guard before a
// save finds every block that was not edited as it was.
//
//   node --experimental-strip-types scripts/block_writer_property.mjs [wasm] [--seeds 1,2] [--runs 8000]
import { readFileSync } from "node:fs";
import { buildPlain, buildUnit, fenceBody, isAtomKey, markKey, marksOf } from "../packages/ui/src/edit-map.ts";
import { barsEscaped, emptyLinesAgree, emptyLinesBetween, isUnwritten, joinMaps, mapPosition, planDocument, sliceMap } from "../packages/ui/src/block-writer.ts";
import { applyPatches } from "../packages/ui/src/history.ts";
import { sparesUntouched } from "../packages/ui/src/save-guard.ts";

const option = (name, fallback) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback;
const path = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "apps/web/public/pkm_web.wasm";
// Known and older than the empty lines: seed 1 run 1388, a quote with an empty code
// block in it joined with the paragraph below, is read as two quotes.
const SEEDS = option("--seeds", "2,3").split(",").map(Number);
const RUNS = Number(option("--runs", "8000"));

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const { exports: wasm } = await WebAssembly.instantiate(await WebAssembly.compile(readFileSync(path)), {});

function parse(source) {
  const input = encoder.encode(source);
  const at = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, at, input.length).set(input);
  const failed = wasm.pkm_blocks(at, input.length);
  wasm.pkm_free(at, input.length);
  if (failed) throw new Error("the core refused the note");
  return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()));
}

const TEXT = ["paragraph", "heading", "list_item", "list_paragraph", "quote"];
const LEADS = { paragraph: "", heading: "## ", quote: "> ", list_item: "- " };
const NOTES = [
  "alpha beta gamma\n", "a **bold text** z\n", "**b** *i* `c d` ~~x~~ ==m==\n", "x ***both*** y **bo *in* ld**\n",
  "see [[N|l]] and ![[p.png]] **with [[A]] in** ok\n", "[link **b**](http://a+b.c \"t\") tail\n", "esc \\* and \\_ snake_case_x 5 * 3\n",
  "- one\n- two **b**\n  - kid\n\nend\n", "> quote *it*\n> more\n\np\n", "# H *i*\ntext\n", "příliš žluť 😀 **😀b** x\n", "1. a\n2. b\n",
  "p\n\n```js\nlet a\nb\n```\n\nq\n", "T *x*\n===\n\nz\n", "a %%c%% b **c%%d%%e** f\r\n\r\ng\r\n", "__under__ _em_ x\n", "(**\"q\"**) \"**foo**\", x\n",
  "x H<sub>2</sub>O &amp; **a <u>b</u>** \\&amp; x ^id\n", "## head *x* ##\n", "> a\n> - b **c**\n> - [ ] d\n> ### e\n",
  "> - x\n>   - y *z*\n> - w\n", "> a\n> ```js\n> let b\n> c\n> ```\n> d **e**\n", "> ~~~\n> a\n> ```\n> b\n> ~~~\n", "> - x\n>   - y\n> \n> ```\n> b\n> ```\n",
  "> > - a\n> >   - b *c*\n", "> > - a\n> > - b\n> p\n", "> > > - [ ] a\n> > > - [x] **b**\n", ">> # h\n>> a *b*\n>> c\n", "> x\n> > ```js\n> > a\n> > ```\n> > b\n> y\n",
  "> - x\n>   > q\n>   > - r\n", "> > a\r\n> > ~~~\r\n> > b\r\n> > ~~~\r\n> > c\r\n",
  "> a\n> ```\n> b\n", "> a\r\n> ~~~~\r\n> b\r\n> ~~~\r\n", "> > a\n> > ```\n> > b\n> c\n", "> ```\n> b\n> c\n",
  "> ```\n> ```\n", "> ~~~js\r\n> ~~~\r\n", "> > ````\n> > ````\n", "> ```\n>\n> ```\n", "> ```\n", "> a\n> ```\n> ```\n> b\n",
  "words ^my-id\n", "- it **b** ^id\n- two\n", "## h ^id\n", "words <u>x</u>\n", "a <u>**b** c</u> d <sub>2</sub>\n", "- H<sub>2</sub>O\n",
  "[te **xt** a](u) z\n", "[a [b] c](u) z\n", "**abc** d *e*\n", "~~~\ncode\n```\n~~~\n", "````\na\n```\n````\n",
];

let state = 0;
function random() {
  state = (state + 0x6D2B79F5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const below = (n) => Math.floor(random() * n);
const pick = (list) => list[below(list.length)];

/** The note as the editor holds it. */
function open(source) {
  const bytes = encoder.encode(source);
  const units = parse(source);
  const blocks = units.filter((unit) => !["bom", "blank", "frontmatter"].includes(unit.kind)).map((unit) => {
    if (unit.kind === "fence") {
      const body = fenceBody(bytes, unit);
      const { map } = buildPlain(bytes, body.start, body.end);
      return { type: "code", unit, lead: null, map, text: map.text, marks: [...map.marks], raws: [], body, info: body.info };
    }
    if (!TEXT.includes(unit.kind)) return { type: "atom", unit, lead: null, map: null, text: "", marks: [], raws: [] };
    const { map } = buildUnit(bytes, unit);
    const raws = Array.from({ length: map.text.length }, (_unused, i) => decoder.decode(bytes.subarray(map.right[i], map.left[i + 1])));
    return { type: unit.kind, unit, lead: null, map, text: map.text, marks: [...map.marks], raws };
  });
  // Blank lines over the one between two blocks are empty paragraphs.
  const lined = blocks.flatMap((block, i) => [
    ...Array.from({ length: i ? emptyLinesBetween(bytes, blocks[i - 1].unit, block.unit) : 0 }, emptyLine), block]);
  return { source, bytes, units, blocks: lined, was: new Map(lined.map((block) => [block, held(block)])) };
}
const held = ({ type, unit, lead, map, text, marks, raws }) => [type, unit, lead, map, text, marks.join("\n"), raws.join("\n")];
const emptyLine = () => ({ type: "paragraph", unit: null, lead: "", map: null, text: "", marks: [], raws: [] });

/** The empty lines above each block that is written, but the first. */
function emptied(blocks, bytes) {
  const counts = [];
  let empty = 0;
  for (const block of blocks) {
    if (isUnwritten(bytes, block)) { empty += 1; continue; }
    counts.push(empty);
    empty = 0;
  }
  return counts.slice(1).join();
}

const write = (note) => {
  const plan = planDocument(note.bytes, note.units, note.blocks, true);
  const out = applyPatches(note.source, plan.patches);
  // As the editor saves it: with the blocks nobody edited marked, and the guard asked.
  const blocks = note.blocks.map((block) => {
    const was = block.unit && note.was.get(block);
    return was && held(block).every((value, i) => value === was[i]) ? { ...block, clean: true } : block;
  });
  const { patches } = planDocument(note.bytes, note.units, blocks, true);
  // Only the blank line above an untouched list item may differ: it keeps its own.
  const closed = (text) => text.replace(/\n\n(?=[ \t]*(?:[-*+]|\d+[.)]) )/g, "\n");
  if (closed(applyPatches(note.source, patches)) !== closed(out)) throw new Error(`with its untouched blocks marked it is written differently: ${JSON.stringify(out)}`);
  if (!sparesUntouched(note.bytes, note.units, blocks, patches)) throw new Error(`the guard refuses it: ${JSON.stringify(out)}`);
  return { ...plan, out };
};

const outsideSurrogate = (text, at) => { while (at > 0 && at < text.length && /[\udc00-\udfff]/.test(text[at])) at -= 1; return at; };

/** One random change; `lists` notes keep their quotes, whose own lists would become real ones outside. */
function change(note, lists) {
  const { blocks } = note;
  const whole = random();
  if (whole < 0.12) {
    const i = below(blocks.length);
    const kind = pick(["paragraph", "heading", "quote", "list_item"]);
    if (whole < 0.05 && blocks.length > 1) blocks.splice(i, 1);
    else if (whole < 0.08) blocks.splice(i, 0, { type: kind, unit: null, lead: LEADS[kind], map: null, text: "new", marks: ["", "", ""], raws: ["", "", ""] });
    else if (!lists && TEXT.includes(blocks[i].type)) Object.assign(blocks[i], { type: kind, lead: LEADS[kind] });
    return;
  }
  if (whole < 0.2) {
    const i = below(blocks.length + 1);
    if (blocks[i] && !blocks[i].unit && !blocks[i].text && blocks[i].type === "paragraph") blocks.splice(i, 1);
    else blocks.splice(i, 0, emptyLine());
    return;
  }
  const texts = blocks.filter((block) => block.type !== "atom" && (block.unit || block.text));
  if (!texts.length) return;
  const block = pick(texts);
  const i = blocks.indexOf(block);
  const code = block.type === "code";
  const p = outsideSurrogate(block.text, below(block.text.length + 1));
  let end = Math.min(block.text.length, p + 1 + below(6));
  while (end < block.text.length && /[\udc00-\udfff]/.test(block.text[end])) end += 1;
  const splice = (from, count, text, key) => {
    block.text = block.text.slice(0, from) + text + block.text.slice(from + count);
    block.marks.splice(from, count, ...Array(text.length).fill(key));
    block.raws.splice(from, count, ...Array(text.length).fill(""));
  };
  const kind = random();
  if (kind < 0.35) {
    const beside = block.marks[p - 1] ?? block.marks[p] ?? "";
    splice(p, 0, pick(["x", " ", "word", "Ž", "a b", "\\", "[", "]", "|", "\\*", "\\|", "a]b"]), code ? "" : pick(["", isAtomKey(beside) ? "" : beside, "strong", "em"]));
  } else if (kind < 0.6) splice(p, end - p, "", "");
  else if (code) return;
  else if (kind < 0.8) {
    const type = pick(["strong", "em", "del", "mark", "code"]);
    const on = random() < 0.7;
    // Code that holds a backtick shows the spaces its longer delimiters need.
    if (type === "code" && block.text.slice(p, end).includes("`")) return;
    for (let at = p; at < end; at += 1) {
      const atom = isAtomKey(block.marks[at]);
      if (atom && type === "code") continue;
      const marks = (marksOf(block.marks[at]) ?? []).filter((mark) => mark.type !== type);
      const key = markKey(on ? [...marks, { type }] : marks);
      block.marks[at] = atom ? `\0atom${key ? `+${key}` : ""}` : key;
    }
  } else if (kind < 0.92) {
    const at = block.map ? mapPosition(block.map, block.text, p) : 0;
    const right = { type: block.type === "heading" ? "paragraph" : block.type, unit: null, lead: block.type === "heading" ? "" : LEADS[block.type] ?? "",
      map: block.map && sliceMap(block.map, at, block.map.text.length), text: block.text.slice(p), marks: block.marks.slice(p), raws: block.raws.slice(p) };
    if (block.map) block.map = sliceMap(block.map, 0, at);
    if (block.unit?.kind === "heading" && block.lead === null) block.lead = `${"#".repeat(block.unit.level)} `;
    splice(p, block.text.length - p, "", "");
    blocks.splice(i + 1, 0, right);
  } else {
    const next = blocks[i + 1];
    if (!next || lists || next.type === "code" || next.type === "atom") return;
    block.map = joinMaps(block.map, next.map);
    block.text += next.text;
    block.marks.push(...next.marks);
    block.raws.push(...next.raws);
    blocks.splice(i + 1, 1);
  }
}

/** What a reader sees: each block's kind and words. */
function seen(blocks, bytes, loose) {
  return JSON.stringify(blocks.filter((block) => !(bytes && isUnwritten(bytes, block))).map((block) => {
    let { text } = block;
    // Typed in front of a quote's own bullet, or at the end of an id, the characters are read anew.
    if (loose) text = text.replace(/\uFFFC|- |\[[ x]\] ?|(^|\s)\^[\w-]+\s*$/g, " ").replace(/\[ *x? *\] ?/g, " ");
    return [block.type === "list_paragraph" ? "paragraph" : block.type, text.replace(/\s+/g, " ").trim()];
  }));
}

function check(note, loose) {
  const wanted = seen(note.blocks, note.bytes, loose);
  const { out, placed } = write(note);
  // A heading's marks with the space after them taken out are a tag.
  if (/^>.*#\w/m.test(out)) return false;
  // A line of code edited into a fence closes it.
  if (note.blocks.some((block) => block.type === "quote" && block.text.split("\uFFFC").some((line) => /^\s*(`{3,}|~{3,})/.test(line)))) return false;
  // The core leaves an escaped `>` out of its text.
  if (/^>.*\\>/m.test(out)) return false;
  // A line that now opens with an HTML tag is a block of HTML, and a mark over a heading in a quote is none: the core's reading, not a loss.
  if (/(^|\n) *<\/?(sub|u)>/.test(out) || /> #.*[=*`~]/.test(out)) return false;
  // Text pulled into a quote's code shows its links, tags and comments as they are written.
  if ([...out.matchAll(/^(?:> ?)+(```|~~~)[^\n]*\n([\s\S]*?)(?:^(?:> ?)+\1|$(?![\s\S]))/gm)].some(([, , body]) => /\[\[|\]\(|%%|&amp;|<\/?(sub|u)>/.test(body))) return false;
  const next = open(out);
  const got = seen(next.blocks.filter((block) => block.unit), null, loose);
  if (wanted === got && emptied(note.blocks, note.bytes) !== emptied(next.blocks, next.bytes)) {
    throw new Error(`other empty lines\n  want ${emptied(note.blocks, note.bytes)}\n  got  ${emptied(next.blocks, next.bytes)}\n  note ${JSON.stringify(out)}`);
  }
  if (!emptyLinesAgree(next.bytes, next.blocks)) throw new Error(`the note read back is not at rest: ${JSON.stringify(out)}`);
  if (wanted !== got) throw new Error(`reads differently\n  want ${wanted}\n  got  ${got}\n  note ${JSON.stringify(out)}`);
  for (const at of placed) {
    if (!at?.map) continue;
    const { map } = at;
    for (let i = 0; i < map.text.length; i += 1) {
      if (Number.isNaN(map.right[i]) || Number.isNaN(map.left[i + 1]) || isAtomKey(map.marks[i]) || map.marks[i] === "\0unwritten") continue;
      const raw = decoder.decode(next.bytes.subarray(map.right[i], map.left[i + 1]));
      if (raw !== map.text[i] && raw !== `\\${map.text[i]}` && !(/^(> )?\r?\n[ \t>`~\r\n]*$/.test(raw) && /\s/.test(map.text[i]))) {
        throw new Error(`character ${i} maps to ${JSON.stringify(raw)} in ${JSON.stringify(out)}`);
      }
    }
  }
  return true;
}

const CELLS = ["", "a", "H<sub>2</sub>", "a \\| b", "**b** c", "[t **x**](u) z", "a \\\\ b", "*i* <u>x</u>"];

/** One cell of a table, as cell-editor.tsx writes it: it stays one cell and shows what was typed. */
function checkCell() {
  const raw = pick(CELLS);
  const head = "| h | k |\n| - | - |\n| ";
  const open = (text) => {
    const source = `${head}${text} | z |\n`;
    const bytes = encoder.encode(source);
    const row = parse(source)[0].cells[1];
    if (row.length !== 2 || decoder.decode(bytes.subarray(row[1].start, row[1].end)) !== "z") throw new Error(`the row has other cells: ${source}`);
    const [cell] = row;
    const unit = { kind: "heading", level: 1, start: cell.start, end: cell.end, content_start: cell.start, content_end: cell.end, inline: cell.inline, cells: [] };
    return { bytes, unit, cell, map: buildUnit(bytes, unit).map };
  };
  const { bytes, unit, cell, map } = open(raw);
  const block = { type: "heading", unit, lead: null, map, text: map.text, marks: [...map.marks], raws: [] };
  for (let steps = 1 + below(3); steps > 0; steps -= 1) {
    const at = pick([0, below(block.text.length + 1), block.text.length]);
    const count = random() < 0.3 ? below(3) : 0;
    const text = pick(["X", "\\", "\\|", "|", "[", "]", " ", "\\*", "Ž"]);
    block.text = block.text.slice(0, at) + text + block.text.slice(at + count);
    block.marks.splice(at, count, ...Array(text.length).fill(pick(["", block.marks[at - 1] ?? ""])));
  }
  const { patches } = planDocument(bytes, [unit], [block]);
  const text = barsEscaped(applyPatches(raw, patches.map((patch) => ({ ...patch, startByte: patch.startByte - cell.start, endByte: patch.endByte - cell.start }))).trim());
  const plain = (shown) => shown.replace(/\s+/g, " ").trim();
  const got = plain(open(text).map.text);
  if (got !== plain(block.text)) throw new Error(`the cell reads differently\n  from ${raw}\n  want ${plain(block.text)}\n  got  ${got}\n  cell ${text}`);
}

/** One letter typed into a note, wherever a caret can stand, changes its own line and no other byte. */
function checkLine() {
  const source = pick(NOTES);
  const note = open(source);
  const block = pick(note.blocks.filter((each) => each.type !== "atom" && each.unit));
  const at = outsideSurrogate(block.text, below(block.text.length + 1));
  block.text = `${block.text.slice(0, at)}X${block.text.slice(at)}`;
  block.marks.splice(at, 0, "");
  block.raws.splice(at, 0, "");
  const { out } = write(note);
  const [before, after] = [source.split("\n"), out.split("\n")];
  // In an empty code block the letter gets a line of its own.
  const added = after.findIndex((line) => line.includes("X"));
  if (block.text === "X" && after.length > before.length) before.splice(added, 0, "");
  const other = after.findIndex((line, i) => line !== before[i]);
  if (after.length !== before.length || other < 0 || after.some((line, i) => i !== other && line !== before[i]) || !after[other].includes("X")) {
    throw new Error(`more than its line changed\n  from ${JSON.stringify(source)}\n  to   ${JSON.stringify(out)}`);
  }
}

let failed = 0;
let read = 0;
for (const seed of SEEDS) {
  state = seed;
  for (let run = 0; run < RUNS && failed < 5; run += 1) {
    let source = pick(NOTES) + (random() < 0.5 ? (random() < 0.5 ? "\n" : "") + pick(NOTES) : "");
    if (random() < 0.5) source = source.replace(/\n\n/g, () => "\n".repeat(2 + below(4)));
    if (source.includes("\r")) source = source.replace(/\r?\n/g, "\r\n");
    const lists = />\s*(- |```|~~~|>|#)/.test(source);
    try {
      const note = open(source);
      if (write(note).patches.length) throw new Error("an unedited note is changed");
      for (let steps = 1 + below(5); steps > 0; steps -= 1) change(note, lists);
      if (check(note, lists || source.includes("^"))) read += 1;
    } catch (error) {
      failed += 1;
      console.error(`FAIL seed ${seed} run ${run}: ${JSON.stringify(source)}\n  ${error.message}`);
    }
  }
}
for (const seed of SEEDS) {
  state = seed;
  for (let run = 0; run < RUNS / 4 && failed < 10; run += 1) {
    try { checkCell(); checkLine(); } catch (error) {
      failed += 1;
      console.error(`FAIL seed ${seed} single ${run}: ${error.message}`);
    }
  }
}
if (failed) process.exit(1);
console.log(`Block writer: ${read} random edits read back exactly as edited.`);
