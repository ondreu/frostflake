import assert from "node:assert/strict";
import { test } from "node:test";
import { conflictStore, diffLines, foldUnchanged, reviewLabel, type ComparedLine } from "../src/conflicts.ts";

const same = (text: string) => ({ side: "same" as const, text });

test("long unchanged runs fold to a count, keeping context around changes", () => {
  const lines = [
    ...Array.from({ length: 6 }, (_, index) => same(`a${index}`)),
    { side: "note" as const, text: "pump" },
    { side: "copy" as const, text: "valve" },
    ...Array.from({ length: 10 }, (_, index) => same(`b${index}`)),
    { side: "copy" as const, text: "Call Ana" },
    same("c0"), same("c1"), same("c2"),
  ];
  const rows = foldUnchanged(lines);
  const shown = rows.map((row) => row.kind === "gap" ? `…${row.count}` : row.line.text);
  assert.deepEqual(shown, [
    "…4", "a4", "a5", "pump", "valve", "b0", "b1", "…6", "b8", "b9", "Call Ana", "c0", "c1", "c2",
  ]);
  // A short run between changes stays whole; nothing changed is all one gap.
  assert.deepEqual(foldUnchanged([{ side: "note", text: "x" }, same("1"), same("2"), same("3"), same("4"), same("5"),
    { side: "copy", text: "y" }]).filter((row) => row.kind === "gap").length, 0);
  assert.deepEqual(foldUnchanged([same("1"), same("2")]).map((row) => row.kind), ["gap"]);
  assert.deepEqual(foldUnchanged([]), []);
});

test("the review label counts copies", () => {
  assert.equal(reviewLabel(1), "1 change to review");
  assert.equal(reviewLabel(3), "3 changes to review");
});

test("the conflict store shares one load and keeps the last list on failure", async () => {
  let loads = 0;
  let fail = false;
  const store = conflictStore(async () => {
    loads += 1;
    if (fail) throw new Error("offline");
    return [{ copy: "A (conflict 3f9edc47).md", note: "A.md", note_exists: true }];
  });
  let heard = 0;
  store.subscribe(() => { heard += 1; });
  await Promise.all([store.refresh(), store.refresh()]);
  assert.equal(loads, 1);
  assert.equal(heard, 1);
  assert.equal(store.get().length, 1);
  fail = true;
  await store.refresh();
  assert.equal(store.get().length, 1);
});

test("diffLines marks changed lines by side and ignores line endings", () => {
  const shown = (lines: ComparedLine[] | null) => lines?.map((line) => `${line.side}:${line.text}`).join("|");
  assert.equal(
    shown(diffLines("# Plan\r\n\r\npump\r\n", "# Plan\n\nvalve\n")),
    "same:# Plan|same:|note:pump|copy:valve",
  );
  assert.deepEqual(diffLines("", ""), []);
  assert.equal(shown(diffLines("a\n", "")), "note:a");
  assert.equal(shown(diffLines("", "a\n")), "copy:a");
});

test("diffLines returns null past the line cap instead of guessing", () => {
  const big = `${"x\n".repeat(20_001)}`;
  assert.equal(diffLines(big, "y\n"), null);
  assert.equal(diffLines("y\n", big), null);
});

// The LCS backtrack that diffLines used before the linear-space rewrite is
// kept here as an oracle: for small inputs the rewrite must emit exactly the
// same rows (line endings and tie-breaking included).
function referenceDiffLines(note: string, copy: string): ComparedLine[] | null {
  const split = (text: string) => {
    const stripped = text.startsWith("\u{FEFF}") ? text.slice(1) : text;
    if (stripped === "") return [];
    const body = stripped.endsWith("\n") ? stripped.slice(0, -1) : stripped;
    return body.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  };
  const ours = split(note);
  const theirs = split(copy);
  if (ours.length + theirs.length > 20_000) return null;
  const dp: number[][] = Array.from({ length: ours.length + 1 }, () => new Array(theirs.length + 1).fill(0));
  for (let i = ours.length - 1; i >= 0; i -= 1) {
    for (let j = theirs.length - 1; j >= 0; j -= 1) {
      dp[i][j] = ours[i] === theirs[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: ComparedLine[] = [];
  let i = 0;
  let j = 0;
  while (i < ours.length && j < theirs.length) {
    if (ours[i] === theirs[j]) {
      lines.push({ side: "same", text: ours[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ side: "note", text: ours[i] });
      i += 1;
    } else {
      lines.push({ side: "copy", text: theirs[j] });
      j += 1;
    }
  }
  while (i < ours.length) lines.push({ side: "note", text: ours[i++] });
  while (j < theirs.length) lines.push({ side: "copy", text: theirs[j++] });
  return lines;
}

test("diffLines keeps the old LCS output on small inputs", () => {
  let state = 42;
  const rand = (bound: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
  const alphabet = ["a", "b", "c", "d", "", "pump"];
  const makeText = () => {
    const count = rand(14);
    const lines = Array.from({ length: count }, () => alphabet[rand(alphabet.length)]);
    return `${count > 0 && rand(2) ? "\u{FEFF}" : ""}${lines.join("\r\n")}${count > 0 && rand(2) ? "\r\n" : ""}`;
  };
  for (let caseNo = 0; caseNo < 400; caseNo += 1) {
    const note = makeText();
    const copy = makeText();
    assert.deepEqual(
      diffLines(note, copy),
      referenceDiffLines(note, copy),
      `case ${caseNo}: ${JSON.stringify(note)} vs ${JSON.stringify(copy)}`,
    );
  }
});

test("diffLines compares 20,000 lines within a memory and time bound", () => {
  const lines = Array.from({ length: 10_000 }, (_, index) => `line ${index}\n`);
  const note = lines.join("");
  const copy = lines.map((line, index) => (index === 5_000 ? "changed\n" : line)).join("");
  const node = globalThis as unknown as { process: { memoryUsage(): { heapUsed: number } } };
  const heapBefore = node.process.memoryUsage().heapUsed;
  const started = Date.now();
  const diff = diffLines(note, copy);
  const elapsed = Date.now() - started;
  const heapGrowth = node.process.memoryUsage().heapUsed - heapBefore;
  if (!diff) throw new Error("20,000 lines are within the compare cap");
  assert.equal(diff.length, 10_001);
  assert.ok(diff.some((line) => line.side === "note" && line.text === "line 5000"));
  assert.ok(diff.some((line) => line.side === "copy" && line.text === "changed"));
  assert.ok(elapsed < 10_000, `20,000-line diff took ${elapsed} ms`);
  assert.ok(heapGrowth < 300 * 1024 * 1024, `20,000-line diff grew the heap by ${heapGrowth} bytes`);
});
