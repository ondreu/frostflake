import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost, VaultTask } from "../src/host.ts";
import { createArtifactBridge } from "../src/artifact-bridge.ts";
import type { ArtifactCapability } from "../src/artifact-permissions.ts";

const task: VaultTask = {
  path: "Notes/Plan.md", revision: "r1", line: 2, start_byte: 10, end_byte: 30,
  status: "open", text: "Ship it", tags: [],
};
function options(host: Partial<NoteHost>, extra: Record<string, unknown> = {}) {
  return {
    host: host as NoteHost, artifactId: "card", contentHash: "hash", vaultKey: "vault",
    canWrite: () => true, hasPermission: () => true,
    approveAction: async () => true, ...extra,
  };
}

test("task query returns bounded display data and an opaque action token, never path or byte ranges", async () => {
  const bridge = createArtifactBridge(options({ queryTasks: async () => ({ tasks: [task] }) }));
  const result = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const [row] = result.data as { token: string; text: string; status: string }[];
  assert.equal(row.text, "Ship it");
  assert.equal(row.status, "open");
  assert.equal(typeof row.token, "string");
  assert.equal("path" in row, false);
  assert.equal("start_byte" in row, false);
});

test("task action refuses without a trusted gesture and applies a revision-checked core patch with one", async () => {
  let edited = 0;
  const host: Partial<NoteHost> = {
    queryTasks: async () => ({ tasks: [task] }),
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    readNote: async (path) => ({ path, source: "- [ ] Ship it\n", revision: "r1" }),
    planTaskEdit: async () => ({ startByte: 3, endByte: 6, replacement: "x" }),
    editNote: async () => { edited++; return { path: task.path, source: "- [x] Ship it\n", revision: "r2" }; },
  };
  const bridge = createArtifactBridge(options(host));
  const query = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
  assert.equal(query.ok, true);
  if (!query.ok) return;
  const token = (query.data as { token: string }[])[0].token;
  const denied = await bridge.dispatch({ type: "action", name: "toggle-task", args: { token } }, { trustedGesture: false });
  assert.equal(denied.ok, false);
  assert.equal(edited, 0);
  const saved = await bridge.dispatch({ type: "action", name: "toggle-task", args: { token } }, { trustedGesture: true });
  assert.equal(saved.ok, true);
  assert.equal(edited, 1);
});

test("stale task tokens do not write", async () => {
  let edited = 0;
  const host: Partial<NoteHost> = {
    queryTasks: async () => ({ tasks: [task] }),
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    readNote: async (path) => ({ path, source: "changed", revision: "r2" }),
    planTaskEdit: async () => ({ startByte: 0, endByte: 1, replacement: "x" }),
    editNote: async () => { edited++; return { path: task.path, source: "", revision: "r3" }; },
  };
  const bridge = createArtifactBridge(options(host));
  const query = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
  if (!query.ok) throw new Error("task query failed");
  const token = (query.data as { token: string }[])[0].token;
  const result = await bridge.dispatch({ type: "action", name: "toggle-task", args: { token } }, { trustedGesture: true });
  assert.equal(result.ok, false);
  assert.equal(edited, 0);
});

test("an async approval that was not recorded as a grant cannot authorize a write", async () => {
  let edited = 0;
  const host: Partial<NoteHost> = {
    queryTasks: async () => ({ tasks: [task] }),
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    readNote: async (path) => ({ path, source: "- [ ] Ship it\n", revision: "r1" }),
    planTaskEdit: async () => ({ startByte: 3, endByte: 6, replacement: "x" }),
    editNote: async () => { edited++; return { path: task.path, source: "", revision: "r2" }; },
  };
  const bridge = createArtifactBridge(options(host, {
    hasPermission: (capability: ArtifactCapability) => capability === "vault:query:tasks",
    approveAction: async () => true,
  }));
  const query = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "tasks" } }, { trustedGesture: false });
  if (!query.ok) throw new Error("task query failed");
  const token = (query.data as { token: string }[])[0].token;
  const result = await bridge.dispatch({ type: "action", name: "toggle-task", args: { token } }, { trustedGesture: true });
  assert.equal(result.ok, false);
  assert.equal(edited, 0);
});

test("hidden notes cannot be surfaced by recent-note or search queries", async () => {
  const bridge = createArtifactBridge(options({
    search: async () => ({ hits: [
      { path: ".secret/Note.md", title: "Hidden", excerpt: "hidden" },
      { path: "Notes/Visible.md", title: "Visible", excerpt: "visible" },
    ] }),
  }, { recentNotes: async () => [
    { path: ".secret/Note.md", title: "Hidden" }, { path: "Notes/Visible.md", title: "Visible" },
  ] }));
  const result = await bridge.dispatch({ type: "query", name: "search", args: { text: "visible" } }, { trustedGesture: false });
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.data, [{ token: (result.data as { token: string }[])[0].token, title: "Visible", excerpt: "visible" }]);
});
