import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ARTIFACT_RULES, setArtifactChecker, type ArtifactReport } from "../src/ai-artifact-rules.ts";
import { CARD_RULES } from "../src/ai-card.ts";
import { resultCarriesVaultContent, runTool, toolSpecs, type Activity, type ProposedChange, type ToolContext } from "../src/ai-tools.ts";
import { renameTitle } from "../src/explorer-model.ts";
import type { NoteHost } from "../src/host.ts";
import { moveTargetPath } from "../src/note-actions-model.ts";
import { newFileSeed, objectFileTitle, objectRows, objectTypeLabel } from "../src/object-shell-model.ts";

const PAGE = "<!doctype html><title>T</title><main>Hello</main><script>go()</script>";
const clean: ArtifactReport = { problems: [], logs: [], look: "" };
const broken: ArtifactReport = { problems: ["The script stopped: go is not defined (line 1)"], logs: ["started"], look: "640 × 20 px" };
afterEach(() => setArtifactChecker(null));

function vault(files: Record<string, string>) {
  const kept = new Map(Object.entries(files));
  const revision = (path: string) => `r${kept.get(path)?.length}-${kept.get(path)?.slice(0, 40)}`;
  const read = async (path: string) => { if (!kept.has(path)) throw new Error("not found"); return { path, source: kept.get(path)!, revision: revision(path) }; };
  const host = {
    listPaths: async () => [...kept.keys()], readNote: read, readArtifact: async (path: string) => ({ source: kept.get(path)!, records: [] }),
    async importAttachment({ name, bytes, folder }: { name: string; bytes: Uint8Array; folder?: string }) {
      const [stem, ext] = [name.slice(0, name.indexOf(".")), name.slice(name.indexOf("."))];
      let path = "";
      for (let n = 1; !path || kept.has(path); n++) path = `${folder ? `${folder}/` : ""}${stem}${n > 1 ? ` ${n}` : ""}${ext}`;
      kept.set(path, new TextDecoder().decode(bytes));
      return { path, embed: "" };
    },
    async deleteNote({ path, expectedRevision }: { path: string; expectedRevision: string }) { assert.equal(revision(path), expectedRevision); kept.delete(path); return {}; },
    async editNote({ path, revision: at, patches }: any) {
      assert.equal(at, revision(path));
      const all = Buffer.from(kept.get(path)!), [patch] = patches;
      kept.set(path, Buffer.concat([all.subarray(0, patch.startByte), Buffer.from(patch.replacement), all.subarray(patch.endByte)]).toString());
      return read(path);
    },
  };
  return { host: host as unknown as NoteHost, kept };
}
const call = (name: string, args: Record<string, unknown>) => ({ id: "1", name, args });

test("a broken artifact goes back to the model with the error, and is shown once it works", async () => {
  const { host } = vault({});
  const shown: Activity[] = [], reports = [broken, clean], checked: string[] = [];
  setArtifactChecker(async (source) => { checked.push(source); return reports.shift()!; });
  const context: ToolContext = { host, mode: "confirm", approve: async () => ({ applied: false, reason: "declined" }), report: (activity) => shown.push(activity), repairs: { used: 0 } };
  const first = await runTool(call("show_artifact", { title: "Game", html: PAGE }), context);
  assert.match(first, /go is not defined \(line 1\)/);
  assert.match(first, /started/);
  assert.match(first, /640 × 20/);
  assert.ok(!shown.some((activity) => activity.kind === "artifact"), "the user does not see the broken one");
  assert.match(await runTool(call("show_artifact", { title: "Game", html: `${PAGE}<!-- fixed -->` }), context), /Tested without problems/);
  assert.equal(shown.filter((activity) => activity.kind === "artifact").length, 1);
  assert.deepEqual(checked, [PAGE, `${PAGE}<!-- fixed -->`]);
});

