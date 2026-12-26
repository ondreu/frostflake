import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { revisions } = await import("../src/vault-revisions.ts");

test("a file that is still being written when it is listed cannot pass the size limit", async () => {
  // The listing sees it empty, the read whole.
  const files = [{ path: "film.bin", size: 0, modified: 1 }, { path: "note.md", size: 2, modified: 2 }];
  const listing = revisions({ files: async () => files, readBytes: async (path) => new Uint8Array(path === "film.bin" ? 11 : 2) }, 10);
  assert.deepEqual((await listing.list()).map(([path]) => path), ["note.md"]);
  assert.deepEqual(listing.oversized(), ["film.bin"]);
  assert.deepEqual([listing.modified("note.md"), listing.modified("gone.md")], [2, null]);
});
