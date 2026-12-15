import { test } from "node:test";
import assert from "node:assert/strict";
import { readIndexNotes } from "../src/index-batch.ts";

class SlowReads {
  active = 0;
  maxActive = 0;
  reads = 0;
  async read(path: string) {
    this.reads += 1;
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    await new Promise((done) => setTimeout(done, 5));
    this.active -= 1;
    return { path, bytes: new TextEncoder().encode(`# ${path}\n`), revision: "revision" };
  }
}

test("a search-index batch reads its notes concurrently", async () => {
  const store = new SlowReads();
  const batch: [string, "write"][] = Array.from({ length: 100 }, (_, index) => [`Notes/${index}.md`, "write"]);
  const notes = await readIndexNotes(store, batch);
  assert.equal(store.reads, 100);
  assert.equal(notes.length, 100);
  assert.ok(store.maxActive > 1, `reads were serial: max concurrent ${store.maxActive}`);
});
