import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { beat, movementsOf, reportText, type Recording } from "../src/movement-report.ts";

const FRAME = 1000 / 60;
const frames = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index * FRAME);
const still = (): Recording => ({ seconds: 2, frames: frames(1000, 120), moving: [], acts: [], busy: [], about: [["Version", "1.0"]] });

test("a recording is cut into movements, each with the pictures it lost", () => {
  const recording = still();
  // Two pictures of the first movement never came.
  recording.frames = recording.frames.filter((_, index) => index !== 14 && index !== 15);
  recording.moving = [
    ...recording.frames.slice(10, 22).map((at) => ({ at, kind: "side panel" })),
    ...recording.frames.slice(60, 70).map((at) => ({ at, kind: "menu" })),
  ];
  recording.acts = [recording.frames[8]!];
  const [panel, menu] = movementsOf(recording);
  assert.equal(panel!.kind, "side panel");
  assert.equal(panel!.lost, 2);
  assert.equal(Math.round(Math.max(...panel!.gaps)), 50);
  assert.equal(Math.round(panel!.waited!), 33);
  assert.deepEqual([menu!.kind, menu!.lost], ["menu", 0]);
});

test("a page that is late still knows how long the movement was", () => {
  const recording = still();
  const at = recording.frames[10]!;
  recording.moving = [{ at, kind: "side panel", until: at + 240 }];
  recording.pictures = [at, at + 17, at + 217, at + 234];
  const [panel] = movementsOf(recording);
  assert.deepEqual([Math.round(panel!.to - panel!.from), panel!.lost], [240, 11]);
});

test("the pictures the window got count, not the frames of the page", () => {
  const recording = still();
  recording.moving = recording.frames.slice(10, 40).map((at) => ({ at, kind: "note" }));
  recording.pictures = recording.frames.filter((_, index) => index % 2 === 0);
  const [note] = movementsOf(recording);
  assert.ok(note!.lost >= 13, `every other picture is lost: ${note!.lost}`);
});

test("a screen of 120 pictures a second is measured by its own beat", () => {
  assert.equal(Math.round(beat(Array.from({ length: 100 }, (_, index) => index * 1000 / 120)) * 10), 83);
  assert.equal(beat([]), FRAME);
});

test("the file says what was slow, and an empty recording is no error", () => {
  const recording = still();
  recording.moving = recording.frames.slice(10, 22).map((at) => ({ at, kind: "dialog" }));
  recording.busy = [{ at: recording.frames[12]!, ms: 180 }, { at: recording.frames[80]!, ms: 60 }];
  const text = reportText(recording);
  assert.match(text, /^Version: 1\.0$/m);
  assert.match(text, /Movements: 1\n/);
  assert.match(text, /180 ms {2}during: dialog/);
  assert.match(text, /60 ms$/m);
  assert.match(reportText({ ...still(), frames: [] }), /Movements: 0/);
});

// Each kind is one of the app's own words. What the page holds (its text, the
// path of a file, a class that a note brings) is never read.
test("the recorder reads nothing of a note", () => {
  for (const file of ["movement-recorder.ts", "movement-report.ts"]) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    assert.doesNotMatch(source, /innerText|innerHTML|outerHTML|getAttribute|\.className\b(?! = )|\.id\b|\.title\b|\.key\b|\.code\b|location\b|\.value\b/, file);
    for (const [read] of source.matchAll(/[\w.]+\.textContent(?! = )/g)) assert.fail(`${file} reads ${read}`);
  }
});
