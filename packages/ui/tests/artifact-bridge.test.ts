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

test("Hearth note lists return opaque tokens and only host-selected visible notes", async () => {
  const bridge = createArtifactBridge(options({
    listPinned: async () => [
      { path: "Notes/Pinned.md", missing: false }, { path: ".private/Hidden.md", missing: false },
      { path: "Notes/Gone.md", missing: true },
    ],
    listPaths: async () => ["Notes/Pinned.md", "Notes/Recent.md", "Notes/Frequent.md", "Notes/Selected.md"],
  }, {
    recentNotes: async () => [{ path: "Notes/Recent.md", title: "Recent" }],
    frequentNotes: ["Notes/Frequent.md"],
    selectedNotePath: "Notes/Selected.md",
  }));
  const pinned = await bridge.dispatch({ type: "query", name: "pinned-notes" }, { trustedGesture: false });
  const frequent = await bridge.dispatch({ type: "query", name: "frequent-notes" }, { trustedGesture: false });
  const selected = await bridge.dispatch({ type: "query", name: "selected-note" }, { trustedGesture: false });
  for (const result of [pinned, frequent, selected]) assert.equal(result.ok, true);
  assert.deepEqual(((pinned as { ok: true; data: { title: string; token: string }[] }).data).map((row) => row.title), ["Pinned"]);
  const [frequentRow] = (frequent as { ok: true; data: { title: string; token: string }[] }).data;
  const selectedRow = (selected as { ok: true; data: { title: string; token: string } }).data;
  assert.equal(frequentRow.title, "Frequent");
  assert.equal(selectedRow.title, "Selected");
  for (const row of [frequentRow, selectedRow]) {
    assert.ok(row.token);
    assert.equal("path" in row, false);
  }
});

test("opening a queried note needs a trusted gesture and follows only its host token", async () => {
  const opened: string[] = [];
  let selectedGrant = true;
  const bridge = createArtifactBridge(options({
    readNote: async (path) => ({ path, source: "note", revision: "r1" }),
    listPaths: async () => ["Notes/Selected.md"],
  }, {
    hasPermission: (capability: ArtifactCapability) => capability !== "vault:query:selected-note" || selectedGrant,
    selectedNotePath: "Notes/Selected.md",
    openNote: async (path: string) => { opened.push(path); },
  }));
  const selected = await bridge.dispatch({ type: "query", name: "selected-note" }, { trustedGesture: false });
  if (!selected.ok) throw new Error("selected-note query failed");
  const token = (selected.data as { token: string }).token;
  const denied = await bridge.dispatch({ type: "action", name: "open-note", args: { token } }, { trustedGesture: false });
  assert.equal(denied.ok, false);
  assert.deepEqual(opened, []);
  selectedGrant = false;
  const revoked = await bridge.dispatch({ type: "action", name: "open-note", args: { token } }, { trustedGesture: true });
  assert.equal(revoked.ok, false);
  assert.deepEqual(opened, []);
  selectedGrant = true;
  const result = await bridge.dispatch({ type: "action", name: "open-note", args: { token } }, { trustedGesture: true });
  assert.equal(result.ok, true);
  assert.deepEqual(opened, ["Notes/Selected.md"]);
  if (result.ok) assert.deepEqual(result.data, { opened: true, title: "Selected" });
});