test("after three repairs the artifact is shown with what is still wrong", async () => {
  const { host } = vault({});
  const shown: Activity[] = [];
  setArtifactChecker(async () => broken);
  const context: ToolContext = { host, mode: "confirm", approve: async () => ({ applied: false, reason: "declined" }), report: (activity) => shown.push(activity), repairs: { used: 0 } };
  for (let turn = 0; turn < 3; turn++) assert.match(await runTool(call("show_artifact", { title: "G", html: PAGE }), context), /has not seen it yet/);
  assert.match(await runTool(call("show_artifact", { title: "G", html: PAGE }), context), /still found/);
  assert.match((shown.at(-1) as { problem?: string }).problem ?? "", /go is not defined/);
});

test("a new artifact is a file of its own: asked first, never over another file, and Undo takes it back", async () => {
  const { host, kept } = vault({ "Games/Snake.artifact.html": "mine" });
  setArtifactChecker(async () => clean);
  let change: ProposedChange | undefined, undo: (() => Promise<void>) | null = null;
  const args = { title: "Snake", folder: "Games", html: PAGE };
  await runTool(call("create_artifact", args), { host, mode: "confirm", approve: async (proposed) => { change = proposed; return { applied: false, reason: "declined" }; } });
  assert.equal(kept.size, 1, "nothing is written before Apply");
  assert.equal(change!.page, PAGE);
  await runTool(call("create_artifact", args), { host, mode: "confirm", approve: async (proposed) => { undo = await proposed.apply(); change = proposed; return { applied: true, path: proposed.preview.path }; } });
  assert.equal(kept.get("Games/Snake 2.artifact.html"), PAGE);
  assert.equal(change!.preview.path, "Games/Snake 2.artifact.html", "the card opens the file that was really made");
  assert.equal(kept.get("Games/Snake.artifact.html"), "mine");
  await undo!();
  assert.deepEqual([...kept.keys()], ["Games/Snake.artifact.html"]);
});

test("an edit of an artifact changes only its passage and never its saved data", async () => {
  const source = `<main>é one</main>\r\n<script type="application/json" data-frostflake-state="ndjson">\n{"id":"a","ts":"x","d":"d","v":1}\n</script>\n`;
  const { host, kept } = vault({ "A.artifact.html": source });
  const approve = async (proposed: ProposedChange) => { await proposed.apply(); return { applied: true as const, path: "" }; };
  assert.match(await runTool(call("replace_in_artifact", { path: "A", find: "one", replace: "two" }), { host, mode: "confirm", approve }), /Done/);
  assert.equal(kept.get("A.artifact.html"), source.replace("one", "two"));
  assert.match(await runTool(call("replace_in_artifact", { path: "A", find: '"v":1', replace: '"v":2' }), { host, mode: "confirm", approve }), /saved data/);
  // The page's own script may name the saved data before it.
  kept.set("A.artifact.html", `<script>const at = "data-frostflake-state";</script>\n${source}`);
  assert.match(await runTool(call("replace_in_artifact", { path: "A", find: '"v":1', replace: '"v":2' }), { host, mode: "confirm", approve }), /saved data/);
  assert.match(await runTool(call("replace_in_artifact", { path: "A", find: "const at", replace: "let at" }), { host, mode: "confirm", approve }), /Done/);
});

test("taking a passage out of an artifact is always asked about", async () => {
  const { host } = vault({ "A.artifact.html": "<main>one two</main>" });
  const asked = async (replace: string) => {
    let ask: boolean | undefined;
    await runTool(call("replace_in_artifact", { path: "A", find: " two", replace }), { host, mode: "auto", approve: async (proposed) => { ask = proposed.ask; return { applied: false, reason: "declined" }; } });
    return !!ask;
  };
  assert.equal(await asked(""), true);
  assert.equal(await asked(" three"), false);
});

