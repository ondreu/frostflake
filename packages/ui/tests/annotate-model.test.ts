import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { blurCell, canRedo, canUndo, cellMeans, editedName, editIn, isEditedName, newTarget, originalPlaces, quoteMarkdown, rectBetween, redo, shown, stepsOf, stepTo, undo, withEdit, withoutHidden, writableType, type Edit, type Mark } from "../src/annotate-model.ts";

const edit: Edit = {
  original: "Pictures/žluť 1.jpg", hash: "0123456789abcdef", width: 4000, height: 3000, crop: { x: 10, y: 10, width: 500, height: 400 },
  marks: [
    { kind: "pen", color: "#D92D20", width: 8, points: [20, 20, 30.4, 40, 60, 80] },
    { kind: "arrow", color: "#111111", width: 8, from: [20, 20], to: [90, 90] },
    { kind: "box", color: "#FFFFFF", width: 4, rect: { x: 40, y: 40, width: 60, height: 60 } },
    { kind: "text", color: "#1D5FD1", width: 40, at: [50, 60], text: "Zde\nšroub" },
    { kind: "highlighter", color: "#FFD60A", width: 40, points: [50, 60, 90, 60] },
    { kind: "blur", rect: { x: 100, y: 100, width: 80, height: 30 } },
  ],
};
/** A PNG of one pixel, and a JPEG's first segments: enough to find a place for the marks. */
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes: Uint8Array) => { let c = 0xFFFFFFFF; for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(body));
  return Buffer.concat([head, body, tail]);
}
const png = new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10]),
  chunk("IHDR", Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0)), chunk("IDAT", deflateSync(Uint8Array.of(0, 1, 2, 3))), chunk("IEND", new Uint8Array())]));
const jpeg = Uint8Array.of(0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2, 0xFF, 0xDB, 0, 3, 9, 0xFF, 0xDA, 0, 2, 7, 7, 0xFF, 0xD9);

test("the marks are kept inside a PNG and a JPEG, and the picture's own bytes stay", () => {
  for (const bytes of [png, jpeg]) {
    const file = withEdit(bytes, edit);
    assert.deepEqual(editIn(file), edit);
    assert.equal(editIn(bytes), null);
    // Taking the added part out gives the picture as it was.
    const added = file.length - bytes.length;
    const from = [...file.keys()].find((at) => file[at] !== bytes[at])!;
    const cut = [0, 1, 2, 3, 4].map((back) => new Uint8Array([...file.subarray(0, from - back), ...file.subarray(from - back + added)]));
    assert.ok(cut.some((one) => Buffer.from(one).equals(Buffer.from(bytes))));
  }
  const at = Buffer.from(withEdit(png, edit)).indexOf("iTXt");
  const file = Buffer.from(withEdit(png, edit));
  const size = file.readUInt32BE(at - 4);
  assert.equal(file.readUInt32BE(at + 4 + size), crc(file.subarray(at, at + 4 + size)), "the chunk's checksum is right, so strict readers open the file");
});

test("marks longer than one JPEG segment are kept whole", () => {
  const long: Mark = { kind: "pen", color: "#D92D20", width: 8, points: Array.from({ length: 60_000 }, (_, at) => at % 3000) };
  assert.deepEqual(editIn(withEdit(jpeg, { ...edit, marks: [long] }))?.marks, [long]);
});

test("a broken or hostile edit inside a picture is not used", () => {
  const damaged = (change: object) => editIn(withEdit(png, { ...edit, ...change } as Edit));
  assert.equal(damaged({ original: "../secret.png" }), null);
  assert.equal(damaged({ original: ".frostflake/types.json" }), null);
  assert.equal(damaged({ marks: [{ kind: "pen", color: "url(x)", width: 3, points: [1, 2] }] }), null);
  assert.equal(damaged({ marks: [{ kind: "pen", color: "#000000", width: 3, points: [1, null] }] }), null);
  assert.equal(damaged({ crop: { x: 0, y: 0, width: -4, height: 2 } }), null);
  assert.equal(editIn(withEdit(png, edit).subarray(0, 120)), null);
});

test("Undo walks back through a saved picture's marks, the crop first, and Redo forward", () => {
  let steps = stepsOf(edit);
  assert.deepEqual(shown(steps).crop, edit.crop);
  steps = undo(steps);
  assert.deepEqual([shown(steps).crop, shown(steps).marks.length], [null, 6]);
  steps = undo(undo(steps));
  assert.equal(shown(steps).marks.length, 4);
  assert.equal(shown(redo(steps)).marks.length, 5);
  steps = stepTo(steps, { marks: [], crop: null });
  assert.equal(canRedo(steps), false);
  while (canUndo(steps)) steps = undo(steps);
  assert.deepEqual(shown(steps), { marks: [], crop: null });
});

