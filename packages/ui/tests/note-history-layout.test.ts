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

test("history rows grow to fit their three lines instead of overlapping", () => {
  const css = readFileSync(new URL("../src/workspace.css", import.meta.url), "utf8");
  const rule = css.match(/\.history-revision\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /height:\s*auto/, "the three-line revision row must not inherit the fixed button height");
  assert.match(rule, /min-height:\s*var\(--control-height\)/, "a short row still keeps the control height");
});