test("Inbox capture uses a create-only note plus revision-checked Inbox metadata and conditional undo", async () => {
  let deleted: { path: string; expectedRevision: string } | null = null;
  let undo: (() => Promise<unknown>) | undefined;
  let now = "r2";
  const host: Partial<NoteHost> = {
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    captureNote: async ({ title, body, source }) => {
      assert.match(title, /Remember this/, "the captured note is named from the user's first line");
      assert.equal(body, "Remember this\nSecond line");
      assert.equal(source, "hearth");
      return { path: "Notes/Capture.md", revision: "r2" };
    },
    readNote: async (path) => ({ path, source: "---\ninbox: hearth\n---\n", revision: now }),
    deleteNote: async ({ path, expectedRevision }) => {
      deleted = { path, expectedRevision };
      return { brokenLinks: [] };
    },
  };
  const bridge = createArtifactBridge(options(host, { onUndoAvailable: (action: () => Promise<unknown>) => { undo = action; } }));
  const result = await bridge.dispatch({ type: "action", name: "capture-inbox", args: { text: "Remember this\nSecond line" } }, { trustedGesture: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.data, {
    captured: true, inboxFiled: true, token: (result.data as { token: string }).token, title: "Remember this", undoAvailable: true,
  });
  assert.equal(typeof undo, "function");
  await undo!();
  assert.deepEqual(deleted, { path: "Notes/Capture.md", expectedRevision: "r2" });

  // Changed elsewhere before the bridge looked: that text is not the artifact's to take back.
  now = "r3";
  undo = undefined;
  const later = await bridge.dispatch({ type: "action", name: "capture-inbox", args: { text: "Remember this\nSecond line" } }, { trustedGesture: true });
  assert.equal(later.ok && (later.data as { undoAvailable: boolean }).undoAvailable, false);
  assert.equal(undo, undefined);
});

test("Tasks navigation delegates to a bounded route only from a trusted gesture", async () => {
  let opened = 0;
  const bridge = createArtifactBridge(options({}, { onOpenTasks: () => { opened++; } }));
  const denied = await bridge.dispatch({ type: "action", name: "open-tasks" }, { trustedGesture: false });
  assert.equal(denied.ok, false);
  const openedResult = await bridge.dispatch({ type: "action", name: "open-tasks" }, { trustedGesture: true });
  assert.equal(openedResult.ok, true);
  assert.equal(opened, 1);
});

test("daily preview uses configured notes and exposes only a token with short text", async () => {
  const bridge = createArtifactBridge(options({
    listDailyNotes: async () => ({ notes: [{ date: "2026-12-13", path: "Daily/2026-12-13.md" }] }),
    listPaths: async () => ["Daily/2026-12-13.md"],
    readNote: async (path) => ({ path, source: "---\nprivate: true\n---\nToday I will write a short note.\n".repeat(10), revision: "r1" }),
  }, { today: () => "2026-12-13", dailySettings: () => ({ folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false }) }));
  const result = await bridge.dispatch({ type: "query", name: "daily-note" }, { trustedGesture: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const value = result.data as { exists: boolean; token: string; title: string; preview: string };
  assert.equal(value.exists, true);
  assert.equal(value.title, "2026-12-13");
  assert.equal(value.preview, "Today I will write a short note.");
  assert.ok(value.token);
  assert.equal("path" in value, false);
});

test("daily preview reports the shown day so a guest can spot a rollover, without creating a note", async () => {
  // The preview is a read: after the local date rolls over, the next query
  // must say which day it is looking at. No note is ever created by asking.
  let created = 0;
  let listed = 0;
  const bridge = createArtifactBridge(options({
    listDailyNotes: async () => { listed++; return { notes: [{ date: "2026-12-14", path: "Daily/2026-12-14.md" }] }; },
    listPaths: async () => ["Daily/2026-12-14.md"],
    readNote: async (path) => ({ path, source: "Next day note.\n", revision: "r1" }),
    dailyNote: async () => { created++; throw new Error("the preview must not create"); },
  }, { today: () => "2026-12-14", dailySettings: () => ({ folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false }) }));
  const result = await bridge.dispatch({ type: "query", name: "daily-note" }, { trustedGesture: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const value = result.data as { exists: boolean; day: string; title: string };
  assert.equal(value.day, "2026-12-14");
  assert.equal(value.exists, true);
  assert.equal(value.title, "2026-12-14");
  assert.equal(created, 0, "a preview query never creates today's note");
  assert.ok(listed > 0);
});

test("daily preview on a day without a note reports the day and exists:false, still creating nothing", async () => {
  let created = 0;
  const bridge = createArtifactBridge(options({
    listDailyNotes: async () => ({ notes: [] }),
    listPaths: async () => [],
    dailyNote: async () => { created++; throw new Error("the preview must not create"); },
  }, { today: () => "2026-12-14", dailySettings: () => ({ folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false }) }));
  const result = await bridge.dispatch({ type: "query", name: "daily-note" }, { trustedGesture: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const value = result.data as { exists: boolean; day: string };
  assert.equal(value.exists, false);
  assert.equal(value.day, "2026-12-14");
  assert.equal(created, 0);
});
test("a quick capture is filed in Inbox on disk, not just tagged as an inbox note", async () => {
  let requestedFolder: string | undefined;
  const host: Partial<NoteHost> = {
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
    captureNote: async (request) => {
      requestedFolder = request.folder;
      return { path: "Inbox/Capture.md" };
    },
    readNote: async (path) => ({ path, source: "---\ninbox: hearth\n---\n", revision: "r1" }),
  };
  const bridge = createArtifactBridge(options(host));
  const result = await bridge.dispatch({ type: "action", name: "capture-inbox", args: { text: "Text" } }, { trustedGesture: true });
  assert.equal(result.ok, true);
  assert.equal(requestedFolder, undefined, "the vault's own rule says where the capture goes");
  if (result.ok) assert.equal((result.data as { inboxFiled: boolean }).inboxFiled, true);
});

test("a base row can be opened, never names a path, and its view is given by name or number", async () => {
  const asked: number[] = [], opened: string[] = [];
  const host: Partial<NoteHost> = {
    readNote: async (path) => ({ path, source: "", revision: "r1" }),
    listPaths: async () => ["Trips.base", "Trips/Oslo.md"],
    queryBase: async (_base, view) => {
      asked.push(view);
      return { views: [{ name: "All" }, { name: "By start" }], columns: [{ id: "status", name: "Status" }],
        groups: [{ key: null, rows: [{ path: "Trips/Oslo.md", cells: ["idea"] }, { path: "Trips/map.png", cells: [null] }] }] } as never;
    },
  };
  const bridge = createArtifactBridge(options(host, { openNote: (path: string) => { opened.push(path); } }));
  const ask = (view?: unknown) => bridge.dispatch({ type: "query", name: "base", args: { name: "Trips.base", ...(view === undefined ? {} : { view }) } }, { trustedGesture: false });
  const result = await ask("By start");
  assert.ok(result.ok);
  assert.deepEqual(asked, [0, 1]);
  const [note, picture] = (result.data as { rows: { token: string | null; title: string; cells: unknown[] }[] }).rows;
  assert.equal(note.title, "Oslo");
  assert.equal(picture.token, null, "only a note opens");
  assert.equal(JSON.stringify(result.data).includes("Trips/"), false);
  const press = { type: "action", name: "open-note", args: { token: note.token } } as const;
  assert.equal((await bridge.dispatch(press, { trustedGesture: false })).ok, false);
  assert.equal((await bridge.dispatch(press, { trustedGesture: true })).ok, true);
  assert.deepEqual(opened, ["Trips/Oslo.md"]);
  assert.ok((await ask(1)).ok);
  assert.ok((await ask()).ok);
  const wrong = await ask("Nope");
  assert.match(JSON.stringify(wrong), /no view “Nope”. Its views are: All, By start/);
});

test("what a refused question answers stays word for word, because cards in vaults compare it", async () => {
  const bridge = createArtifactBridge(options({ queryTasks: async () => ({ tasks: [task] }) }, { hasPermission: () => false, approveAction: async () => false }));
  const result = await bridge.dispatch({ type: "query", name: "tasks", args: { query: "not done" } }, { trustedGesture: false });
  assert.match(JSON.stringify(result), /"error":"Permission denied\."/);
});
