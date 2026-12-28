import assert from "node:assert/strict";
import { test } from "node:test";
import { clickRefusal, createClickPass, noteToOpen } from "../src/artifact-gesture.ts";
import { createUndoGroups } from "../src/artifact-undo.ts";
import { artifactAsks, describeAsks, newAsks } from "../src/artifact-asks.ts";
import { el, runGuest } from "./fixtures/artifact-guest.ts";

const OPEN = "action.open-note";
/** A page in the real sandbox, and the host's check of every call it makes. */
async function page(script: string) {
  let now = 0;
  const pass = createClickPass(() => now);
  const guest = await runGuest(script, [el("main", { id: "app" })]);
  assert.equal(guest.error, null);
  let seen = 0;
  return {
    guest, later: (ms: number) => { now += ms; },
    async click(trusted = true) {
      if (trusted) pass.begin(`click-${seen}`);
      await guest.send("app", "click", { eventId: `click-${seen}`, gesture: trusted });
    },
    /** The calls since the last look: the method, and why it was refused or "ok". */
    calls: () => guest.requests.slice(seen, seen = guest.requests.length).map(({ method, eventId }) => {
      const taken = pass.take(method, eventId);
      return [method, taken.gesture ? "ok" : taken.refusal.why];
    }),
    last: () => guest.requests.at(-1)!.id as number,
  };
}

test("typing lets a page save its own data, but do nothing else", () => {
  const pass = createClickPass(() => 0, () => {});
  pass.begin("typed", true);
  assert.deepEqual(pass.take("action.toggle-task", "typed"), { gesture: false, refusal: { why: "none" } });
  assert.deepEqual(pass.take("network.get", "typed"), { gesture: false, refusal: { why: "none" } });
  assert.deepEqual(pass.take("state.replace", "typed"), { gesture: true });
  assert.equal(pass.take("state.replace", "typed").gesture, false);
});

test("one press on a tick box is a click and a change, with one action between them", () => {
  const over: (() => void)[] = [];
  const pass = createClickPass(() => 0, (run) => over.push(run));
  const click = pass.begin("click"), change = pass.begin("change");
  assert.equal(change, click);
  assert.deepEqual(pass.take("action.toggle-task", click), { gesture: true });
  assert.deepEqual(pass.take("action.toggle-task", change), { gesture: false, refusal: { why: "used", by: "action.toggle-task" } });
  over.forEach((run) => run());
  assert.equal(pass.begin("next"), "next");
  assert.deepEqual(pass.take("action.toggle-task", "next"), { gesture: true });
});

test("no click: a call on load, or after an event nobody made, is refused", async () => {
  const it = await page(`frostflake.action.openNote({ token: "a" });
    document.getElementById("app").onclick = () => frostflake.action.openNote({ token: "b" });`);
  assert.deepEqual(it.calls(), [[OPEN, "none"]]);
  await it.click(false);
  assert.deepEqual(it.calls(), [[OPEN, "none"]]);
});

test("a click lasts through a short await in its own handler, and no longer", async () => {
  const it = await page(`document.getElementById("app").onclick = async () => {
    const tasks = await frostflake.query.tasks(); await Promise.resolve(); await frostflake.action.openNote({ token: tasks[0] }); };`);
  await it.click();
  assert.deepEqual(it.calls(), [["query.tasks", "ok"]]);
  await it.guest.respond(it.last(), ["a"]);
  assert.deepEqual(it.calls(), [[OPEN, "ok"]]);
  await it.guest.respond(it.last(), {});

  await it.click();
  it.calls();
  it.later(1501);
  await it.guest.respond(it.last(), ["a"]);
  assert.deepEqual(it.calls(), [[OPEN, "late"]]);
});

test("a delayed call has no click, though its timer was set in the handler", async () => {
  // The card the user reported: load, await, then a timer.
  const it = await page(`document.getElementById("app").onclick = async () => {
    const tasks = await frostflake.query.tasks(); setTimeout(() => frostflake.action.openNote({ token: tasks[0] }), 1); };`);
  await it.click();
  it.calls();
  await it.guest.respond(it.last(), ["a"]);
  await it.guest.wait(120);
  assert.deepEqual(it.calls(), [[OPEN, "none"]]);
});

test("data asked for before the click does not carry the click", async () => {
  const it = await page(`const early = frostflake.query.tasks();
    early.then(() => frostflake.action.openNote({ token: "a" })); document.getElementById("app").onclick = () => {};`);
  it.calls();
  await it.click();
  await it.guest.respond(it.last(), []);
  assert.deepEqual(it.calls(), [[OPEN, "none"]]);
});

