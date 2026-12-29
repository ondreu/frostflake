// A capture from the first word to the finished note, over the web app's own
// host and the real core: its file name, the names it gets when it is
// finished, the links to it, and the bytes an Undo gives back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { finishCapture, convertCapture, createTitled, fillNote } = await import("../../../../packages/ui/src/inbox-finish.ts");
const { gatherInbox } = await import("../../../../packages/ui/src/inbox-gather.ts");
const { inboxGroups, inboxNotes } = await import("../../../../packages/ui/src/inbox-model.ts");

const NUMBER = /^Inbox\/\d{12}( \d+)?\.md$/;
const DONE = { to: "stay", set: { property: "processed", value: "true" } } as const;
/** Every note of the vault, by its bytes. */
async function all(vault: Awaited<ReturnType<typeof realVault>>) {
  const notes = (await vault.paths()).filter((path) => /\.md$/.test(path) && !path.startsWith(".")).sort();
  return Object.fromEntries(await Promise.all(notes.map(async (path) => [path, await vault.text(path)])));
}

test("captures are named by the clock and never share a file", async () => {
  const vault = await realVault({ "Plan.md": "# Plan\n" });
  const titles = ["Ask Jan: what does a/b mean?", "Ask Jan: what does a/b mean?", "Second thought"];
  const paths: string[] = [];
  for (const title of titles) paths.push((await vault.host.captureNote!({ title, body: `Body ${paths.length}`, source: "app" })).path);
  assert.equal(new Set(paths).size, 3);
  for (const path of paths) assert.match(path, NUMBER);
  for (const [index, path] of paths.entries()) {
    const { properties } = await vault.host.properties(await vault.text(path));
    assert.equal(properties!.find(([key]) => key === "title")![1], titles[index]);
    assert.match(await vault.text(path), new RegExp(`Body ${index}\\n$`));
  }
  // The Inbox shows the titles.
  assert.deepEqual(inboxNotes(inboxGroups(await gatherInbox(vault.host))).map(({ title }) => title).sort(), [...titles].sort());
});

test("a finished capture is called what its title says, links follow, and one Undo gives every byte back", async () => {
  const vault = await realVault({ "Inbox/Second thought.md": "Taken.\n" });
  const { path } = await vault.host.captureNote!({ title: "Second thought", body: "Body", source: "app" });
  const stem = path.slice(6, -3);
  await vault.store.writeIf("Plan.md", new TextEncoder().encode(`---\nupdated: 2020-01-01\n---\r\nSee [[${stem}]] and [[Inbox/${stem}|this]].\r\n`), null);
  const before = await all(vault);
  const made = await finishCapture(vault.host, path, DONE);
  assert.equal(made.path, "Inbox/Second thought 2.md");
  assert.match(await vault.text(made.path), /^processed: true$/m);
  assert.match(await vault.text(made.path), /^title: Second thought$/m);
  assert.match(await vault.text("Plan.md"), /See \[\[Second thought 2\]\] and \[\[Inbox\/Second thought 2\|this\]\]\./);
  assert.equal(await vault.text("Inbox/Second thought.md"), "Taken.\n");
  await made.undo();
  assert.deepEqual(await all(vault), before);
});

test("a move and the core's own way of finishing give the same name", async () => {
  const vault = await realVault({});
  const catchOne = async (title: string) => (await vault.host.captureNote!({ title, body: "Body", source: "app" })).path;
  assert.equal((await finishCapture(vault.host, await catchOne("What? a/b: c"), { to: "folder", folder: "Done" })).path, "Done/What- a-b- c.md");
  const path = await catchOne("Same way");
  const { revision } = await vault.host.readNote(path);
  assert.equal((await vault.host.processInboxNote!(path, revision, "move", "Done")).path, "Done/Same way.md");
  const nameless = await catchOne("???");
  assert.equal((await finishCapture(vault.host, nameless, { to: "folder", folder: "Done" })).path, nameless.replace("Inbox/", "Done/"));
});

