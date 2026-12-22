import assert from "node:assert/strict";
import { test } from "node:test";
import { createArtifactBridge } from "../../../packages/ui/src/artifact-bridge.ts";

/** The core reads a query as the card wrote it; the bridge must not reword it,
 *  and it surfaces the host's shaped failure instead of the generic
 *  "Bridge request failed.". */
function bridge(queryTasks: (source: string) => Promise<unknown>) {
  return createArtifactBridge({
    host: {
      queryTasks,
      listPaths: async () => [],
      capabilities: () => ({ read: true, write: true }),
    },
    artifactId: "hearth:tasks",
    contentHash: "test-hash",
    vaultKey: "test-vault",
    canWrite: () => true,
    hasPermission: () => true,
    approveAction: async () => true,
  });
}

const request = { type: "query" as const, name: "tasks" as const, args: { query: "not done\nsort by due asc" } };
const context = { trustedGesture: true };

test("a card's task query reaches the core word for word", async () => {
  const seen: string[] = [];
  const result = await bridge(async (source) => { seen.push(source); return { tasks: [] }; }).dispatch(request, context);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(seen[0], "not done\nsort by due asc", JSON.stringify(seen));
});

test("a shaped host failure reaches the card with its own message", async () => {
  const result = await bridge(async () => {
    throw { kind: "failed", code: "invalid_task_query", message: 'sort by due asc: unknown sort field "due asc"' };
  }).dispatch(request, context);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.match(result.error, /unknown sort field/, JSON.stringify(result));
});
