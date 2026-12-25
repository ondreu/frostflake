// Tables to XLSX files and back, with ExcelJS and the real wasm core: values,
// formulas, sheets and formats survive, and what does not is named.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { FILE_LIMIT, planExport, planImport, withoutNames } = await import("../../../../packages/ui/src/grid-excel.ts");
const { blockBook, fileBook, fileValues, plainSheet, readSheets } = await import("../../../../packages/ui/src/sheet-book.ts");
const { Workbook } = createRequire(new URL("../../package.json", import.meta.url))("exceljs") as typeof import("exceljs");

const kinds = (losses: { kind: string }[]) => losses.map(({ kind }) => kind).sort();
const NOTE = "# Costs\n\n```csv\nItem,Qty,Price,Total,Due\n**Pear**,2,$3.50,=B2*C2,2026-03-08\nApple,10,$1.25,=B3*C3,=E2+7\n[Shop](https://example.org/a),,,=SUM(D$2:D3),\n```\n\n"
  + "# Share\n\n| Part | Of |\n| --- | --- |\n| Rent | 15 % |\n\n# Totals\n\n```csv\nWhat,Value\nAll,='Costs'!D4\nPart,='Share'!B2*B2\nGood,=B2>10\nBad,=1/0\n```\n";

async function reopened(bytes: Uint8Array) {
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  return workbook;
}

test("a note goes to XLSX with values, formulas, sheets and formats, and comes back the same", async () => {
  const { host } = await realVault({ "Shop.md": NOTE });
  const sheets = (await readSheets(host, NOTE)).map(plainSheet);
  const { losses, write } = await planExport(host, sheets);
  assert.deepEqual(losses, []);
  const bytes = await write();
  const file = await reopened(bytes);
  assert.deepEqual(file.worksheets.map(({ name }) => name), ["Costs", "Share", "Totals"]);
  const costs = file.getWorksheet("Costs")!;
  assert.deepEqual([costs.getCell("D2").formula, costs.getCell("D2").result, costs.getCell("D2").numFmt], ["B2*C2", 7, "[$$]0.00"]);
  assert.equal((costs.getCell("E3").result as Date).toISOString().slice(0, 10), "2026-03-15", "a date is a date there");
  assert.equal(costs.getCell("A2").text, "Pear");
  assert.equal((costs.getCell("A4").value as { hyperlink: string }).hyperlink, "https://example.org/a");
  assert.equal(file.getWorksheet("Share")!.getCell("B2").value, 0.15);
  assert.equal(file.getWorksheet("Totals")!.getCell("B4").result, true);
  assert.deepEqual(file.getWorksheet("Totals")!.getCell("B5").result, { error: "#DIV/0!" });

  const back = await planImport(host, bytes);
  assert.deepEqual(back.losses, []);
  assert.deepEqual(back.sheets, sheets.map(({ name, rows }) => ({ name, rows })));
});

