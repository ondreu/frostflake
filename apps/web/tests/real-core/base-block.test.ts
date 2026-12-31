import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { baseBlocks } = await import("../../../../packages/ui/src/base-block.ts");
const { host } = await realVault({});

test("bases of a note are the blocks the core sees", async () => {
  const note = "# A\n\n```base\nviews: []\n```\n\n````md\n```base\nnot this\n```\n````\n\n<!--\n```base\nnor this\n```\n-->\n\n~~~base\nX.base\n~~~\n";
  assert.deepEqual(await baseBlocks(host, note), ["views: []", "X.base"]);
});
