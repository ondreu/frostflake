import assert from "node:assert/strict";
import { test } from "node:test";
import { gatherInbox } from "../src/inbox-gather.ts";

function host(listInbox?: () => Promise<unknown>) {
  const reads: string[] = [];
  const notes = ["Inbox/A.md", "B.md", "C.md", "D.canvas"];
  return { reads, host: {
    listPaths: async () => notes,
    readNote: async (path: string) => { reads.push(path); if (path === "C.md") throw new Error("gone"); return { path, source: path, revision: "1" }; },
    properties: async (source: string) => ({ properties: [["inbox", source]] }),
    listInbox,
  } as unknown as Parameters<typeof gatherInbox>[0] };
}

test("only the captures the host lists are read", async () => {
  const { reads, host: given } = host(async () => [{ source: "app", notes: [{ path: "Inbox/A.md" }] }]);
  assert.deepEqual((await gatherInbox(given)).map(({ path }) => path), ["Inbox/A.md"]);
  assert.deepEqual(reads, ["Inbox/A.md"]);
});

test("without the list, or when it fails, each note is looked at", async () => {
  for (const list of [undefined, async () => { throw new Error("no"); }]) {
    const { reads, host: given } = host(list);
    assert.deepEqual((await gatherInbox(given)).map(({ path }) => path), ["Inbox/A.md", "B.md"]);
    assert.deepEqual(reads, ["Inbox/A.md", "B.md", "C.md"]);
  }
});