test("an import names what a table here cannot hold", async () => {
  const { host } = await realVault({});
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet("Plan");
  sheet.addRows([["Name", "Amount", "Note"], ["A*b*", 1234.5, "007"], ["Merged", 3, null], ["Old", 4, null]]);
  sheet.getCell("B2").numFmt = '#,##0.00 "Kč"';
  sheet.getCell("B3").numFmt = "0.0E+0;[Red]-0.0";
  sheet.getCell("B4").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFF0000" } };
  sheet.getCell("C4").value = { formula: "OFFSET(B4,0,0)", result: 4 };
  sheet.mergeCells("A3:A4");
  sheet.getCell("A2").note = "ask first";
  const hidden = workbook.addWorksheet("Old", { state: "hidden" });
  hidden.addRows([["x"], [1]]);
  workbook.definedNames.add("Plan!$B$2:$B$4", "Amounts");
  sheet.getCell("C3").value = { formula: 'SUM(Amounts)&"Amounts"', result: "1241.5Amounts" };
  sheet.getCell("D3").value = { formula: "SUM(D2,Amounts)", result: 1241.5 };
  const { sheets, losses } = await planImport(host, new Uint8Array(await workbook.xlsx.writeBuffer()));
  assert.deepEqual(sheets.map(({ name }) => name), ["Plan", "Old"]);
  const rows = sheets[0].rows;
  assert.equal(rows[1][0], "A\\*b\\*", "text that is not bold does not become it");
  assert.equal(rows[2][0], "Merged");
  assert.equal(rows[3][0], "", "a merged cell does not repeat its text");
  assert.equal(rows[3][2], "4", "the value of a formula that this app does not have");
  assert.equal(rows[2][2], '=SUM(Plan!$B$2:$B$4)&"Amounts"');
  for (const kind of ["merged", "style", "comment", "hidden", "names", "formula_value", "look", "text_number", "joined"]) assert.ok(kinds(losses).includes(kind), `${kind} in ${kinds(losses)}`);
  assert.deepEqual(losses.find(({ kind }) => kind === "formula_value")!.cells, ["Plan!C4"]);
});

test("an export names what Excel cannot hold", async () => {
  const { host } = await realVault({});
  const { losses } = await planExport(host, [{ name: "A name longer than thirty-one letters", formulas: [], rows: [
    ["Qty", "Id", "See"], ["2", "12345678901234567890", "[[Plan]]"], ["=[@Qty]", "=NOPE(1)", ""], ["=SUM([Id])", "x".repeat(40_000), ""]] }]);
  assert.deepEqual(kinds(losses), ["column_names", "embeds", "formula_text", "long_number", "long_text", "sheet_name"]);
});

test("a CSV file goes with the files its formulas read, and is computed with them", async () => {
  const main = "What,Value\nRent,='Costs'!B2*2\nLost,='Nowhere'!A1\n";
  const { host, text } = await realVault({ "Money/Year.csv": main, "Money/Costs.csv": "Item,Price\nRent,='Rates'!A2\n", "Money/Rates.csv": "Rate\n100\n", "Rates.csv": "Rate\n5\n" });
  const grid = await host.sheet(main);
  assert.ok("rows" in grid);
  const shown = await fileValues(host, "Money/Year.csv", main, grid.rows);
  assert.deepEqual(shown, { values: [[null, null], [null, "200"], [null, "#REF!"]] });
  const book = await fileBook(host, "Money/Year.csv", grid.rows);
  assert.deepEqual(book.map(({ name }) => name), ["Year", "Costs", "Rates"]);
  const { write } = await planExport(host, book);
  assert.equal((await reopened(await write())).getWorksheet("Year")!.getCell("B2").result, 200);
  assert.equal(await text("Money/Year.csv"), main, "the source file is not touched");
  assert.deepEqual((await blockBook(host, NOTE, 1)).map(({ name }) => name), ["Totals", "Costs", "Share"]);
});

test("the app and the core name the tables of a note the same", async () => {
  const note = "| a |\n| --- |\n| 1 |\n\n# Same\n\n```csv\nx\n2\n```\n\n```tsv\ny\n3\n```\n\n## Own\n\n```csv\nz\n='Table 1'!A2+'Table 2'!A2+'Table 3'!A2+'own'!A3\n4\n```\n";
  const { host } = await realVault({});
  const sheets = await readSheets(host, note);
  assert.deepEqual(sheets.map(({ name }) => name), ["Table 1", "Table 2", "Table 3", "Own"]);
  assert.equal(sheets[3].formulas![1][0], "10");
});

test("names of ranges become addresses, texts and functions do not", () => {
  const names = new Map([["rate", "Set!$B$1"], ["sum", "Set!$B$2"]]);
  assert.equal(withoutNames('=SUM(Rate)*"Rate"+\'Rate\'!A1+Rate!A1+RATE(1,2,3)+rate', names), '=SUM(Set!$B$1)*"Rate"+\'Rate\'!A1+Rate!A1+RATE(1,2,3)+Set!$B$1');
});

