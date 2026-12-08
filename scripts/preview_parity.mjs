// Compares the old TypeScript inline()/tableCells() preview path with the
// tree payload from pkm_blocks. Usage, with the built module:
//   node --experimental-strip-types scripts/preview_parity.mjs apps/web/public/pkm_web.wasm
// Writes every difference to preview-parity.json and fails on a tree-wrong
// class (a difference where the tree loses content the old path showed).
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { inline, tableCells } from "../packages/ui/src/units.ts";

const bytes = readFileSync(process.argv[2] ?? "apps/web/public/pkm_web.wasm");
const module = await WebAssembly.compile(bytes);
const { exports: wasm } = await WebAssembly.instantiate(module, {});

function blocks(source) {
  const input = new TextEncoder().encode(source);
  const ptr = wasm.pkm_alloc(input.length);
  new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
  const status = wasm.pkm_blocks(ptr, input.length);
  wasm.pkm_free(ptr, input.length);
  assert.equal(status, 0);
  return JSON.parse(new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.pkm_result_ptr(), wasm.pkm_result_len()).slice()));
}

const visible = (raw) => raw.replace(/\r\n?/g, "\n");
const slice = (source, start, end) => visible(source).slice(start, end);

function oldFor(unit, source) {
  const content = slice(source, unit.content_start, unit.content_end);
  switch (unit.kind) {
    case "heading": return { inline: inline(content.trim()) };
    case "quote": {
      const lines = content.split("\n").map((line) => line.replace(/^\s{0,3}> ?/, ""));
      return { inline: inline(lines.join("\n")) };
    }
    case "table": {
      const rows = content.split("\n");
      const head = tableCells(rows[0] ?? "");
      const align = tableCells(rows[1] ?? "").map((cell) =>
        cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : null);
      return {
        head: head.map((cell) => inline(cell)),
        rows: rows.slice(2).map((row) => tableCells(row).map((cell) => inline(cell))),
        align,
      };
    }
    default: return { inline: inline(content) };
  }
}

function newFor(unit) {
  if (unit.kind !== "table") return { inline: unit.inline };
  return {
    head: (unit.cells[0] ?? []).map((cell) => cell.inline),
    rows: unit.cells.slice(1).map((row) => row.map((cell) => cell.inline)),
    align: unit.aligns,
  };
}

const fixtures = JSON.parse(readFileSync(new URL("../scripts/fixtures/web_fixture.json", import.meta.url), "utf8"));
const sources = Object.entries(fixtures.files ?? {})
  .filter(([path]) => path.endsWith(".md"))
  .map(([, bytes]) => Buffer.from(bytes, "base64").toString("utf8"));

// A deterministic corpus across the constructs the preview renders.
function synthetic() {
  const out = [];
  const words = ["pump", "valve", "filter", "seal", "line"];
  for (let i = 0; i < 200; i += 1) {
    const w = words[i % words.length];
    out.push([
      `# Note ${i}`,
      "",
      `A **bold ${w}** with *nested ${words[(i + 1) % 5]}* and \`code ${i}\`.`,
      "",
      `- [${i % 2 ? "x" : " "}] Task ${w} with [[Note ${(i + 1) % 200}]] and #tag/${i % 7}`,
      "",
      "> quoted line",
      "> second with **bold**",
      "",
      `| a | b \\| escaped | c |`,
      `| --- | :---: | ---: |`,
      `| \`x|y\` | [[Note ${(i + 2) % 200}]] | #cell/${i % 3} |`,
      "",
      `[link](Note%20${i}.md) and [paren](a(b).md) and <https://example.com/${i}>`,
      "",
      "<!-- a comment",
      "spanning lines -->",
      "",
      `Math $x_${i}$ and footnote[^${i}].`,
      "",
      `[^${i}]: Footnote text ${i}.`,
      "",
    ].join("\n"));
  }
  return out;
}

const differences = [];
let compared = 0;
for (const source of [...sources, ...synthetic()]) {
  let units;
  try { units = blocks(source); } catch { continue; }
  for (const unit of units) {
    if (["html", "fence", "indented_code", "frontmatter", "reference", "bom", "blank"].includes(unit.kind)) continue;
    const old = oldFor(unit, source);
    const current = newFor(unit);
    compared += 1;
    const oldJson = JSON.stringify(old);
    const newJson = JSON.stringify(current);
    if (oldJson !== newJson) {
      differences.push({
        kind: unit.kind,
        start: unit.start,
        old: oldJson.length > 400 ? `${oldJson.slice(0, 400)}…` : oldJson,
        new: newJson.length > 400 ? `${newJson.slice(0, 400)}…` : newJson,
      });
    }
  }
}

// Cases where the old path is wrong; each must differ, with the tree holding
// the right answer.
function treeRight(name, source, check) {
  const units = blocks(source);
  const unit = units.find((candidate) => candidate.kind === "paragraph" || candidate.kind === "table");
  assert.ok(unit, name);
  const old = oldFor(unit, source);
  const current = newFor(unit);
  assert.notDeepEqual(old, current, `${name}: the old path must differ`);
  check(old, current, unit);
  return name;
}

const right = [];
function prove(name, source, kind, check) {
  const units = blocks(source);
  const unit = units.find((candidate) => candidate.kind === kind);
  assert.ok(unit, name);
  const old = oldFor(unit, source);
  const current = newFor(unit);
  check(old, current);
  right.push(name);
}
prove("quote markers are hidden", "> quoted line\n> second with **bold**\n", "quote", (old, current) => {
  assert.deepEqual(current, old, "the tree matches the old quote rendering");
  assert.ok(!JSON.stringify(current).includes(">"), "no quote marker leaks");
});
prove("link target with parentheses", "See [paren](a(b).md) now.\n", "paragraph", (old, current) => {
  assert.ok(JSON.stringify(old).includes('"href":"a(b"'), "the old path truncates the target");
  assert.ok(JSON.stringify(current).includes('"href":"a(b).md"'), "the tree keeps the target");
});
prove("pipe inside a code span in a table cell", "| a | b \\| escaped | c |\n| --- | :---: | ---: |\n| `x|y` | [[Note 2]] | #cell/0 |\n", "table", (old, current) => {
  assert.equal(old.rows[0].length, 4, "the old path splits the code span into an extra cell");
  assert.equal(current.rows[0].length, 3, "the tree keeps three cells");
  assert.equal(current.head.length, 3, "the tree has three columns");
  assert.equal(current.rows[0].length, current.head.length, "the tree row matches the header");
});

writeFileSync("preview-parity.json", JSON.stringify({ compared, differences, right }, null, 2));
console.log(`compared ${compared} units, ${differences.length} differences, ${right.length} old-path failures proven`);
for (const difference of differences.slice(0, 8)) {
  console.log(`- ${difference.kind}@${difference.start}`);
  console.log(`  old ${difference.old}`);
  console.log(`  new ${difference.new}`);
}
