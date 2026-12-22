import assert from "node:assert/strict";
import { test } from "node:test";
import { calloutByte, calloutSource } from "../src/callouts.ts";
import { cellEmbed, embedAt, exactEmbed } from "../src/embed-spot.ts";
import type { Inline, Unit } from "../src/units.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const at = (text: string, part: string, from = 0) => bytes(text.slice(0, text.indexOf(part, from))).length;
const cut = (text: string, found: { start: number; end: number } | null) => found && new TextDecoder().decode(bytes(text).subarray(found.start, found.end));

test("an embed in a callout's body is found in the callout's own bytes", () => {
  for (const eol of ["\n", "\r\n"]) {
    const raw = ["> [!note] Čerpadlo 🚰", "> žluť ![[a.png]]", ">![[a.png|300]] a ![[a.png]]", "  > > [!tip]", "> > ![[b.png]]", ""].join(eol);
    const body = calloutSource(raw)!.body;
    for (const [token, from] of [["![[a.png]]", 0], ["![[a.png|300]]", 0], ["![[a.png]]", 25], ["> ![[b.png]]", 0]] as const) {
      const start = calloutByte(raw, at(body, token, from), token)!;
      assert.equal(cut(raw, { start, end: start + bytes(token).length }), token);
    }
  }
  const raw = "> [!note]\n> ![one\n> two](a.png)\n";
  assert.equal(calloutByte(raw, 0, "![one\ntwo](a.png)"), null, "over two lines it is not there as written");
  assert.equal(calloutByte(raw, 900, "x"), null);
});

const table = (text: string, rows: string[][], start = 0): Unit => {
  let from = start;
  const cells = rows.map((row) => row.map((cell) => {
    const begin = at(text, cell, from);
    from = text.indexOf(cell, from) + cell.length;
    return { start: begin, end: begin + bytes(cell).length, inline: [] };
  }));
  return { kind: "table", start: 0, end: bytes(text).length, cells } as unknown as Unit;
};

test("an embed in a cell is found again after another cell changed, not after its own did", () => {
  const before = "| Díl | ![[a.png]] |\n| --- | --- |\n| Šroub | x ![[a.png]] |\n";
  const unit = table(before, [["Díl", "![[a.png]]"], ["Šroub", "x ![[a.png]]"]]);
  const start = at(before, "![[a.png]]", 40);
  const find = cellEmbed(unit, bytes(before), start, start + 10)!;
  const longer = before.replace("Šroub", "Šroub delší 🚰");
  const found = find(table(longer, [["Díl", "![[a.png]]"], ["Šroub delší 🚰", "x ![[a.png]]"]]), bytes(longer));
  assert.equal(found?.start, at(longer, "![[a.png]]", 40));
  const own = before.replace("x !", "y !");
  assert.equal(find(table(own, [["Díl", "![[a.png]]"], ["Šroub", "y ![[a.png]]"]]), bytes(own)), null);
  const more = before + "| n | m |\n";
  assert.equal(find(table(more, [["Díl", "![[a.png]]"], ["Šroub", "x ![[a.png]]"], ["n", "m"]]), bytes(more)), null);
});

test("an embed in a callout is found only while the whole callout is as it was", () => {
  const raw = "> [!note]\n> ![[a.png]]\n";
  const unit = { start: 0, end: raw.length } as Unit;
  const find = exactEmbed(unit, bytes(raw), 12, 22);
  assert.equal(cut(`Nad\n\n${raw}`, find({ start: 5, end: 5 + raw.length } as Unit, bytes(`Nad\n\n${raw}`))), "![[a.png]]");
  assert.equal(find(unit, bytes(raw.replace("note", "tip!"))), null);
});

test("an embed in a line is found by its byte, inside bold too", () => {
  const embed = (start: number, target = "a.png") => ({ t: "embed", target, label: target, start, end: start + 10 }) as Inline;
  const nodes = [embed(4), { t: "strong", children: [embed(20)], start: 18, end: 32 } as Inline];
  assert.equal(embedAt(nodes, embed(0), 20)?.start, 20);
  assert.equal(embedAt(nodes, embed(0), 5), null);
  assert.equal(embedAt(nodes, embed(0, "b.png"), 20), null);
});
