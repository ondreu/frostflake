import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("history rows deduplicate revisions, sort newest first and show byte changes", async () => {
  const { historyRows } = await import("../src/note-history-model.ts");
  const rows = historyRows([
    { revision: "first", time: "2026-12-01T10:00:00Z", device: "Laptop", size: 12, kind: "edit", deleted: false },
    { revision: "last", time: "2026-12-02T10:00:00Z", device: "Phone", size: 7, kind: "edit", deleted: false },
  ], [{ revision: "last", time: "2026-12-02T10:00:00Z", device: "Sync", size: 7 }]);
  assert.deepEqual(rows.map(({ revision, device, change }) => ({ revision, device, change })), [
    { revision: "last", device: "Phone", change: -5 },
    { revision: "first", device: "Laptop", change: null },
  ]);
});

test("history rows grow to fit their lines instead of overlapping", () => {
  const css = readFileSync(new URL("../src/version-history.css", import.meta.url), "utf8");
  const rule = css.match(/\.history-revision\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /height:\s*auto/, "a revision row of several lines must not inherit the fixed button height");
  assert.match(rule, /min-height:\s*var\(--row-height\)/, "a short row still keeps the row height");
});

test("a server's versions, whose time is written as in a file name, are read as UTC and stand in time among the local ones", async () => {
  const { historyRows } = await import("../src/note-history-model.ts");
  const { moment } = await import("../src/timeline.ts");
  assert.equal(moment("2026-12-31 14.03"), Date.UTC(2026, 11, 31, 14, 3));
  assert.equal(moment("2026-12-31T14:03:20Z"), Date.UTC(2026, 11, 31, 14, 3, 20));
  assert.ok(Number.isNaN(moment("")) && Number.isNaN(moment("unknown")));
  const sync = [["now", "2026-12-31 14.10"], ["b", "2026-12-31 14.05"], ["a", "2026-12-31 13.00"]].map(([revision, time]) => ({ revision, time, device: "Desk", size: 1 }));
  const local = [["y", "2026-12-31T14:07:00Z"], ["x", "2026-12-31T13:30:00Z"]].map(([revision, time]) => ({ revision, time, device: "Local", size: 1, kind: "edit", deleted: false }));
  assert.deepEqual(historyRows(local, sync).map((row) => row.revision), ["now", "y", "b", "x", "a"]);
});
