import assert from "node:assert/strict";
import { test } from "node:test";
import { historyRows } from "../src/note-history-model.ts";

const row = (revision: string, time: string) => ({ revision, time, device: "", size: 1, kind: "edit", deleted: false });
test("a version two devices keep shows once, as the one that needs no other device", () => {
  const rows = historyRows([{ ...row("a", "2026-12-14T10:00:00Z"), device: "Local" }], [],
    [{ id: "aa", name: "Desk", versions: [row("a", "2026-12-14T10:00:00Z"), row("b", "2026-12-14T11:00:00Z")] }, { id: "bb", name: "Phone", versions: [row("b", "2026-12-14T11:00:00Z")] }]);
  assert.deepEqual(rows.map(({ revision, source, device, at }) => [revision, source, device, at]), [["b", "device", "Desk", "aa"], ["a", "local", "Local", undefined]]);
});

test("versions a mesh knows without a time stand where they belong", () => {
  const timed = (revision: string, minute: number, size: number) => ({ ...row(revision, `2026-12-14T10:0${minute}:00Z`), size });
  const mesh = (revision: string, size: number) => ({ revision, time: "", device: "Desk", size });
  // Written one, two, three, four; the mesh skipped the second, and the desk keeps the first two.
  const rows = historyRows([], [mesh("four", 40), mesh("three", 33), mesh("one", 10)], [{ id: "aa", name: "Desk", versions: [timed("two", 2, 21), timed("one", 1, 10)] }]);
  assert.equal(rows[0].revision, "four", "the text now comes first");
  assert.equal(rows.at(-1)!.revision, "one");
  assert.equal(rows.at(-1)!.time, "2026-12-14T10:01:00Z", "its time is known from the desk");
});
