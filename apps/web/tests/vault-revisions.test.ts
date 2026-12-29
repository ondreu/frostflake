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

/** Answers each call with the next of `steps`, then with the last one again. */
const inTurn = <T>(...steps: T[]) => async () => steps.length > 1 ? steps.shift()! : steps[0];
const hex = async (bytes: Uint8Array<ArrayBuffer>) => Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
const at = (lastModified: number) => ({ lastModified }) as File;

test("a file that is gone for a moment while it is read is neither left out nor given a guessed time", async () => {
  const files = async () => [{ path: "note.md", size: 3, modified: 1 }];
  const bytes = new Uint8Array(4);
  // Gone at the look at its time, and gone at the second read.
  for (const vault of [
    { files, readBytes: inTurn<Uint8Array | null>(bytes), readFile: inTurn<File | null>(null, at(1)) },
    { files, readBytes: inTurn<Uint8Array | null>(bytes, null, bytes), readFile: inTurn<File | null>(at(5), at(1)) },
  ]) {
    const listing = revisions(vault, null);
    assert.deepEqual(await listing.list(), [["note.md", await hex(bytes)]]);
    assert.equal(listing.modified("note.md"), 1);
  }
  const never = revisions({ files, readBytes: inTurn<Uint8Array | null>(bytes), readFile: inTurn<File | null>(null) }, null);
  await assert.rejects(never.list(), /changing right now/, "no list rather than one without the file");
});

test("a file deleted while it is read is left out", async () => {
  const listing = revisions({
    files: inTurn([{ path: "gone.md", size: 3, modified: 1 }], []),
    readBytes: inTurn<Uint8Array | null>(new Uint8Array(3)),
    readFile: inTurn<File | null>(null),
  }, null);
  assert.deepEqual(await listing.list(), []);
});

test("bytes of a later write are not remembered under the time of the listing", async () => {
  const listing = revisions({
    files: async () => [{ path: "note.md", size: 3, modified: 1 }],
    readBytes: inTurn<Uint8Array | null>(new Uint8Array(3), new Uint8Array(3).fill(1), new Uint8Array(3)),
    readFile: inTurn<File | null>(at(5), at(5), at(1)),
  }, null);
  assert.deepEqual(await listing.list(), [["note.md", await hex(new Uint8Array(3).fill(1))]]);
  assert.deepEqual(await listing.list(), [["note.md", await hex(new Uint8Array(3))]]);
});

test("a file that is gone for a moment does not pass for deleted", async () => {
  // Its deletion would go out to the other devices.
  let away = 1;
  const file = { path: "note.md", size: 2, modified: 2 };
  const vault = { files: async () => [file], readBytes: async () => away-- > 0 ? null : new Uint8Array(2) };
  assert.deepEqual((await revisions(vault, null).list()).map(([path]) => path), ["note.md"]);
  away = 9;
  await assert.rejects(revisions(vault, null).list(), /changing right now/);
});