test("a file with a password or no workbook at all is refused in plain words", async () => {
  const { host } = await realVault({});
  await assert.rejects(planImport(host, new TextEncoder().encode("not a zip")), /cannot be read as an XLSX workbook/);
});

const { checkXlsx } = await import("../../../../packages/ui/src/xlsx-guard.ts");
const { CellWriter, planCsv } = await import("../../../../packages/ui/src/cell-write.ts");
const { moveCells } = await import("../../../../packages/ui/src/grid-formula.ts");
const { csvBytes } = await import("../../../../packages/ui/src/sheet-losses.ts");

test("an import names a text with =, a time that is rounded, and another font", async () => {
  const { host } = await realVault({});
  const made = async (font?: Parameters<typeof Object.assign>[0]) => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Log");
    const time = 45_296 / 86_400;
    sheet.addRows([["What", "When"], ["=foo", time + 0.5 / 86_400], ["ok", time], [{ text: "a", hyperlink: "https://example.org/" }, time]]);
    for (const cell of ["B2", "B3", "B4"]) sheet.getCell(cell).numFmt = "h:mm:ss";
    sheet.getCell("A4").font = { underline: true };
    if (font) sheet.getCell("A3").font = font;
    return planImport(host, new Uint8Array(await workbook.xlsx.writeBuffer()));
  };
  const { sheets, losses } = await made();
  assert.deepEqual(sheets[0].rows[1], [" =foo", "12:34:57"]);
  assert.deepEqual(losses.map(({ kind, cells }) => [kind, cells]).sort(), [["look", ["B2"]], ["text_formula", ["A2"]]]);
  for (const font of [{ name: "Comic Sans MS" }, { size: 20 }, { underline: true }]) assert.ok(kinds((await made(font)).losses).includes("style"), JSON.stringify(font));
});

test("a workbook that would cost too much is refused before it is opened, and by all its sheets together", async () => {
  const { host } = await realVault({});
  const workbook = new Workbook();
  // Each sheet is within its own limit, and holds two cells.
  for (const name of ["A", "B", "C"]) { workbook.addWorksheet(name).getCell("A1").value = "x"; workbook.getWorksheet(name)!.getCell("Z15000").value = 1; }
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  await checkXlsx(bytes);
  await assert.rejects(planImport(host, bytes, () => FILE_LIMIT), /too large to import safely/);
  const merged = new Workbook();
  merged.addWorksheet("M").getCell("A1").value = "x";
  const { default: JSZip } = await import(createRequire(createRequire(new URL("../../package.json", import.meta.url)).resolve("exceljs")).resolve("jszip"));
  const zip = await JSZip.loadAsync(await merged.xlsx.writeBuffer());
  const page = await zip.file("xl/worksheets/sheet1.xml").async("string");
  zip.file("xl/worksheets/sheet1.xml", page.replace("</sheetData>", "</sheetData><mergeCells><mergeCell ref=\"A1:XFD1048576\"/></mergeCells>"));
  const start = Date.now();
  await assert.rejects(planImport(host, await zip.generateAsync({ type: "uint8array" })), /too large to import safely/);
  assert.ok(Date.now() - start < 5_000);
});

const SORTED = "# Costs\n\n```csv\nItem,Price\nTea,9\nMilk,1\n```\n\n# Sum\n\n```csv\nWhat,Value\nTea,=Costs!B2\nMilk,=Costs!B3\nCup,5\n```\n";

