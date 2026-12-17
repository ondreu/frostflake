import assert from "node:assert/strict";
import test from "node:test";
import { confirmDirectoryEditing, directoryCanRead, directoryCanWrite, readOnlyStore } from "../src/directory-fs.ts";

function handle(answers: { read?: PermissionState; write?: PermissionState } = {}) {
  const asked: string[] = [];
  return {
    name: "Notes",
    kind: "directory",
    queryPermission: async (options: { mode: string }) => options.mode === "readwrite"
      ? (answers.write ?? "prompt") : (answers.read ?? "granted"),
    requestPermission: async (options: { mode: string }) => {
      asked.push(options.mode);
      return options.mode === "readwrite" ? (answers.write ?? "granted") : (answers.read ?? "granted");
    },
    asked,
  };
}

test("a folder whose read permission was revoked is not treated as an open vault", async () => {
  assert.equal(await directoryCanRead(handle({ read: "denied" }) as unknown as FileSystemDirectoryHandle), false);
});

test("editing asks the browser for readwrite permission and fails closed when denied", async () => {
  const granted = handle();
  assert.equal(await confirmDirectoryEditing(granted as unknown as FileSystemDirectoryHandle), true);
  assert.deepEqual(granted.asked, ["readwrite"]);
  const refused = handle({ write: "denied" });
  assert.equal(await confirmDirectoryEditing(refused as unknown as FileSystemDirectoryHandle), false);
  assert.equal(await directoryCanWrite(refused as unknown as FileSystemDirectoryHandle), false);
});

test("the folder stays read-only until confirmation is actually granted", async () => {
  const store = {
    kind: "opfs", name: "Notes",
    list: async () => ["a.md"], read: async () => ({ path: "a.md", bytes: new Uint8Array(), revision: "r" }),
    files: async () => [], readBytes: async () => null,
    put: async () => {}, remove: async () => {}, renameIf: async () => {},
    writeIf: async () => {}, removeIf: async () => {}, edit: async () => ({ ok: false }),
  };
  const view = readOnlyStore(store as never);
  await assert.rejects(() => view.put("a.md", new Uint8Array()), { code: "read_only" });
});
