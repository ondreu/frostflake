import assert from "node:assert/strict";
import { test } from "node:test";
import { storagePlace, storageRows, tidyDue, DAY_MS } from "../src/storage-use.ts";

test("files are counted by what they are, the trash and hidden files apart", () => {
  assert.deepEqual(storagePlace("Notes/Čaj.MD"), { extension: "md" });
  assert.deepEqual(storagePlace("Sketch.excalidraw.md"), { extension: "excalidraw" });
  assert.deepEqual(storagePlace("Files/LICENSE"), { extension: "" });
  assert.equal(storagePlace(".trash/old.md"), "trash");
  assert.equal(storagePlace("Notes/.hidden/a.md"), "hidden");
  const rows = storageRows({
    files: { md: { files: 2, bytes: 10 }, png: { files: 1, bytes: 50 }, jpg: { files: 1, bytes: 5 }, xyz: { files: 1, bytes: 1 } },
    trash: { files: 1, bytes: 3 }, hidden: { files: 0, bytes: 0 }, versions: 20, index: null, sync: 0,
  });
  assert.deepEqual(rows.map(({ id, bytes, files }) => [id, bytes, files]),
    [["notes", 10, 2], ["images", 55, 2], ["other", 1, 1], ["versions", 20, null], ["trash", 3, 1]]);
});

test("old versions are thinned out once a day, also after the clock was set back", () => {
  const now = 100 * DAY_MS;
  assert.equal(tidyDue(null, now), true);
  assert.equal(tidyDue(String(now - 1000), now), false);
  assert.equal(tidyDue(String(now - DAY_MS), now), true);
  assert.equal(tidyDue(String(now + DAY_MS), now), true);
  assert.equal(tidyDue("nonsense", now), true);
});