test("a mark wholly outside the crop is not kept in the file", () => {
  const secret: Mark = { kind: "text", color: "#111111", width: 40, at: [2000, 2000], text: "PIN 1234" };
  assert.deepEqual(withoutHidden({ marks: [...edit.marks, secret], crop: edit.crop }).marks, edit.marks);
  assert.equal(withoutHidden({ marks: [secret], crop: null }).marks.length, 1);
});

test("a rectangle stays inside the picture, on whole pixels, whichever way it was drawn", () => {
  assert.deepEqual(rectBetween([50.4, 60.6], [10.2, -5], 100, 80), { x: 10, y: 0, width: 41, height: 61 });
  assert.deepEqual(rectBetween([90, 70], [400, 400], 100, 80), { x: 90, y: 70, width: 10, height: 10 });
});

test("a blurred cell is as tall as a line of the covered text, and is one rounded mean", () => {
  assert.equal(blurCell({ x: 0, y: 0, width: 600, height: 60 }, 1000), 45);
  assert.equal(blurCell({ x: 0, y: 0, width: 600, height: 30 }, 4800), 80);
  // Black and white columns: the text's own pattern. Every cell comes out the same.
  const data = new Uint8ClampedArray(40 * 20 * 4).map((_, at) => at % 4 === 3 ? 255 : Math.floor(at / 4) % 2 ? 255 : 0);
  const means = cellMeans(data, 40, 20, 10);
  assert.deepEqual([means.width, means.height], [4, 2]);
  assert.equal(new Set(means.data.filter((_, at) => at % 4 !== 3)).size, 1);
});

test("the edited file's name, and which names are edited ones", () => {
  assert.equal(editedName("photo.jpeg", "image/jpeg"), "photo (edited).jpg");
  assert.equal(editedName("photo (edited) 2.png", "image/png"), "photo (edited).png");
  assert.equal(editedName("a.webp", "image/webp"), "a (edited).webp");
  assert.equal(isEditedName("a (edited).webp"), true);
  assert.equal(editedName("no ending", "image/png"), "no ending (edited).png");
  assert.equal(isEditedName("photo (edited) 2.png"), true);
  assert.equal(isEditedName("photo edited.png"), false);
  assert.deepEqual(originalPlaces("A/x (edited).png", "B/x.png"), ["A/x.png", "B/x.png"]);
});

test("the embed keeps its folder and its way of writing", () => {
  assert.equal(newTarget("photo.jpg", "Files/photo (edited).jpg", true), "photo (edited).jpg");
  assert.equal(newTarget("Files/photo.jpg", "Files/photo (edited).jpg", true), "Files/photo (edited).jpg");
  assert.equal(newTarget("../My%20files/a.png", "My files/a (edited).png", false), "../My%20files/a%20%28edited%29.png");
});

test("a quote names its page and stays plain text in the note", () => {
  assert.equal(quoteMarkdown("First *line*\n  # not a heading\n1. no list\n", "Docs/Manual [v2].pdf", 3),
    "> First \\*line\\*\n> \\# not a heading\n> 1\\. no list\n>\n> — [[Docs/Manual [v2].pdf#page=3|Manual  v2, page 3]]\n");
});

const riff = (name: string, body: number[]) => [...Buffer.from(name), body.length, 0, 0, 0, ...body, ...(body.length % 2 ? [0] : [])];
const webp = (...chunks: number[][]) => { const all = chunks.flat(); return Uint8Array.from([...Buffer.from("RIFF"), all.length + 4, 0, 0, 0, ...Buffer.from("WEBP"), ...all]); };

test("a WebP carries its marks in a chunk of its own, and stays a whole file", () => {
  // 100 by 50 pixels, lossy.
  const plain = webp(riff("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 100, 0, 50, 0, 7]));
  const marked = withEdit(plain, edit);
  assert.deepEqual(editIn(marked), edit);
  assert.equal(editIn(plain), null);
  assert.equal(new DataView(marked.buffer).getUint32(4, true), marked.length - 8);
  assert.equal(Buffer.from(marked.subarray(12, 16)).toString(), "VP8X");
  assert.deepEqual([...marked.subarray(24, 30)], [99, 0, 0, 49, 0, 0]);
  assert.equal(writableType(marked), "image/webp");
});

test("only a still picture in a format that can be written takes marks into itself", () => {
  assert.equal(writableType(webp(riff("VP8X", Array(10).fill(0)), riff("ANIM", [0, 0]))), null);
  assert.equal(writableType(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])), "image/jpeg");
  assert.equal(writableType(new TextEncoder().encode("GIF89a")), null);
  assert.equal(writableType(new TextEncoder().encode("<svg/>")), null);
  const png = (...names: string[]) => Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10, ...names.flatMap((name) => [0, 0, 0, 0, ...Buffer.from(name), 0, 0, 0, 0])]);
  assert.equal(writableType(png("IHDR", "IDAT")), "image/png");
  assert.equal(writableType(png("IHDR", "acTL", "IDAT")), null);
});
