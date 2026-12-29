import assert from "node:assert/strict";
import { test } from "node:test";
import { saved, saving } from "../src/note-saves.ts";

test("who waits for a note's saves waits for all of them, however slow, and for no other note's", async () => {
  let text = "# Old";
  let first!: () => void;
  let second!: () => void;
  saving("A.md", new Promise<void>((resolve) => { first = resolve; }).then(() => { text = "# Ne"; }));
  void saving("B.md", new Promise(() => undefined));
  const title = saved("A.md").then(() => text);
  // The next letters are saved while the first save is still on its way.
  void saving("A.md", new Promise<void>((resolve) => { second = resolve; }).then(() => { text = "# New"; }));
  first();
  setTimeout(second, 20);
  assert.equal(await title, "# New");
  await saved("Never.md");
});

test("a refused save ends the wait too", async () => {
  const refused = saving("A.md", Promise.reject(new Error("no")));
  await assert.rejects(refused);
  await saved("A.md");
});
