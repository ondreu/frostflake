import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxMenu } from "../src/inbox-menu.ts";
import type { InboxDone } from "../src/host.ts";

const menu = (over: object = {}, said: (InboxDone | "usual")[] = []) => {
  const none = () => {};
  return inboxMenu({ canWrite: true, drawing: false, objects: false, done: { to: "stay" }, archive: "Inbox/Processed", ...over },
    { open: none, details: none, task: none, make: none, append: none, finish: (how) => { said.push(how ?? "usual"); } });
};
const ids = (items: ReturnType<typeof menu>) => items.map((item) => (item === "-" ? "-" : item.id));

test("More offers everything that can be done with a capture", () => {
  assert.deepEqual(ids(menu()), ["open", "details", "-", "task", "make", "append", "-", "process", "archive", "trash"]);
  assert.deepEqual(ids(menu({ canWrite: false })), ["open", "details"]);
  assert.deepEqual(ids(menu({ drawing: true })), ["open", "details", "-", "process", "archive", "trash"], "a drawing is not text");
  assert.ok(!ids(menu({ done: { to: "trash" } })).includes("trash"), "Process does that already");
});

test("each way to finish does what it says", () => {
  const said: (InboxDone | "usual")[] = [];
  for (const item of menu({}, said).slice(-3)) if (item !== "-") item.run?.();
  assert.deepEqual(said, ["usual", { to: "folder", folder: "Inbox/Processed", set: { property: "processed", value: "true" } }, { to: "trash" }]);
});
