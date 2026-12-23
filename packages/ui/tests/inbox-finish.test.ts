import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxDone, NoteHost, Snapshot, VaultRules } from "../src/host.ts";
import { createInboxActions } from "../src/inbox-actions.ts";
import {
  appendCapture, captureRest, captureTags, convertCapture, fillNote, finishCapture, freePath, inboxDone, makeTask, typedValue,
} from "../src/inbox-finish.ts";

/** A small vault: files with a revision for every write, a Trash, and property edits as one line at the top. */
function vault(start: Record<string, string>, refuse: { move?: boolean; trash?: boolean } = {}) {
  const files = new Map(Object.entries(start));
  const trash = new Map<string, { path: string; source: string }>();
  const revision = (source: string) => `r:${source}`;
  const read = (path: string): Snapshot => {
    const source = files.get(path);
    if (source === undefined) throw { kind: "failed", code: "not_found" };
    return { path, source, revision: revision(source) } as Snapshot;
  };
  const check = (path: string, expected: string) => { if (read(path).revision !== expected) throw { kind: "conflict" }; };
  const host = {
    listPaths: async () => [...files.keys()],
    readNote: async (path: string) => read(path),
    properties: async (source: string) => ({ present: true, error: null, properties: [...source.matchAll(/^(\w+): (.*)$/gm)].map(([, key, value]) => [key, value.startsWith("[") ? JSON.parse(value) : value]) }),
    planPropertyEdit: async (_source: string, { set }: { set: Record<string, unknown> }) => ({ startByte: 0, endByte: 0,
      replacement: Object.entries(set).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}\n`).join("") }),
    editNote: async ({ path, revision: expected, patches }: { path: string; revision: string; patches: { startByte: number; endByte: number; replacement: string }[] }) => {
      check(path, expected);
      const bytes = Buffer.from(read(path).source);
      const [{ startByte, endByte, replacement }] = patches;
      files.set(path, bytes.subarray(0, startByte) + replacement + bytes.subarray(endByte));
      return read(path);
    },
    moveNote: async (path: string, expected: string, to: string) => {
      check(path, expected);
      if (refuse.move) throw { kind: "failed", code: "link_problems" };
      files.set(to, read(path).source); files.delete(path);
      return read(to);
    },
    deleteNote: async ({ path, expectedRevision }: { path: string; expectedRevision: string }) => {
      check(path, expectedRevision);
      if (refuse.trash) throw { kind: "failed", code: "storage_failed" };
      const trashPath = `.trash/${trash.size}`;
      trash.set(trashPath, { path, source: read(path).source }); files.delete(path);
      return { brokenLinks: [], trashPath };
    },
    restoreFromTrash: async (at: string) => {
      const { path, source } = trash.get(at)!;
      files.set(path, source); trash.delete(at);
      return { path, originalPath: path, taken: false };
    },
  };
  return { files, trash, host: host as unknown as NoteHost };
}
const flag = { property: "processed", value: "true" };
const IDEA = "tags: [\"inbox\",\"garden\"]\n\nIdea\nMore žluť\n";

test("every way to finish a capture comes back to the exact text and place", async () => {
  const ways: [InboxDone, string | null, string][] = [
    [{ to: "stay", set: flag }, "Inbox/Idea.md", `processed: true\n${IDEA}`],
    [{ to: "trash" }, null, IDEA],
    [{ to: "trash", set: flag }, null, `processed: true\n${IDEA}`],
    [{ to: "folder", folder: "Archive" }, "Archive/Idea.md", IDEA],
    [{ to: "folder", folder: "Archive", set: flag }, "Archive/Idea.md", `processed: true\n${IDEA}`],
  ];
  for (const [done, at, text] of ways) {
    const { host, files, trash } = vault({ "Inbox/Idea.md": IDEA });
    const { undo } = await finishCapture(host, "Inbox/Idea.md", done);
    assert.deepEqual([...files], at ? [[at, text]] : [], JSON.stringify(done));
    if (!at) assert.deepEqual([...trash.values()], [{ path: "Inbox/Idea.md", source: text }]);
    await undo();
    assert.deepEqual([...files], [["Inbox/Idea.md", IDEA]], JSON.stringify(done));
    assert.equal(trash.size, 0);
  }
});

test("a capture that cannot go where it should is not marked either", async () => {
  for (const [done, refuse] of [[{ to: "folder", folder: "A", set: flag }, { move: true }], [{ to: "trash", set: flag }, { trash: true }]] as const) {
    const { host, files } = vault({ "Inbox/Idea.md": IDEA }, refuse);
    await assert.rejects(finishCapture(host, "Inbox/Idea.md", done));
    assert.equal(files.get("Inbox/Idea.md"), IDEA);
  }
});

test("a second capture of the same name gets a number in the folder", async () => {
  const { host, files } = vault({ "Inbox/Idea.md": IDEA, "Archive/idea.md": "other" });
  const { undo } = await finishCapture(host, "Inbox/Idea.md", { to: "folder", folder: "Archive" });
  assert.deepEqual([...files.keys()].sort(), ["Archive/Idea 2.md", "Archive/idea.md"]);
  assert.equal(files.get("Archive/idea.md"), "other");
  await undo();
  assert.equal(files.get("Inbox/Idea.md"), IDEA);
  assert.equal(freePath("Inbox/Sketch.excalidraw.md", "A", ["A/Sketch.excalidraw.md"]), "A/Sketch 2.excalidraw.md");
});

test("Undo never writes over what somebody else wrote since", async () => {
  const { host, files } = vault({ "Inbox/Idea.md": IDEA });
  const { undo } = await finishCapture(host, "Inbox/Idea.md", { to: "stay", set: flag });
  files.set("Inbox/Idea.md", "theirs");
  await assert.rejects(undo());
  assert.equal(files.get("Inbox/Idea.md"), "theirs");
});

test("without the Trash nothing is made of a capture", async () => {
  const { host, files } = vault({ "Inbox/Idea.md": IDEA, "Notes/Plan.md": "Plan\n" }, { trash: true });
  await assert.rejects(convertCapture(host, "Inbox/Idea.md", IDEA, () => appendCapture(host, IDEA, "Notes/Plan.md", null)));
  assert.deepEqual([...files], [["Inbox/Idea.md", IDEA], ["Notes/Plan.md", "Plan\n"]]);
});

test("a capture changed while its window was open, or while the note was made, does not go to the Trash", async () => {
  const early = vault({ "Inbox/Idea.md": `${IDEA}Written on the phone.\n` });
  await assert.rejects(convertCapture(early.host, "Inbox/Idea.md", IDEA, async () => { throw new Error("not asked"); }), { code: "capture_changed" });
  assert.deepEqual([...early.files.keys()], ["Inbox/Idea.md"]);
  const late = vault({ "Inbox/Idea.md": IDEA });
  await assert.rejects(convertCapture(late.host, "Inbox/Idea.md", IDEA, async () => {
    late.files.set("Garden.md", "x");
    late.files.set("Inbox/Idea.md", `${IDEA}Written on the phone.\n`);
    return fillNote(late.host, "Garden.md", { body: "Idea", tags: [] });
  }), { kind: "conflict" });
  assert.deepEqual([...late.files], [["Inbox/Idea.md", `${IDEA}Written on the phone.\n`]], "and what was made is taken back");
});

test("a note made of a capture gets the properties, the other tags and the text, and one Undo takes both back", async () => {
  const { host, files } = vault({ "Inbox/Idea.md": IDEA });
  const made = await convertCapture(host, "Inbox/Idea.md", IDEA, async () => {
    files.set("Garden.md", "tags: [\"own\"]\nTemplate");
    return fillNote(host, "Garden.md", { body: "More žluť", set: { area: "home" }, tags: ["garden"] });
  });
  assert.deepEqual([...files], [["Garden.md", "area: home\ntags: [\"own\",\"garden\"]\ntags: [\"own\"]\nTemplate\n\nMore žluť\n"]]);
  await made.undo();
  assert.deepEqual([...files], [["Inbox/Idea.md", IDEA]]);
  // Somebody wrote in the new note: then neither is touched.
  const again = await convertCapture(host, "Inbox/Idea.md", IDEA, async () => { files.set("Garden.md", "x"); return fillNote(host, "Garden.md", { body: "", tags: [] }); });
  files.set("Garden.md", "x and more");
  await assert.rejects(again.undo());
  assert.deepEqual([...files], [["Garden.md", "x and more"]]);
});

test("one blank line stands before the capture's text, whatever the template ends with", async () => {
  for (const [start, text] of [["# T", "# T\n\nx\n"], ["# T\n", "# T\n\nx\n"], ["# T\n\n", "# T\n\nx\n"], ["# T\r\n\r\n", "# T\r\n\r\nx\r\n"], ["", "x\n"]]) {
    const { host, files } = vault({ "A.md": start });
    await fillNote(host, "A.md", { body: "x", tags: [] });
    assert.equal(files.get("A.md"), text);
  }
});

test("a task in today's note is taken back to the note as it was", async () => {
  const { host, files } = vault({ "Daily/2026-12-23.md": "Morning\r\n" });
  const asked: unknown[] = [];
  Object.assign(host, {
    dailyNote: async () => ({ path: "Daily/2026-12-23.md", created: false }),
    addTask: async (text: string, path: string, _daily: unknown, details: unknown) => {
      asked.push([text, path, details]);
      files.set(path, `${files.get(path)}- [ ] ${text}\r\n`);
      return { path, revision: `r:${files.get(path)}`, start_byte: 0, end_byte: 0 };
    },
  });
  const { path, undo } = await makeTask(host, { own: false, text: "Call", details: { under: "More" }, daily: { folder: "Daily" }, today: "2026-12-23" });
  assert.equal(path, "Daily/2026-12-23.md");
  assert.deepEqual(asked, [["Call", path, { under: "More" }]]);
  await undo();
  assert.equal(files.get(path), "Morning\r\n");
});

test("the rest of a capture leaves out only a first line that is its title", () => {
  assert.equal(captureRest("---\ninbox: app\n---\n\n# Call Ada\n\nShe asked.\nTwice.\n\n", "Call Ada"), "She asked.\nTwice.");
  assert.equal(captureRest("Call Ada about it\nShe asked.", "Call Ada"), "Call Ada about it\nShe asked.");
  assert.equal(captureRest("Call Ada", "Call Ada"), "");
});

test("the tag that means Inbox stays behind", () => {
  const rules: VaultRules = { version: 1, inbox: { rule: { match: "any", conditions: [{ tag: "Inbox" }] } } };
  assert.deepEqual(captureTags([["tags", ["inbox", "#garden", "garden"]]], rules), ["garden"]);
  assert.deepEqual(captureTags([["tags", "inbox, garden"]], null), ["inbox", "garden"]);
});

test("the check does what the vault says, else what this device was set to", () => {
  const device = { inboxProcessing: "move" as const, inboxFolder: "Done" };
  assert.deepEqual(inboxDone({ version: 1, inbox: { done: { to: "trash" } } }, device, false), { to: "trash" });
  assert.deepEqual(inboxDone({ version: 1 }, device, false), { to: "folder", folder: "Done" });
  assert.deepEqual(inboxDone(null, device, true), { to: "stay", set: flag });
  assert.deepEqual(inboxDone(null, { inboxProcessing: "replace", inboxFolder: "" }, false), { to: "stay", set: { property: "inbox", value: "processed" } });
  assert.deepEqual(["true", "false", "12", "007", "1e3", " text "].map(typedValue), [true, false, 12, "007", "1e3", "text"]);
});

test("one thing at a time, and a refusal keeps the Undo before it", async () => {
  const actions = createInboxActions((problem) => String((problem as Error).message));
  let undone = 0;
  await actions.run("a", async () => ({ text: "Done a", undo: async () => { undone += 1; }, undoes: "Undo process" }));
  let second = false;
  const slow = actions.run("b", () => new Promise((_, no) => setTimeout(() => no(new Error("full")), 5)));
  await actions.run("c", async () => { second = true; return { text: "c" }; });
  await slow;
  assert.equal(second, false);
  assert.deepEqual([actions.read().said?.text, actions.read().said?.problem, actions.read().said?.undoes], ["full", true, "Undo process"]);
  await actions.undo("Undone.");
  await actions.undo("Undone.");
  assert.equal(undone, 1);
  assert.equal(actions.read().said?.text, "Undone.");
  await assert.rejects(actions.run("d", async () => { throw new Error("in the window"); }, true), /in the window/);
  assert.equal(actions.read().said?.text, "Undone.", "a window says it itself");
});
