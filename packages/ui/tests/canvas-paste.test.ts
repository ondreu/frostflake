import assert from "node:assert/strict";
import { test } from "node:test";
import { cardFor, filesOfClipboard, systemFiles, wordsWereCopied } from "../src/canvas-paste.ts";
import type { NoteHost } from "../src/host.ts";

const picture = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
const empty = new File([], "shot.png", { type: "image/png" });
const clipboard = (...files: File[]) => ({ files: files as unknown as FileList });

test("a picture on the clipboard is found; one without bytes is asked of the system where there is one to ask", () => {
  assert.deepEqual(filesOfClipboard(clipboard(picture), true), [picture]);
  assert.deepEqual(filesOfClipboard(clipboard(empty), true), []);
  assert.deepEqual(filesOfClipboard(clipboard(empty), false), [empty]);
});

test("copied cells and paragraphs stay words, although their program adds a picture of them", () => {
  assert.ok(wordsWereCopied("a\tb", "<html><head><style>td {color:red}</style></head><body><!--StartFragment--><table><tr><td>a</td><td>b</td></tr></table></body></html>"));
  assert.ok(!wordsWereCopied("https://snow.example/a.png", '<meta charset="utf-8"><img src="https://snow.example/a.png" alt="Ice">'));
  assert.ok(!wordsWereCopied("https://snow.example/a.png", ""), "an address beside a picture");
  assert.ok(!wordsWereCopied("", "<style>p{}</style><!-- x -->&nbsp;"));
});

test("a desktop gives the copied files, else the picture, and a screenshot whose file is gone is still a picture", async () => {
  const host = (rest: Partial<NoteHost>) => ({ clipboardFiles: async () => [], clipboardPicture: async () => null, ...rest }) as unknown as NoteHost;
  assert.deepEqual(await systemFiles(host({}), "Board.canvas"), []);
  assert.deepEqual(await systemFiles(host({ clipboardFiles: async () => ["/tmp/a.png"],
    importPaths: async ({ notePath }) => [{ path: `${notePath}/a.png`, embed: "" }] }), "Board.canvas"), ["Board.canvas/a.png"]);
  const gone = { clipboardFiles: async () => ["/tmp/a.png"], importPaths: async () => { throw new Error("gone"); } };
  const [shot] = await systemFiles(host({ ...gone, clipboardPicture: async () => new Uint8Array([1, 2]) }), "Board.canvas");
  assert.ok(shot instanceof File && shot.type === "image/png" && shot.size === 2);
  await assert.rejects(systemFiles(host(gone), "Board.canvas"), /gone/);
});

test("a card has the shape of its picture and never fills the board", () => {
  assert.deepEqual(cardFor(200, 100), { width: 200, height: 100 });
  assert.deepEqual(cardFor(2880, 1800), { width: 480, height: 300 });
  assert.deepEqual(cardFor(2, 2), { width: 60, height: 60 });
});
