import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxDone, NoteHost, Snapshot, VaultRules } from "../src/host.ts";
import { applyPatches } from "../src/history.ts";
import { finishedPath } from "../src/inbox-model.ts";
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
/** The same vault with links: `[[Name]]` and `[[Name|words]]`, moved as the core moves them, and Inbox acts by the core. */
function linked(start: Record<string, string>) {
  const made = vault(start);
  const { files, host } = made;
  const stem = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");
  const plan = (from: string, to: string) => ({ edits: [...files].flatMap(([path, source]) =>
    [...source.matchAll(/\[\[([^\]|]+)/g)].filter((link) => link[1] === stem(from)).map((link) => {
      const start_byte = Buffer.byteLength(source.slice(0, link.index + 2));
      return { path, start_byte, end_byte: start_byte + Buffer.byteLength(link[1]), inserted: stem(to) };
    })) });
  const plain = host.moveNote!;
  const move = async (path: string, revision: string, to: string) => {
    const { edits } = plan(path, to);
    const moved = await plain(path, revision, to);
    for (const at of new Set(edits.map((edit) => edit.path))) {
      files.set(at, applyPatches(files.get(at)!, edits.filter((edit) => edit.path === at)
        .map((edit) => ({ startByte: edit.start_byte, endByte: edit.end_byte, replacement: edit.inserted }))));
    }
    return moved;
  };
  Object.assign(host, {
    planLinks: async (from: string, to: string) => plan(from, to),
    moveNote: move,
    editNote: async ({ path, revision, patches }: Parameters<NoteHost["editNote"]>[0]) => {
      const note = await host.readNote(path);
      if (note.revision !== revision) throw { kind: "conflict" };
      files.set(path, applyPatches(note.source, patches));
      return host.readNote(path);
    },
    processInboxNote: async (path: string, revision: string, mode: string, folder: string) => {
      assert.equal(mode, "move");
      const title = files.get(path)!.match(/^title: (.*)$/m)?.[1] ?? "";
      const moved = await move(path, revision, finishedPath(path, title, folder, [...files.keys()]));
      return { path: moved.path, revision: moved.revision, processed: false };
    },
  });
  return made;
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

const AT = "Inbox/202612240905.md";
const NOTE = "title: What? A/B\n\nMore žluť\r\n";
const LINKS = { "Log.md": "Žluť [[202612240905]] and [[202612240905|this]].\r\nEnd", "Other.md": "[[Idea]]\n" };

test("a finished capture is called what its title says, and one Undo brings every byte back", async () => {
  const ways: [InboxDone, string, string][] = [
    [{ to: "stay", set: flag }, "Inbox/What- A-B.md", `processed: true\n${NOTE}`],
    [{ to: "stay" }, "Inbox/What- A-B.md", NOTE],
    [{ to: "folder", folder: "Filed" }, "Filed/What- A-B.md", NOTE],
    [{ to: "folder", folder: "Filed", set: flag }, "Filed/What- A-B.md", `processed: true\n${NOTE}`],
  ];
  for (const [done, at, text] of ways) {
    const start = { [AT]: NOTE, ...LINKS };
    const { host, files } = linked(start);
    const { path, undo } = await finishCapture(host, AT, done);
    assert.equal(path, at);
    assert.deepEqual(Object.fromEntries(files), { [at]: text, ...LINKS,
      "Log.md": "Žluť [[What- A-B]] and [[What- A-B|this]].\r\nEnd" }, JSON.stringify(done));
    await undo();
    assert.deepEqual(Object.fromEntries(files), start, JSON.stringify(done));
  }
});

test("a taken title gets a number, and a title that names nothing leaves the name alone", async () => {
  const taken = linked({ [AT]: "title: Idea\n", "Inbox/idea.md": "Theirs\n", "Notes/Idea 2.md": "Elsewhere\n" });
  assert.equal((await finishCapture(taken.host, AT, { to: "stay", set: flag })).path, "Inbox/Idea 2.md");
  assert.equal(taken.files.get("Inbox/idea.md"), "Theirs\n");
  for (const title of ["???", ""]) {
    const { host, files } = linked({ [AT]: `title: ${title}\n`, ...LINKS });
    assert.equal((await finishCapture(host, AT, { to: "folder", folder: "Filed" })).path, "Filed/202612240905.md");
    assert.equal(files.get("Log.md"), LINKS["Log.md"]);
  }
  // A name somebody chose, or an older capture, is not touched.
  const own = linked({ "Inbox/Mine.md": "title: Else\n" });
  assert.equal((await finishCapture(own.host, "Inbox/Mine.md", { to: "stay", set: flag })).path, "Inbox/Mine.md");
});

test("Undo keeps what somebody wrote since in a note that links to the capture", async () => {
  const { host, files } = linked({ [AT]: NOTE, ...LINKS });
  const { undo } = await finishCapture(host, AT, { to: "stay", set: flag });
  files.set("Log.md", `${files.get("Log.md")} More.`);
  await undo();
  assert.equal(files.get(AT), NOTE);
  assert.equal(files.get("Log.md"), `${LINKS["Log.md"]} More.`);
});

test("links to a capture lead to the note made of it, and come back with it", async () => {
  const start = { [AT]: NOTE, ...LINKS };
  const { host, files, trash } = linked(start);
  const { path, undo } = await convertCapture(host, AT, NOTE, async () => {
    files.set("Garden.md", "");
    return fillNote(host, "Garden.md", { body: "More", tags: [] });
  });
  assert.equal(path, "Garden.md");
  assert.equal(files.get("Log.md"), "Žluť [[Garden]] and [[Garden|this]].\r\nEnd");
  assert.deepEqual([...trash.values()].map((one) => one.path), [AT]);
  await undo();
  assert.deepEqual(Object.fromEntries(files), start);
  // What is only added to a note is not that note.
  await convertCapture(host, AT, NOTE, () => appendCapture(host, NOTE, "Other.md", null));
  assert.equal(files.get("Log.md"), LINKS["Log.md"]);
});

test("taking a conversion back leaves no link to the note in the Trash", async () => {
  const convert = async () => {
    const vault = linked({ [AT]: NOTE, ...LINKS });
    const made = await convertCapture(vault.host, AT, NOTE, async () => {
      vault.files.set("Garden.md", "");
      return fillNote(vault.host, "Garden.md", { body: "More", tags: [] });
    });
    return { ...vault, undo: made.undo };
  };
  // Somebody writes in the note with the links just as the capture comes back.
  const late = await convert();
  const back = late.host.restoreFromTrash!;
  late.host.restoreFromTrash = async (at) => {
    late.files.set("Log.md", `Words before. ${late.files.get("Log.md")}`);
    return back(at);
  };
  const edit = late.host.editNote;
  let once = true;
  late.host.editNote = async (request) => {
    if (once && request.path === "Log.md") { once = false; late.files.set("Log.md", `${late.files.get("Log.md")} And after.`); }
    return edit(request);
  };
  await late.undo();
  assert.equal(late.files.get("Log.md"), `Words before. ${LINKS["Log.md"]} And after.`);
  assert.ok(late.files.has(AT) && !late.files.has("Garden.md"));
  // A link that cannot be led back: nothing is taken back.
  const stuck = await convert();
  const before = new Map(stuck.files);
  const plan = stuck.host.planLinks!;
  stuck.host.planLinks = async (from, to) => ({ ...await plan(from, to), problems: [{ path: "Log.md" }] });
  await assert.rejects(stuck.undo(), { code: "link_problems" });
  assert.deepEqual(stuck.files, before);
});

test("another name for a capture leaves nothing of its text out", async () => {
  const { captureText } = await import("../src/inbox-finish.ts");
  const at = (body: string) => `---\ninbox: capture\ntitle: x\n---\n${body}`;
  const line = "Kniha: Duna od Franka Herberta";
  assert.equal(captureText(at(`# ${line}\n\nMore\n`), line, line), "More");
  assert.equal(captureText(at(`# ${line}\n\nMore\n`), line, "Duna"), `${line}\n\nMore`, "who wrote it would be lost");
  assert.equal(captureText(at(`${line}\n`), line, "Duna"), line);
  assert.equal(captureText(at("# Trip plan\nTrip plan for May\n"), "Trip plan", "Holiday"), "Trip plan\n\nTrip plan for May", "the next line begins the same");
  assert.equal(captureText(at("Trip plan for May\n"), "Trip plan", "Holiday"), "Trip plan for May");
  assert.equal(captureText(at("Only the text\n"), line, "Duna"), `${line}\n\nOnly the text`);
  assert.equal(captureText(at("A long first line that goes on and on\n"), "A long first line…", "Long"), "A long first line that goes on and on");
});