test("a test run of the model's own page needs no consent; one of a vault file does", () => {
  const repair = "The test run found problems, so the user has not seen it yet. Correct them and call the tool again with the whole page.\n- x";
  assert.equal(resultCarriesVaultContent("show_artifact", repair), false);
  assert.equal(resultCarriesVaultContent("create_artifact", repair), false);
  assert.equal(resultCarriesVaultContent("replace_in_artifact", repair), true);
  assert.equal(resultCarriesVaultContent("create_artifact", "Failed: Private/Plan.artifact.html"), true);
  for (const name of ["read_canvas", "read_drawing", "read_artifact", "list_files", "list_objects", "list_object_types", "query_tasks"]) assert.equal(resultCarriesVaultContent(name, "[]"), true, name);
});

test("tools follow what the vault can do, and read-only offers no write", () => {
  const names = (mode: "read" | "confirm", host: object) => toolSpecs(host as NoteHost, mode).map((tool) => tool.name);
  const all = { importAttachment() {}, createDrawing() {}, drawingElements() {}, readArtifact() {}, createObject() {}, createObjectType() {}, objectTypes() {}, addTask() {}, newTaskLine() {}, planTaskEdit() {}, noteTasks() {}, queryTasks() {} };
  const writes = ["create_canvas", "change_canvas", "create_drawing", "edit_drawing", "create_artifact", "replace_in_artifact", "create_object", "set_properties", "create_object_type", "add_task", "edit_task", "complete_task"];
  for (const name of writes) { assert.ok(names("confirm", all).includes(name), name); assert.ok(!names("read", all).includes(name), `${name} in read-only`); }
  assert.ok(!names("confirm", {}).includes("create_drawing"));
});

test("the model gets one set of rules, and they name what the sandbox really has", () => {
  assert.ok(CARD_RULES.includes(ARTIFACT_RULES));
  assert.ok(toolSpecs({} as NoteHost, "read").find((tool) => tool.name === "show_artifact")!.description.includes(ARTIFACT_RULES));
  assert.match(ARTIFACT_RULES, /innerHTML/);
  assert.doesNotMatch(ARTIFACT_RULES, /no innerHTML|no <svg>/i);
});

test("Artifact is a type of its own, and a rename keeps both endings", () => {
  const path = "Artifacts/Snake.artifact.html";
  const rows = objectRows([], [path, "Attachments/page.html"]);
  assert.deepEqual(rows.filter((row) => row.count).map((row) => [row.id, row.count]), [["artifacts", 1], ["files", 1]]);
  assert.equal(objectTypeLabel(path, []), "Artifact");
  assert.equal(objectFileTitle(path), "Snake");
  assert.match(newFileSeed("artifact").name, /\.artifact\.html$/);
  assert.deepEqual(renameTitle("Worm", path), { title: "Worm.artifact" });
  assert.deepEqual(renameTitle("Worm.artifact.html", path), { title: "Worm.artifact" });
  assert.deepEqual(renameTitle("Map", "D/S.excalidraw.md"), { title: "Map.excalidraw" });
  assert.equal(moveTargetPath(path, "Old", "Worm"), "Old/Worm.artifact.html");
  assert.equal(moveTargetPath("A.md", "", "v1.artifact"), "v1.artifact.md");
});

test("Undo of an edit keeps the date the save wrote and takes back only its own words", async () => {
  const before = "---\nupdated: 2026-01-01\n---\nCall Ada today.\nLast line.\n";
  const { host, kept } = vault({ "Plan.md": before });
  const plain = host.editNote.bind(host);
  let first = true;
  host.editNote = async (request) => {
    const saved = await plain(request);
    if (!first) return saved;
    first = false;
    kept.set("Plan.md", saved.source.replace("2026-01-01", "2026-12-23T10:00"));
    return host.readNote("Plan.md");
  };
  let undo: (() => Promise<void>) | null = null;
  await runTool(call("replace_in_note", { path: "Plan", find: "today", replace: "tomorrow morning" }), { host, mode: "confirm", approve: async (proposed) => { undo = await proposed.apply(); return { applied: true, path: "Plan.md" }; } });
  assert.match(kept.get("Plan.md")!, /T10:00\n---\nCall Ada tomorrow morning\.\n/);
  await undo!();
  assert.equal(kept.get("Plan.md"), before.replace("2026-01-01", "2026-12-23T10:00"));
});
