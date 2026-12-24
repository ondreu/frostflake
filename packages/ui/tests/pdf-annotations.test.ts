import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteMarkdown } from "../src/annotate-model.ts";
import { annotationLink, annotationsOf, findAnnotation, placeIn, placeText, readAnnotations, type PdfDocument } from "../src/pdf-annotations.ts";

const quad = (x: number, y: number) => [x, y + 10, x + 100, y + 10, x, y, x + 100, y];
const highlight = (id: string, y: number, words = "Wait until the pres-\nsure gauge\nshows zero") => ({ id, subtype: "Highlight", rect: [70, y, 170, y + 10], quadPoints: Float32Array.from([...quad(70, y), ...quad(70, y - 14)]), overlaidText: words, contentsObj: { str: "" }, hasAppearance: true });
const note = (id: string, y: number, text: string) => ({ id, subtype: "Text", rect: [400, y, 420, y + 20], quadPoints: null, contentsObj: { str: text }, popupRef: "99R", hasAppearance: false });
const pdf = (...pages: unknown[][]): PdfDocument => ({ numPages: pages.length, getPage: async (page) => ({ getAnnotations: async () => pages[page - 1] }) });

test("a list has the kind, the marked words or the comment, from the top of each page down", async () => {
  const all = await readAnnotations(pdf([], [note("8R", 100, " Ask Jana "), { id: "9R", subtype: "Popup", rect: [0, 0, 1, 1] }, { id: "4R", subtype: "Link", rect: [0, 0, 1, 1] }, highlight("7R", 700)]));
  assert.deepEqual(all.map(({ id, page, kind, words, comment }) => [id, page, kind, words, comment]),
    [["7R", 2, "Highlight", "Wait until the pressure gauge shows zero", ""], ["8R", 2, "Text", "", "Ask Jana"]]);
  assert.equal(all[0].places.length, 2, "one place for each line");
});

test("a page that cannot be read hides only its own annotations", async () => {
  const good = pdf([highlight("7R", 700)], [], [note("8R", 100, "Here")]);
  const broken: PdfDocument = { numPages: 3, getPage: async (page) => page === 2 ? Promise.reject(new Error("damaged")) : good.getPage(page) };
  assert.deepEqual((await readAnnotations(broken)).map(({ id }) => id), ["7R", "8R"]);
});

test("a link finds its annotation again: renumbered, or behind pages that came before it", async () => {
  const [one] = annotationsOf([highlight("7R", 700)], 1);
  const { page, annotation } = placeIn(placeText(one))!;
  assert.deepEqual({ page, annotation }, { page: 1, annotation: { id: "7R", mark: one.mark } });
  const find = (document: PdfDocument) => findAnnotation(document, { page, annotation: annotation! });
  assert.equal((await find(pdf([note("8R", 1, "x"), highlight("7R", 700)])))?.id, "7R");
  assert.deepEqual(await find(pdf([], [highlight("31R", 700.02)])).then((found) => [found?.id, found?.page]), ["31R", 2]);
});

test("a gone annotation is gone, also when another one has its number now", async () => {
  const [one] = annotationsOf([highlight("7R", 700)], 1);
  const { page, annotation } = placeIn(placeText(one))!;
  assert.equal(await findAnnotation(pdf([highlight("7R", 300)]), { page, annotation: annotation! }), null);
  assert.equal(await findAnnotation(pdf([]), { page: 9, annotation: annotation! }), null);
});

test("links that name only a page, or an annotation the way Obsidian does", async () => {
  assert.deepEqual(placeIn("page=3"), { page: 3 });
  assert.deepEqual(placeIn("page=0"), { page: 1 });
  assert.equal(placeIn("Heading"), undefined);
  assert.equal(placeIn(undefined), undefined);
  const { page, annotation } = placeIn("page=1&annotation=7R")!;
  assert.equal((await findAnnotation(pdf([highlight("7R", 300)]), { page, annotation: annotation! }))?.id, "7R");
});

test("a copied link is one link, whatever the annotation says", () => {
  const [one] = annotationsOf([highlight("7R", 700, "See [[x]] | `a` #tag\nand a line that goes on for much longer than a link should")], 3);
  const link = annotationLink("Files/manual.pdf", one, "manual [v2], page 3");
  assert.equal(link, `[[Files/manual.pdf#page=3&annotation=7R&mark=${one.mark}|manual v2 , page 3: See x a tag and a line that goes on for much…]]`);
  assert.equal(annotationLink("a.pdf", { ...one, words: "", comment: "" }, "a, page 3"), `[[a.pdf#${placeText(one)}|a, page 3]]`);
  assert.match(quoteMarkdown("Words", "a.pdf", 3, placeText(one)), /\[\[a\.pdf#page=3&annotation=7R&mark=[0-9a-f]{8}\|a, page 3\]\]/);
});