test("a sort goes by the values that other tables give, and is refused without them", async () => {
  const { host } = await realVault({
    "Shop.md": SORTED, "Gone.md": SORTED.replace("# Costs", "# Prices"),
    "Year.csv": "What,Value\nTea,=Costs!B2\nMilk,=Costs!B3\nCup,5\n", "Costs.csv": "Item,Price\nTea,9\nMilk,1\n",
    "Lost/Year.csv": "What,Value\nTea,=Costs!B2\nCup,5\n",
  });
  const sort = { edit: { op: "sort", column: 1, descending: false } } as Parameters<typeof planCsv>[2];
  assert.match((await planCsv(host, { note: await host.readNote("Shop.md"), blockIndex: 1 }, sort)).source, /Milk,=Costs!B3\nCup,5\nTea,=Costs!B2\n/);
  assert.match((await planCsv(host, { note: await host.readNote("Year.csv") }, sort)).source, /Milk,=Costs!B3\nCup,5\nTea,=Costs!B2\n/);
  for (const place of [{ note: await host.readNote("Gone.md"), blockIndex: 1 }, { note: await host.readNote("Lost/Year.csv") }]) {
    await assert.rejects(planCsv(host, place, sort), { code: "sheet_unreadable" });
  }
  await assert.rejects(host.csvBlockToTable((await host.readNote("Gone.md")).source, 1));
});

const COSTS = "Item,Price\nTea,9\nMilk,1\n";
const costRows = (text: string) => text.trimEnd().split("\n").map((line) => line.split(","));

async function costs(files: Record<string, string>) {
  const vault = await realVault({ "a/Costs.csv": COSTS, "b/Year.csv": "What\n=Costs!B2\n", ...files });
  const seen = { unsaved: [] as unknown[], followed: [] as string[][] };
  let note = await vault.host.readNote("a/Costs.csv");
  const writer = new CellWriter(vault.host, { note }, { show: () => undefined, unsaved: (all) => { seen.unsaved = all; },
    saved: (place, _written, followed = []) => { note = place.note; seen.followed.push(followed); } });
  return { ...vault, writer, seen, rows: () => costRows(note.source) };
}

test("formulas in the files beside a CSV file follow its cells, and Undo and Redo take every file along", async () => {
  const YEAR = "What,All\n=Costs!$B$2,=SUM(Costs!B2:B3)\n";
  const drag = (rows: string[][]) => moveCells(rows, { top: 1, left: 1, bottom: 1, right: 1 }, { row: 4, column: 3 }, true)!;
  for (const [name, change, year] of [
    ["insert", { op: "insert_row", row: 1 }, "What,All\n=Costs!$B$3,=SUM(Costs!B3:B4)\n"],
    ["delete", { op: "delete_row", row: 1 }, "What,All\n=Costs!#REF!,=SUM(Costs!B2:B2)\n"],
    ["column", { op: "insert_column", column: 0 }, "What,All\n=Costs!$C$2,=SUM(Costs!C2:C3)\n"],
    ["duplicate", { op: "duplicate_column", column: 0 }, "What,All\n=Costs!$C$2,=SUM(Costs!C2:C3)\n"],
    ["sort", { op: "sort", column: 1, direction: "ascending" }, "What,All\n=Costs!$B$3,=SUM(Costs!B2:B3)\n"],
    ["drag", null, "What,All\n=Costs!$D$5,=SUM(Costs!B2:B3)\n"],
  ] as const) {
    const { writer, seen, text, rows } = await costs({ "a/Year.csv": YEAR });
    if (change) await writer.structure(change as Parameters<typeof writer.structure>[0], rows());
    else { const { cells, moved } = drag(rows()); await writer.cells(cells, rows(), undefined, moved); }
    assert.deepEqual(seen.unsaved, [], name);
    assert.equal(await text("a/Year.csv"), year, name);
    assert.deepEqual(seen.followed.at(-1), ["a/Year.csv"], name);
    const after = await text("a/Costs.csv");
    assert.notEqual(after, COSTS);
    await writer.undo();
    assert.deepEqual([await text("a/Costs.csv"), await text("a/Year.csv")], [COSTS, YEAR], `${name}, taken back`);
    await writer.redo();
    assert.deepEqual([await text("a/Costs.csv"), await text("a/Year.csv")], [after, year], `${name}, made again`);
    assert.equal(await text("b/Year.csv"), "What\n=Costs!B2\n", "another folder has its own Costs");
  }
});

