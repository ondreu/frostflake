import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { checkXlsx, XLSX_LIMITS } from "../src/xlsx-guard.ts";
import { formulaLike } from "../src/sheet-losses.ts";

type Part = { name: string; text: string | Uint8Array; declared?: number; extra?: Uint8Array };

/** A ZIP archive; `declared` is what it says about the unpacked size. */
function zip(parts: Part[], { count = parts.length } = {}): Uint8Array {
  const [locals, list]: Buffer[][] = [[], []];
  let at = 0;
  for (const { name, text, declared, extra = new Uint8Array() } of parts) {
    const raw = Buffer.from(text as string);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declared ?? raw.length, 22); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(declared ?? raw.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt16LE(extra.length, 30); entry.writeUInt32LE(at, 42);
    locals.push(local, Buffer.from(name), data);
    list.push(entry, Buffer.from(name), Buffer.from(extra));
    at += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}
const sheet = (text: string, name = "xl/worksheets/sheet1.xml") => ({ name, text });
const small = { ...XLSX_LIMITS, bytes: 5_000, entries: 5, unpacked: 100_000, cells: 100 };
const tooLarge = { name: "RangeError", message: /too large to import safely/ };
const notRead = { message: /cannot be read as an XLSX workbook/ };

test("a plain workbook passes, with what the check saw", async () => {
  const facts = await checkXlsx(zip([
    { name: "xl/styles.xml", text: `<styleSheet><fonts><font><b/><sz val="11"/><name val="Calibri"/></font><font><sz val="20"/><name val="Arial"/></font></fonts></styleSheet>` },
    { name: "xl/workbook.xml", text: "<workbook><definedNames><definedName name=\"a\">Sheet1!$A$1:$B$9</definedName></definedNames></workbook>" },
    sheet("<row r=\"1\"><c r=\"A1\"/><c/></row><mergeCell ref=\"A1:B2\"/><dataValidations><dataValidation sqref=\"A1:XFD1048576\"/></dataValidations>"),
  ]), small);
  assert.deepEqual(facts, { font: { name: "Calibri", size: 11 }, rules: true });
});

test("size, entries and unpacked size are counted, not believed", async () => {
  await assert.rejects(checkXlsx(new Uint8Array(5_001), small), tooLarge);
  await assert.rejects(checkXlsx(zip(Array.from({ length: 6 }, (_, index) => sheet("", `a${index}`))), small), tooLarge);
  const bomb = "\0".repeat(60_000);
  await assert.rejects(checkXlsx(zip([sheet(bomb, "a"), sheet(bomb, "b")]), small), tooLarge, "two that are too large together");
  await assert.rejects(checkXlsx(zip([{ name: "a", text: bomb + bomb, declared: 10 }]), small), tooLarge, "a file that says less than it holds");
  await assert.rejects(checkXlsx(zip([sheet("", "a"), sheet("", "b")], { count: 1 }), small), notRead, "more entries than it says");
  await assert.rejects(checkXlsx(new TextEncoder().encode("no archive at all, but long enough"), small), notRead);
});

test("cells are counted over all sheets, also those that a range or a name makes", async () => {
  const cells = "<c r=\"A1\"/>".repeat(60);
  await checkXlsx(zip([sheet(cells)]), small);
  await assert.rejects(checkXlsx(zip([sheet(cells), sheet(cells, "xl/worksheets/sheet2.xml")]), small), tooLarge);
  await assert.rejects(checkXlsx(zip([sheet(cells), sheet(cells, "/xl/worksheets/sheet2.xml.x")]), small), tooLarge);
  for (const range of [
    `<mergeCell ref="A1:XFD1048576"/>`, `<mergeCell ref='A1:Z9'/>`, `<mergeCell a=">" ref="A1:Z9"/>`, `<mergeCell a=" ref='A1'" ref="A1:Z9"/>`,
    `<mergeCell ref="&#65;1&#x3A;Z9"/>`, `<!-- <c " --><mergeCell ref="A1:Z9"/>`, `<mergeCell\nref="Z9:A1"/>`,
  ]) await assert.rejects(checkXlsx(zip([sheet(range)]), small), tooLarge, range);
  for (const name of [`<definedName>S!$A$1:$Z$9</definedName>`, `<definedName a=">">S!$A$1:<!-- x -->$Z$9</definedName>`, `<definedName n="b">S!$A$1:$B$2,'a,b'!$A$1:$Z$9</definedName>`]) {
    await assert.rejects(checkXlsx(zip([{ name: "xl/workbook.xml", text: name }]), small), tooLarge, name);
  }
  // A tag that falls between two unpacked parts is still one tag.
  const long = ` ${"<x/>".repeat(16_383)}<mergeCell ref="A1:Z9"/>`;
  await assert.rejects(checkXlsx(zip([sheet(long)]), small), tooLarge);
  await assert.rejects(checkXlsx(zip([sheet(`<col min="1" max="99999999"/>`)]), small), notRead);
  // A described column makes all before it: once in a sheet, and again in the next one.
  const wide = `<cols><col min="1" max="3"/><col min="4" max="60"/></cols>`;
  await checkXlsx(zip([sheet(wide)]), small);
  await assert.rejects(checkXlsx(zip([sheet(wide), sheet(wide, "xl/worksheets/sheet2.xml")]), small), tooLarge);
});

test("a name that the reader would take for another is refused", async () => {
  await assert.rejects(checkXlsx(zip([sheet("", "xl/a/../worksheets/sheet1.xml")]), small), notRead);
  await assert.rejects(checkXlsx(zip([{ name: "a", text: "", extra: new Uint8Array([0x75, 0x70, 1, 0, 1]) }]), small), notRead);
});

test("text that other programs take for a formula is found, numbers are not", () => {
  const rows = [["=1", "+49 abc", "-", "@me"], ["-5", "+1.5 %", "-1,200.50", "a=b"], [" =x", "\t=x", "- milk", ""]];
  assert.deepEqual(formulaLike(rows).map(({ row, column }) => `${row}${column}`), ["00", "01", "02", "03", "20", "21", "22"]);
});