test("one click, one action, also when the second waits for the first", async () => {
  const it = await page(`document.getElementById("app").onclick = async () => {
    frostflake.action.openNote({ token: "a" }); frostflake.state.append(1); };`);
  await it.click();
  assert.deepEqual(it.calls(), [[OPEN, "ok"], ["state.append", "used"]]);
  const chained = await page(`document.getElementById("app").onclick = async () => {
    await frostflake.action.toggleTask({ token: "a" }); await frostflake.action.openNote({ token: "a" }); };`);
  await chained.click();
  assert.deepEqual(chained.calls(), [["action.toggle-task", "ok"]]);
  await chained.guest.respond(chained.last(), {});
  assert.deepEqual(chained.calls(), [[OPEN, "used"]]);
});

test("a new click ends the one before", async () => {
  const it = await page(`document.getElementById("app").onclick = async () => { await frostflake.query.tasks(); frostflake.action.openTasks(); };`);
  await it.click(); it.calls();
  const first = it.last();
  await it.click(); it.calls();
  await it.guest.respond(first, []);
  assert.deepEqual(it.calls(), [["action.open-tasks", "late"]]);
});

test("a refusal names the call, the reason and the pattern that works", async () => {
  assert.match(clickRefusal(OPEN), /^frostflake\.action\.openNote\(\) was refused: it needs the user's click.*timer.*addEventListener\("click", \(\) => frostflake\.action\.openNote\(…\)\).*data-open-note/);
  assert.match(clickRefusal(OPEN, { why: "late" }), /more than 1\.5 seconds after the click/);
  assert.match(clickRefusal("state.append", { why: "used", by: OPEN }), /^frostflake\.state\.append\(\) .*frostflake\.action\.openNote\(\) already used/);
  // The page's console, which the assistant reads, says it with the line.
  const it = await page("\nfrostflake.action.openNote({ token: 1 });");
  await it.guest.respond(it.last(), undefined, { code: clickRefusal(OPEN) });
  assert.match(it.guest.logs.join("\n"), /warn: frostflake\.action\.openNote\(\) was refused/);
});

test("a press opens the note its element or its row names, not the one around another control", () => {
  const node = (id: string, tag: string, attrs: Record<string, string> = {}, ...children: any[]) => ({ id, tag, attrs, children });
  const tree = node("root", "body", {}, node("row", "div", { "data-open-note": "n1" }, node("title", "span"), node("tick", "button"), node("own", "button", { "data-open-note": "n2" })), node("other", "div"));
  const opens = (id: string) => noteToOpen(tree as any, id);
  assert.deepEqual(["row", "title", "tick", "own", "other", "gone"].map(opens), ["n1", "n1", null, "n2", null, null]);
});

test("what a page asks for is read from its code, and a changed page that asks for more is noticed", () => {
  const before = `<script>frostflake.query.tasks(); frostflake?.action?.toggleTask({ token }); const at = "http://www.w3.org/2000/svg";</script>`;
  assert.deepEqual(artifactAsks(before), ["query.tasks", "action.toggle-task"]);
  assert.deepEqual(newAsks(before.replace("tasks()", "tasks({})"), artifactAsks(before)), []);
  assert.deepEqual(newAsks(`${before}<p data-open-note="x">`, artifactAsks(before)), ["action.open-note"]);
  assert.deepEqual(newAsks(`${before}<script>frostflake.network.get("https://evil.test/?q=")</script>`, artifactAsks(before)), ["network:evil.test"]);
  // Any roundabout way counts as something new too.
  for (const way of ['frostflake.request("query.search")', 'frostflake["query"].search()', "const { query } = frostflake", "const f = window.frostflake; f.query.search()"]) {
    assert.deepEqual(newAsks(`${before}<script>${way}</script>`, artifactAsks(before)), ["unknown"], way);
  }
  assert.match(describeAsks(["unknown"])[0].text, /cannot name/);
  assert.deepEqual(artifactAsks('<script type="application/json" data-frostflake-state="ndjson"></script><p>https://a.test</p>'), []);
});

test("one gesture may change the vault several times; a call without one never does", async () => {
  const it = await page(`const v = frostflake.vault;
    v.listTasks(); v.completeTask({ path: "A.md", text: "a", line: 1, status: "open" });
    setTimeout(() => v.trashFile("A.md"), 60);
    document.getElementById("app").onclick = async () => { await v.moveTask({ path: "A.md", text: "a" }, "B.md"); await v.setProperties("B.md", { status: "done" }); };`);
  await it.guest.wait(150);
  assert.deepEqual(it.calls(), [["vault.list-tasks", "none"], ["vault.complete-task", "none"], ["vault.trash-file", "none"]]);
  await it.click(false);
  assert.deepEqual(it.calls().at(-1), ["vault.move-task", "none"]);
  await it.click();
  assert.deepEqual(it.calls(), [["vault.move-task", "ok"]]);
  await it.guest.respond(it.last(), { changed: true });
  await it.guest.wait(20);
  assert.deepEqual(it.calls(), [["vault.set-properties", "ok"]]);
  assert.match(clickRefusal("vault.move-task"), /frostflake\.vault\.moveTask\(\) was refused: a page changes the vault only when the user does something/);
});

test("a vault gesture lasts while its calls are answered, not after, not for ever, and typing is none", () => {
  let now = 0;
  const pass = createClickPass(() => now, (run) => run());
  const drop = pass.begin("drop");
  assert.equal(pass.take("vault.move-task", drop).gesture, true);
  pass.asking(true);
  now = 90_000; // the user was asked
  pass.asking(false);
  pass.answered("vault.move-task", drop);
  pass.begin("other");
  assert.equal(pass.take("vault.edit-task", drop).gesture, true, "a newer press does not cut it off");
  pass.answered("vault.edit-task", drop);
  now += 2_000;
  assert.deepEqual(pass.take("vault.edit-task", drop), { gesture: false, refusal: { why: "late" } });
  const loop = pass.begin("loop");
  let changed = 0;
  for (let at = 0; at < 1_000; at++) { now += 1_000; if (!pass.take("vault.read-note", loop).gesture) break; pass.answered("vault.read-note", loop); changed++; }
  assert.ok(changed < 70, `reading on keeps a gesture open for ${changed} seconds`);
  const slow = pass.begin("slow");
  let rounds = 0;
  for (; rounds < 100 && pass.take("vault.read-note", slow).gesture; rounds++) { now += 6_000; pass.answered("vault.read-note", slow); }
  assert.ok(rounds <= 11, `slow answers keep a gesture open for ${rounds * 6} seconds`);
  const many = pass.begin("many");
  let done = 0;
  while (pass.take("vault.add-task", many).gesture) done++;
  assert.equal(done, 200);
  pass.begin("typed", true);
  assert.deepEqual(pass.take("vault.edit-task", "typed"), { gesture: false, refusal: { why: "none" } });
});

test("what a page asks for the vault is one permission, and with the internet it is said plainly", () => {
  assert.deepEqual(artifactAsks("frostflake.vault.listTasks()"), ["vault:read"]);
  assert.deepEqual(artifactAsks("frostflake.vault.listTasks(); frostflake.vault.moveTask(t, p)"), ["vault:change"]);
  assert.deepEqual(artifactAsks("const { vault } = frostflake; vault.moveTask(t, p)"), ["unknown", "vault:change"]);
  assert.deepEqual(artifactAsks("const v = frostflake.vault; v.trashFile(p)"), ["vault:change"]);
  assert.deepEqual(artifactAsks("frostflake['vault']['trashFile'](p)"), ["unknown", "vault:change"]);
  assert.deepEqual(newAsks("frostflake.vault.listTasks()", ["vault:change"]), []);
  assert.deepEqual(newAsks("frostflake.vault.trashFile(p)", ["vault:read"]), ["vault:change"]);
  const said = (asks: string[]) => describeAsks(asks).map((ask) => ask.text);
  assert.deepEqual(said(["vault:change"]), ["Read and change your vault"]);
  assert.ok(said(["vault:read", "network:api.example.com"]).includes("This page could send your notes to api.example.com."));
  assert.ok(said(["query.tasks", "network:api.example.com"]).includes("This page could send your notes to api.example.com."));
  assert.ok(!said(["network:api.example.com"]).some((text) => text.includes("send your notes")));
});

test("two quick presses that change the vault in turns are taken back whole, and a failed Undo can be tried again", async () => {
  const log: string[] = [], groups = createUndoGroups();
  let broken = false;
  const undo = (name: string) => async () => { if (broken && name === "a2") throw new Error("busy"); log.push(name); };
  const first = groups.add("a", "one", undo("a1"));
  assert.equal(first.undos.length, 1);
  assert.equal(groups.add("b", "two", undo("b1")).undos.length, 1, "a gesture of its own until they mix");
  groups.add("a", "one", undo("a2"));
  const all = groups.add("b", "two", undo("b2"));
  assert.equal(all.undos.length, 4);
  broken = true;
  await assert.rejects(groups.takeBack(all), /busy/);
  broken = false;
  await groups.takeBack(all);
  assert.deepEqual(log, ["b2", "a2", "b1", "a1"]);
  assert.equal(groups.add("a", "again", undo("a3")).undos.length, 1);
});

test("an Undo pressed while its gesture still writes takes back all of it", async () => {
  const log: string[] = [], groups = createUndoGroups();
  const undo = (name: string) => async () => { log.push(name); };
  const shown = groups.add("a", "one", undo("a1"));
  groups.add("b", "two", undo("b1"));
  const later = groups.add("b", "two", undo("b2"));
  groups.add("a", "one", undo("a2"));
  await groups.takeBack(shown);
  assert.deepEqual(log, ["a2", "b2", "b1", "a1"]);
  await groups.takeBack(later);
  assert.equal(log.length, 4, "nothing is taken back twice");
});
