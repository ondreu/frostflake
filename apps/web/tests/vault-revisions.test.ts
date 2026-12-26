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

test("a file written between the listing and the read has the time of the bytes that were read", async () => {
  // As when another tab takes the device over while the user is typing: the
  // old time with the new bytes would pass for a write the disk lost.
  let disk = { bytes: new Uint8Array(3), modified: 1 };
  const later = [{ bytes: new Uint8Array(4), modified: 5 }, { bytes: new Uint8Array(6), modified: 9 }];
  const write = () => { disk = later.shift() ?? disk; };
  const listing = revisions({
    files: async () => {
      const listed = [{ path: "note.md", size: disk.bytes.length, modified: disk.modified }];
      write();
      return listed;
    },
    readBytes: async () => {
      const { bytes } = disk;
      write();
      return bytes;
    },
    readFile: async () => ({ lastModified: disk.modified }) as File,
  }, null);
  const [[, revision]] = await listing.list();
  assert.equal(listing.modified("note.md"), 9);
  assert.equal(revision, Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(6))).toString("hex"));
});
