import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inflate, PdfFont } from "../src/pdf-font.ts";
import { num, PdfFile, textString } from "../src/pdf-file.ts";

const load = (name: string) => PdfFont.read(new Uint8Array(readFileSync(new URL(`../fonts/${name}.woff`, import.meta.url))));
const latin = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

test("a print font knows Czech, Greek and arrows, and its subset keeps composed letters whole", async () => {
  const font = await load("PrintInter-Regular");
  for (const letter of "Řěščžýáíůú„“–…αλ→≤") assert.ok(font.glyph(letter.codePointAt(0)!), letter);
  assert.equal(font.glyph(0x1f600), 0);
  const some = font.subset(new Set([font.glyph(0x159), font.glyph(0x41)]));
  assert.equal(new DataView(some.buffer).getUint32(0), 0x00010000);
  assert.ok(some.length < 30_000, `${some.length}`);
});

test("numbers and strings are written as the format wants them", () => {
  assert.deepEqual([1e-9, -0.00049, 12.34567, 3].map(num), ["0", "0", "12.346", "3"]);
  assert.equal(textString("Č"), "<FEFF010C>");
});

test("links, bookmarks and text survive, and every offset is right", async () => {
  const pdf = new PdfFile(), font = await load("PrintInter-Regular"), use = pdf.font(font);
  const page = pdf.page(300, 400), second = pdf.page(300, 400);
  page.add(`BT /${use.name} 12 Tf 20 350 Td <${[..."Čau"].map((c) => use.code(c, font.glyph(c.codePointAt(0)!))).join("")}> Tj ET`);
  second.add("0 0 10 10 re f");
  page.links.push({ box: { x: 20, y: 40, width: 50, height: 12 }, uri: "https://example.org/a(b)?q=č%20x" }, { box: { x: 1, y: 1, width: 5, height: 5 }, target: "h" }, { box: { x: 1, y: 1, width: 5, height: 5 }, target: "nowhere" });
  pdf.places.set("h", { page: 1, y: 100 });
  pdf.bookmarks.push({ title: "Jedna", level: 1, place: { page: 0, y: 0 } }, { title: "Pod", level: 3, place: { page: 1, y: 9 } }, { title: "Dvě", level: 2, place: { page: 1, y: 100 } }, { title: "Tři", level: 1, place: { page: 1, y: 200 } });
  const bytes = await pdf.bytes({ title: "Zkouška", lang: "cs", made: new Date(0) });
  const text = latin(bytes);
  assert.match(text, /\/URI \(https:\/\/example\.org\/a\\\(b\\\)\?q=%C4%8D%20x\)/);
  assert.equal(text.match(/\/Subtype \/Link/g)?.length, 2, "a link that leads nowhere is left out");
  for (const [, id, at] of [...text.slice(text.lastIndexOf("xref\n0")).matchAll(/^(\d{10}) 00000 n/gm)].map((match, index) => [match, index + 1, Number(match[1])] as const)) assert.ok(text.startsWith(`${id} 0 obj`, at), `object ${id}`);
  const root = /\/Type \/Outlines \/First \d+ 0 R \/Last \d+ 0 R \/Count (\d+)/.exec(text);
  assert.equal(root?.[1], "4");
  const maps = [...text.matchAll(/\/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g)].map((match) => bytes.subarray(match.index + match[0].length, match.index + match[0].length + Number(match[1])));
  assert.ok((await Promise.all(maps.map(inflate))).some((part) => /<010c>/i.test(latin(part))), "Č can be copied");
  let qpdf = true;
  try { execFileSync("qpdf", ["--version"], { stdio: "ignore" }); } catch { qpdf = false; }
  if (!qpdf) return;
  const folder = mkdtempSync(join(tmpdir(), "ff-pdf-"));
  try { writeFileSync(join(folder, "a.pdf"), bytes); execFileSync("qpdf", ["--check", join(folder, "a.pdf")]); } finally { rmSync(folder, { recursive: true }); }
});