test("an Undo leaves no formula behind that was written since, and none that was changed", async () => {
  const { writer, seen, store, text, rows } = await costs({ "a/Year.csv": "What\n=Costs!B3\n" });
  const encode = (value: string) => new TextEncoder().encode(value);
  await writer.structure({ op: "insert_row", row: 1 }, rows());
  // Written after the row was added: it reads Tea, and still does when the row goes.
  await store.writeIf("a/New.csv", encode("What\n=Costs!B3\n"), null);
  await writer.undo();
  assert.deepEqual([await text("a/Costs.csv"), await text("a/Year.csv"), await text("a/New.csv")], [COSTS, "What\n=Costs!B3\n", "What\n=Costs!B2\n"]);
  await writer.redo();
  assert.equal(await text("a/New.csv"), "What\n=Costs!B3\n");
  const [costsNow, { revision }] = [await text("a/Costs.csv"), await store.read("a/Year.csv")];
  await store.writeIf("a/Year.csv", encode("What\n=Costs!B4*2\n"), revision);
  await writer.undo();
  assert.deepEqual([await text("a/Costs.csv"), await text("a/Year.csv")], [costsNow, "What\n=Costs!B4*2\n"], "nothing is taken back");
  assert.match(JSON.stringify(seen.unsaved), /Year\.csv/, "it says why");
});

test("a file beside it in another encoding stops the change only when it may read these cells", async () => {
  const latin = (value: string) => Uint8Array.from(value, (letter) => letter.charCodeAt(0));
  const { writer, seen, store, text, rows } = await costs({});
  await store.writeIf("a/Bank.csv", latin("N\u00e1zev,K\u010d".replace("\u010d", "\u00e8")), null);
  await writer.structure({ op: "insert_row", row: 1 }, rows());
  assert.deepEqual(seen.unsaved, [], "a bank's export is not in the way");
  await writer.undo();
  await store.writeIf("a/Plan.csv", latin("N\u00e1zev\n=Costs!B2\n"), null);
  await writer.structure({ op: "insert_row", row: 1 }, rows());
  assert.equal(await text("a/Costs.csv"), COSTS);
  assert.match(JSON.stringify(seen.unsaved), /Plan\.csv/, "it is named");
});

test("when one file cannot be written, none stays changed", async () => {
  const YEAR = "What\n=Costs!B2\n";
  const { host, writer, seen, text, rows } = await costs({ "a/Year.csv": YEAR, "a/Zum.csv": YEAR });
  const edit = host.editNote.bind(host);
  host.editNote = async (request) => {
    if (request.path === "a/Zum.csv") throw { kind: "failed", code: "storage_failed", message: "The disk is full." };
    return edit(request);
  };
  await writer.structure({ op: "delete_row", row: 1 }, rows());
  assert.deepEqual([await text("a/Costs.csv"), await text("a/Year.csv"), await text("a/Zum.csv")], [COSTS, YEAR, YEAR]);
  assert.match(JSON.stringify(seen.unsaved), /disk is full/);
});

test("a dragged cell takes the formulas of the note's other tables along", async () => {
  const { host } = await realVault({ "Shop.md": SORTED });
  const rows = [["Item", "Price"], ["Tea", "9"], ["Milk", "1"]];
  const { cells, moved } = moveCells(rows, { top: 1, left: 1, bottom: 2, right: 1 }, { row: 1, column: 3 }, true)!;
  const { source } = await planCsv(host, { note: await host.readNote("Shop.md"), blockIndex: 0 }, { cells, moved });
  assert.match(source, /Tea,=Costs!D2\nMilk,=Costs!D3\nCup,5/);
});

test("a CSV file made from a workbook has the mark that Excel needs", () => {
  assert.deepEqual([...csvBytes("a", true)].slice(0, 4), [0xef, 0xbb, 0xbf, 97]);
  assert.equal(csvBytes("a")[0], 97);
});
