import assert from "node:assert/strict";
import { test } from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { countOf, isSigned, notesFromShapes, onlyAdded, storageOf, type PdfMarks } from "../../../packages/ui/src/pdf-marks.ts";

/** A PDF of `pages` pages with a line of text on each, written by hand; the second one is turned. */
export function samplePdf(pages: number): Uint8Array<ArrayBuffer> {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, page) => `${4 + page * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let page = 0; page < pages; page += 1) {
    const text = `BT /F1 24 Tf 72 700 Td (Page ${page + 1} says hello) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ${page === 1 ? "/Rotate 90 " : ""}/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + page * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let file = "%PDF-1.4\n";
  const places = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, "latin1"));
}

const open = (bytes: Uint8Array) => getDocument({ data: new Uint8Array(bytes), useWasm: false, verbosity: 0 });
async function saved(bytes: Uint8Array, marks: PdfMarks): Promise<Uint8Array> {
  const loading = open(bytes);
  const document = await loading.promise;
  storageOf(marks).forEach((entry, index) => document.annotationStorage.setValue(`pdfjs_internal_editor_${index}`, entry));
  const next = await document.saveDocument();
  await loading.destroy();
  return next;
}
async function annotations(bytes: Uint8Array): Promise<Record<string, any>[][]> {
  const loading = open(bytes);
  const document = await loading.promise;
  const found = [];
  for (let page = 1; page <= document.numPages; page += 1) found.push(await (await document.getPage(page)).getAnnotations());
  await loading.destroy();
  return found;
}

const marks: PdfMarks = { removed: [], marks: [
  { kind: "highlight", page: 1, color: "#FFD60A", quads: [[72, 720, 200, 720, 72, 695, 200, 695]], text: "Page 1" },
  { kind: "note", page: 1, color: "#1F6FEB", at: [300, 500], right: [1, 0], up: [0, 1], text: "Zkontrolovat šroub (M4)" },
  { kind: "note", page: 2, color: "#FFD60A", at: [100, 100], right: [0, 1], up: [-1, 0], text: "On a turned page" },
  { kind: "ink", page: 2, color: "#E5342B", width: 2, points: [100, 100, 150, 140, 200, 100], group: 1 },
  { kind: "ink", page: 2, color: "#E5342B", width: 2, points: [100, 90, 200, 90], group: 1 },
  { kind: "ink", page: 2, color: "#E5342B", width: 2, points: [300, 300], group: 2 },
] };

test("marks are added after the file's own bytes as a Highlight, Text and Ink annotation", async () => {
  const original = samplePdf(3);
  const file = await saved(original, marks);
  assert.ok(onlyAdded(original, file));
  assert.equal(notesFromShapes(file, original.length), 2);
  assert.ok(onlyAdded(original, file), "making notes of the shapes leaves the original's bytes alone");
  const [first, second, third] = await annotations(file);
  const kinds = (page: Record<string, any>[]) => page.map(({ subtype }) => subtype).filter((kind) => kind !== "Popup").sort();
  assert.deepEqual([kinds(first), kinds(second), kinds(third)], [["Highlight", "Text"], ["Ink", "Ink", "Text"], []]);
  assert.equal(countOf(marks), 5);
  const note = first.find(({ subtype }) => subtype === "Text")!;
  assert.equal(note.contentsObj.str, "Zkontrolovat šroub (M4)");
  assert.equal(second.find(({ subtype, inkLists }) => subtype === "Ink" && inkLists.length === 2)?.borderStyle.width, 2);
});

test("a second save adds to the first, and a removed mark is gone from its page", async () => {
  const original = samplePdf(2);
  const once = await saved(original, marks);
  notesFromShapes(once, original.length);
  const note = (await annotations(once))[0].find(({ subtype }) => subtype === "Text")!;
  const twice = await saved(once, { marks: [marks.marks[0]], removed: [{ id: note.id, popup: note.popupRef, page: 1 }] });
  assert.ok(onlyAdded(once, twice));
  assert.equal(notesFromShapes(twice, once.length), 0);
  const [first] = await annotations(twice);
  assert.deepEqual(first.map(({ subtype }) => subtype), ["Highlight", "Highlight"]);
});

test("a signature in the file is noticed", () => {
  assert.equal(isSigned(samplePdf(1)), false);
  assert.equal(isSigned(new TextEncoder().encode("//B /ByteRang /ByteRange [0 1 2 3]")), true);
});
