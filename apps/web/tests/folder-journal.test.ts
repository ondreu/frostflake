import { test } from "node:test";
import assert from "node:assert/strict";
import * as folder from "../src/folder-storage.ts";

const enc = new TextEncoder();
const original = enc.encode("\uFEFF# Before\r\nline\r\n");
const moved = enc.encode("\uFEFF# After\r\nline\r\n");
const id = "11111111-4111-4111-8111-111111111111";

function transaction(generation: string) {
  // Not annotated as FolderTransaction so the pre-fix code compiles: the RED
  // must be an assertion about the missing generation, not a type error.
  return {
    generation,
    receipt: { id, from: "Old", to: "New" },
    changes: [
      { path: "Notes/Shared.md", before: original, after: moved },
      { path: "Notes/Kept", before: "directory", after: "directory" },
      { path: "Notes/Gone.md", before: moved, after: null },
    ],
  };
}

async function decode(record: unknown) {
  const blob = (folder.encodeFolderJournal as (value: unknown) => Blob)(record);
  return (await folder.decodeFolderJournal(new File([blob], "pending"))) as Record<string, unknown>;
}

test("a folder journal round-trips exact bytes and its store generation", async () => {
  const record = decode(transaction("gen-old"));
  const decoded = await record;
  assert.equal(decoded.generation, "gen-old", "the journal must name the store generation it was written for");
  assert.deepEqual(decoded.receipt, { id, from: "Old", to: "New" });
  assert.equal(decoded.changes.length, 3);
  const first = decoded.changes[0] as { path: string; before: Uint8Array; after: Uint8Array };
  const second = decoded.changes[1] as { path: string; before: string; after: string };
  const third = decoded.changes[2] as { path: string; before: Uint8Array; after: null };
  assert.deepEqual([...first.before], [...original]);
  assert.deepEqual([...first.after], [...moved]);
  assert.deepEqual([second.before, second.after], ["directory", "directory"]);
  assert.deepEqual([...third.before], [...moved]);
  assert.equal(third.after, null);
});

test("a damaged folder journal is rejected instead of applied", async () => {
  const blob = new Blob([new Uint8Array([0, 0, 4, 0, 123, 125])]);
  await assert.rejects(folder.decodeFolderJournal(new File([blob], "pending")), /damaged/);
});

test("a journal from another store generation is ignored", () => {
  const guard = (folder as Record<string, unknown>).journalFor as
    ((value: unknown, generation: string) => unknown) | undefined;
  assert.equal(typeof guard, "function", "journal binding must be a shared pure helper");
  const record = transaction("gen-old");
  assert.equal(guard!(record, "gen-old"), record);
  assert.equal(guard!(record, "gen-new"), null);
  assert.equal(guard!(null, "gen-old"), null);
});

test("a store generation can be created without crypto.randomUUID", () => {
  const create = (folder as Record<string, unknown>).newVaultGeneration as (() => string) | undefined;
  assert.equal(typeof create, "function", "generation creation must not require crypto.randomUUID");
  const descriptor = Object.getOwnPropertyDescriptor(Crypto.prototype, "randomUUID")!;
  try {
    Object.defineProperty(Crypto.prototype, "randomUUID", { configurable: true, value: undefined });
    const first = create!();
    const second = create!();
    assert.match(first, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.notEqual(second, first);
  } finally {
    Object.defineProperty(Crypto.prototype, "randomUUID", descriptor);
  }
});

test("rollback restores originals before removing installed copies", () => {
  const changes = transaction("gen-old").changes as {
    path: string; before: folder.FolderValue; after: folder.FolderValue;
  }[];
  const forward = folder.folderWrites(changes);
  assert.deepEqual(forward.map((change) => change.path), ["Notes/Kept", "Notes/Shared.md", "Notes/Gone.md"]);
  const rollback = folder.folderWrites(changes, true);
  assert.deepEqual(rollback.map((change) => change.path), ["Notes/Kept", "Notes/Gone.md", "Notes/Shared.md"]);
  assert.equal(rollback[2].before instanceof Uint8Array ? "bytes" : "other", "bytes");
});

test("every operation on the notebook is checked file by file, folder moves are not", () => {
  const nonce = "0".repeat(32);
  for (const kind of ["schema", "type", "bulk", "file", "task"]) {
    assert.equal(folder.isNotebookOperation(`${kind}-${"a".repeat(64)}-${nonce}`), true, kind);
    assert.equal(folder.isNotebookOperation(`${kind}-${"a".repeat(64)}-${nonce}-undo`), true, kind);
  }
  assert.equal(folder.isNotebookOperation(id), false);
});
