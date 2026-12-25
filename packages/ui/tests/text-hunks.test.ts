import assert from "node:assert/strict";
import { test } from "node:test";
import { hunksOf, keptMine, movedBy, preferMine } from "../src/text-hunks.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (raw: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(raw);

/** The older text with every hunk replaced by its newer bytes. */
function replayed(before: string, after: string): string {
  const [a, b] = [bytes(before), bytes(after)];
  let at = 0, out = "";
  for (const hunk of hunksOf(a, b)) {
    out += text(a.subarray(at, hunk.start)) + text(b.subarray(hunk.newStart, hunk.newEnd));
    at = hunk.end;
  }
  return out + text(a.subarray(at));
}

test("two changes around a place leave it between them", () => {
  const [before, after] = ["One.\n\nTwo.\n\nThree.\n", "One, longer.\n\nTwo.\n\nThree and more.\n"];
  const hunks = hunksOf(bytes(before), bytes(after));
  assert.equal(hunks.length, 2);
  assert.equal(movedBy(hunks, before.indexOf("Two") + 2), after.indexOf("Two") + 2);
  assert.equal(movedBy(hunks, before.length), after.length);
});

test("a caret where text was added elsewhere stays in front of it", () => {
  const hunks = hunksOf(bytes("Ben writes here.\n"), bytes("Ben writes here. More.\n"));
  assert.equal(movedBy(hunks, 16), 16);
});

test("the hunks turn one text into the other and never split a character", () => {
  const parts = ["é\n", "è\n", "\n", "a b\n", "😀 x\n", "😁 x\n", "a", "\r\n", "same\n"];
  let seed = 7;
  const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const some = () => Array.from({ length: random(9) }, () => parts[random(parts.length)]).join("");
  for (let run = 0; run < 4000; run += 1) {
    const [before, after] = [some(), some()];
    assert.equal(replayed(before, after), after, JSON.stringify([before, after]));
  }
});

test("keeping mine keeps what else was written since", () => {
  const base = "\uFEFFOne.\n\nMeet Monday.\n\nThree.\n";
  const mine = base.replace("Monday", "Friday").replace("One.", "One, é.");
  const theirs = base.replace("Monday", "Tuesday").replace("Three.", "Three. Written since.");
  assert.equal(preferMine(base, mine, theirs), "\uFEFFOne, é.\n\nMeet Friday.\n\nThree. Written since.\n");
  assert.equal(preferMine(base, mine, base), mine);
  assert.equal(preferMine(base, base, theirs), theirs);
});

test("Keep mine drops only what its banner showed", async () => {
  const merge = async (base: string, ours: string, theirs: string) => theirs === `${base} And on.`
    ? { clean: true as const, text: `${ours} And on.` } : { clean: false as const };
  assert.equal(await keptMine("The middle.", "The centre.", "The heart.", "The heart.", merge), "The centre.");
  assert.equal(await keptMine("The middle.", "The centre.", "The heart.", "The heart. And on.", merge), "The centre. And on.");
  assert.equal(await keptMine("The middle.", "The centre.", "The heart.", "The soul.", merge), null, "changed again, so asked again");
});