test("a title changed in the Inbox leaves the file alone until it is finished", async () => {
  const vault = await realVault({});
  const { path } = await vault.host.captureNote!({ title: "First", body: "Body", source: "app" });
  const note = await vault.host.readNote(path);
  const patch = await vault.host.planPropertyEdit(note.source, { set: { title: "Better words" } });
  await vault.host.editNote({ path, revision: note.revision, patches: [patch!] });
  assert.ok((await vault.paths()).includes(path));
  assert.equal((await finishCapture(vault.host, path, DONE)).path, "Inbox/Better words.md");
});

test("a note made of a capture takes its links over, and Undo gives them back", async () => {
  const vault = await realVault({ "Idea.md": "Another.\n" });
  const { path } = await vault.host.captureNote!({ title: "Idea", body: "Body", source: "app" });
  await vault.store.writeIf("Plan.md", new TextEncoder().encode(`See [[${path.slice(6, -3)}]].\n`), null);
  const before = await all(vault);
  const { source } = await vault.host.readNote(path);
  const made = await convertCapture(vault.host, path, source, async () => {
    const { path: note, set } = await createTitled(path, "Idea", (title) => vault.host.createNote!({ title, folder: "" }));
    return fillNote(vault.host, note, { body: "Body", set, tags: [] });
  });
  assert.equal(made.path, "Idea 2.md");
  assert.match(await vault.text("Idea 2.md"), /^title: Idea$/m);
  assert.equal(await vault.text("Plan.md"), "See [[Idea 2]].\n");
  // The Trash knows it by its title.
  assert.deepEqual((await vault.host.listTrash!()).map(({ title }) => title), ["Idea"]);
  await made.undo();
  assert.deepEqual(await all(vault), before);
});

test("a finished capture keeps its title as its name when only another folder has it, and each link keeps its note", async () => {
  const vault = await realVault({ "Notes/Second thought.md": "Taken.\n", "Old.md": "See [[Second thought]].\n" });
  const { path } = await vault.host.captureNote!({ title: "Second thought", body: "Body", source: "app" });
  await vault.store.writeIf("Plan.md", new TextEncoder().encode(`See [[${path.slice(6, -3)}]].\n`), null);
  const before = await all(vault);
  const made = await finishCapture(vault.host, path, DONE);
  assert.equal(made.path, "Inbox/Second thought.md");
  const leads = async (note: string) => (await vault.host.resolveLink(note, /\[\[([^\]|]+)/.exec(await vault.text(note))![1]))?.path;
  assert.deepEqual(await leads("Plan.md"), "Inbox/Second thought.md");
  assert.deepEqual(await leads("Old.md"), "Notes/Second thought.md", "a link that was there still means its note");
  await made.undo();
  assert.equal(await vault.text(path), before[path as never] ?? await vault.text(path));
  assert.equal(await vault.text("Plan.md"), `See [[${path.slice(6, -3)}]].\n`);
});

test("a daily note whose name another note has leaves the links to that note alone", async () => {
  const vault = await realVault({ "Archive/Logs/2027-01-05.md": "Old log.\n", "Plan.md": "See [[2027-01-05]].\n" });
  const made = await vault.host.dailyNote!("2027-01-05", { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false } as never);
  assert.equal(made.path, "Daily/2027-01-05.md");
  const link = /\[\[([^\]|]+)/.exec(await vault.text("Plan.md"))![1];
  assert.equal((await vault.host.resolveLink("Plan.md", link))?.path, "Archive/Logs/2027-01-05.md");
});

test("a task that becomes a note leaves the links to a note of its name alone", async () => {
  const vault = await realVault({ "People/Call Ada.md": "Her number.\n", "Old.md": "See [[Call Ada]].\n", "Plan.md": "- [ ] Call Ada #task\n" });
  const tasks = await vault.host.listTasks!(await vault.host.taskFilter!());
  const made = await vault.host.convertTask!(tasks.find(({ path }) => path === "Plan.md")!, "convert-1");
  assert.equal(await vault.text("Plan.md"), "- [[Call Ada 2]]\n");
  assert.equal((await vault.host.resolveLink("Plan.md", "Call Ada 2"))?.path, made.path);
  assert.equal(await vault.text("Old.md"), "See [[Call Ada]].\n");
  assert.equal((await vault.host.resolveLink("Old.md", "Call Ada"))?.path, "People/Call Ada.md");
});
