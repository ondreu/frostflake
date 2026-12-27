import assert from "node:assert/strict";
import { test } from "node:test";
import { historyRows } from "../src/note-history-model.ts";

const row = (revision: string, time: string) => ({ revision, time, device: "", size: 1, kind: "edit", deleted: false });
test("a version two devices keep shows once, as the one that needs no other device", () => {
  const rows = historyRows([{ ...row("a", "2026-12-14T10:00:00Z"), device: "Local" }], [],
    [{ id: "aa", name: "Desk", versions: [row("a", "2026-12-14T10:00:00Z"), row("b", "2026-12-14T11:00:00Z")] }, { id: "bb", name: "Phone", versions: [row("b", "2026-12-14T11:00:00Z")] }]);
  assert.deepEqual(rows.map(({ revision, source, device, at }) => [revision, source, device, at]), [["b", "device", "Desk", "aa"], ["a", "local", "Local", undefined]]);
});
