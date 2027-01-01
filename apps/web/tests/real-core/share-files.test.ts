import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

// What a link to a note shares (docs/links.md), over the app's own host.
const { sharedFiles } = await import("../../../../packages/ui/src/share-files.ts");
type Host = Parameters<typeof sharedFiles>[0];
const shared = async (files: Record<string, string>, path: string, depth: 0 | 1 | 2) => {
  const { host } = await realVault(files);
  const { notes, attachments, tooMany } = await sharedFiles(host as unknown as Host, path, depth);
  return { notes: [notes[0], ...notes.slice(1).sort()], attachments: attachments.sort(), tooMany };
};

const files = {
  "Lake.md": "---\nrelated: \"[[Gear]]\"\n---\n# Lake\n\n[[Packing]] [there](Trips/Route.md) ![[map.png]] ![](Files/boat.png) [[list.pdf]]\n\n`[[Code]]` [[Nowhere]] [out](https://example.org/x.md)\n\n[[Books.base]] ![[Board.canvas]]\n",
  "Gear.md": "gear\n", "Packing.md": "[[Deep]] ![[tent.png]] [[Lake]]\n", "Trips/Route.md": "route\n", "Deep.md": "[[Deeper]]\n", "Deeper.md": "deeper\n",
  "Code.md": "code\n", "Secret.md": "[[Lake]]\n", "Books.base": "views: []\n", "Board.canvas": "{}",
  "map.png": "x", "Files/boat.png": "x", "tent.png": "x", "list.pdf": "x", "other.png": "x",
};

test("one note comes with what it shows, and with no other note", async () => {
  assert.deepEqual(await shared(files, "Lake.md", 0), { notes: ["Lake.md"], attachments: ["Files/boat.png", "map.png"], tooMany: false });
});

test("its links are one level, and the links of those one more; no further", async () => {
  assert.deepEqual(await shared(files, "Lake.md", 1), { notes: ["Lake.md", "Gear.md", "Packing.md", "Trips/Route.md"], attachments: ["Files/boat.png", "map.png", "tent.png"], tooMany: false });
  const two = await shared(files, "Lake.md", 2);
  assert.deepEqual(two.notes, ["Lake.md", "Deep.md", "Gear.md", "Packing.md", "Trips/Route.md"]);
  for (const never of ["Secret.md", "Code.md", "Deeper.md", "Books.base", "Board.canvas", "list.pdf", "other.png"]) assert.ok(![...two.notes, ...two.attachments].includes(never), never);
});

test("a note shown in a note is a linked note: with this note alone it stays out", async () => {
  const some = { "A.md": "![[B]]\n", "B.md": "b ![[b.png]]\n", "b.png": "x" };
  assert.deepEqual(await shared(some, "A.md", 0), { notes: ["A.md"], attachments: [], tooMany: false });
  assert.deepEqual(await shared(some, "A.md", 1), { notes: ["A.md", "B.md"], attachments: ["b.png"], tooMany: false });
});

test("more than a link can share is said, and not cut off in silence", async () => {
  const many = Object.fromEntries(Array.from({ length: 220 }, (_, at) => [`n${at}.md`, "x\n"]));
  const result = await shared({ ...many, "All.md": Object.keys(many).map((path) => `[[${path.slice(0, -3)}]]`).join(" ") }, "All.md", 1);
  assert.equal(result.tooMany, true);
});
