// The indented text under a task, over the web app's own host and the real core.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const SOURCE = "# Boat\r\n\r\n- [ ] Sand the hull #task\r\n    Use grain 120.\r\n\r\n    - buy paper\r\n- [ ] Paint the deck #task\r\n\r\nAfter.\r\n";

test("a task brings the text under it, and it becomes the body of the note the task turns into", async () => {
  const { loadCore } = await import("../../src/core.ts");
  const seeds = await (await loadCore("pkm_web.wasm")).seedPlan("2026-12-24", true, false);
  const vault = await realVault({ ...Object.fromEntries(seeds.map((file: { path: string; source: string }) => [file.path, file.source])), "Notes/Boat.md": SOURCE });
  const tasks = await vault.host.listTasks!(await vault.host.taskFilter!());
  const [hull, deck] = ["Sand", "Paint"].map((word) => tasks.find((task) => task.text.startsWith(word))!);
  assert.equal(hull.detail, "Use grain 120.\n\n- buy paper");
  assert.equal(deck.detail ?? "", "", "text that is not indented is not the task's");
  const made = await vault.host.convertTask!(hull, "undo-1");
  const left = await vault.text("Notes/Boat.md");
  assert.match(left, /^# Boat\r\n\r\n- \[?\[?.*Sand the hull.*\r\n- \[ \] Paint the deck #task\r\n\r\nAfter\.\r\n$/, "only a link is left, and the rest is as it was");
  assert.match((await vault.text(made.path)).replaceAll("\r\n", "\n"), /\nUse grain 120\.\n\n- buy paper\n/);
});
