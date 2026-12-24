// Every tool of the built-in agent beyond the everyday ones, over the web
// app's own host and the real wasm core: a call that works, a call that is
// refused, and the bytes outside the change.
// Run: npm --prefix apps/web run wasm, then
//   node --experimental-strip-types --test apps/web/tests/real-core/*.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const { runTool, toolSpecs, loadedGroups } = await import("../../../../packages/ui/src/ai-tools.ts");
const { GROUPS, MORE_TOOLS } = await import("../../../../packages/ui/src/ai-tool-specs.ts");
const { extractPdfText } = await import("../../../../packages/ui/src/ai-pdf.ts");
const pdfjs = await import("../../node_modules/pdfjs-dist/legacy/build/pdf.mjs");

type Change = import("../../../../packages/ui/src/ai-tools.ts").ProposedChange;
type Context = Parameters<typeof runTool>[1];
type Host = import("../../../../packages/ui/src/host.ts").NoteHost;

/** A one-page PDF that says `words`. */
function pdf(words: string): Uint8Array {
  const stream = `BT /F1 12 Tf 20 100 Td (${words}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, at) => { const offset = out.length; out += `${at + 1} 0 obj\n${body}\nendobj\n`; return offset; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const PLAN = "---\ntags: [project]\nstatus: open\n---\n# Plan\n\nIntro 😀 stays.\n\n| item | cost |\n| :--- | ---: |\n| rent | 100 |\n| food | 50 |\n\nBetween %%about rent%% them.\n\n- [ ] open task #task\n- [x] done task #task\n  its detail\n\nEnd stays.\n";
const BUDGET = "item,cost,note\nrent,100,\"a, b\"\nfood,50,\n";
const FILES: Record<string, string | Uint8Array> = {
  "Plan.md": PLAN,
  "Budget.csv": BUDGET,
  "Flow.md": "# Flow\n\n```mermaid\nflowchart TD\n  A[Start] --> B[End]\n```\n\nAfter.\n",
  "Projects/One.md": "# One\n\n- [x] shipped #task\n- [ ] later #task\n\nSee [[Plan]] #work\n",
  "Projects/Two.md": "---\nstatus: done\n---\n- [x] filed #task\n\n#work\n",
  "Templates/Meeting.md": "## Agenda\n\n- \n",
  "Inbox/Idea.md": "---\ninbox: agent\ncreated: 2026-01-02T10:00\n---\nAn idea.\n",
  "Files/report.pdf": pdf("Quarterly results are fine"),
  "Books.base": "views:\n  - type: table\n    name: All\n    order:\n      - file.name\n",
};

/** The agent over a vault, writing what it proposes unless `decline`. */
async function agent(files = FILES, extra: Partial<Context> = {}) {
  const vault = await realVault(files);
  const cards: { change: Change; undo: (() => Promise<void>) | null }[] = [];
  const context: Context = {
    host: vault.host, mode: "auto",
    async approve(change) {
      const card = { change, undo: null as (() => Promise<void>) | null };
      cards.push(card);
      card.undo = await change.apply();
      return { applied: true, path: change.preview.path };
    },
    pdfText: (bytes, from, to) => extractPdfText(pdfjs as never, bytes, from, to),
    ...extra,
  };
  const run = (name: string, args: Record<string, unknown> = {}) => runTool({ id: "1", name, args }, context);
  /** A call that wrote: the card it made. */
  const wrote = async (name: string, args: Record<string, unknown> = {}) => {
    const before = cards.length;
    const result = await run(name, args);
    assert.match(result, /^Done: the user applied this change\./, `${name}: ${result}`);
    assert.equal(cards.length, before + 1);
    return { ...cards[before], result };
  };
  /** A refused call: nothing proposed, nothing written. */
  const refused = async (name: string, args: Record<string, unknown>, why: RegExp) => {
    const before = cards.length, was = await snapshot(vault);
    const result = await run(name, args);
    assert.match(result, /^Failed: /, `${name} ${JSON.stringify(args)}: ${result}`);
    assert.match(result, why, name);
    assert.doesNotMatch(result, /\[object Object\]|undefined/);
    assert.equal(cards.length, before, `${name} proposed a change although refused`);
    assert.deepEqual(await snapshot(vault), was, `${name} wrote although refused`);
  };
  return { ...vault, context, cards, run, wrote, refused };
}

async function snapshot(vault: Awaited<ReturnType<typeof realVault>>) {
  const out: Record<string, string> = {};
  for (const path of (await vault.paths()).sort()) out[path] = await vault.text(path);
  return out;
}

test("only the everyday tools go with a message, and the rest comes by group", async () => {
  const { host } = await agent();
  const first = toolSpecs(host, "confirm", false, new Set());
  assert.deepEqual(first.map((tool) => tool.name), ["load_tools", "search_notes", "read_note", "list_folder", "show_chart",
    "create_note", "undo_last_change", "replace_in_note", "append_to_note"]);
  const all = toolSpecs(host, "confirm");
  assert.ok(JSON.stringify(first).length < JSON.stringify(all).length / 4, "the first request is a fraction of the whole");
  const tables = toolSpecs(host, "confirm", false, loadedGroups([{ role: "assistant", toolCalls: [{ name: "load_tools", args: { groups: ["tables"] } }] }]));
  assert.deepEqual(tables.map((tool) => tool.name).filter((name) => !first.some((tool) => tool.name === name)).sort(), ["edit_table", "read_table"]);
  // A tool used earlier keeps its group.
  assert.ok(loadedGroups([{ role: "assistant", toolCalls: [{ name: "restore_version", args: {} }] }]).has("history"));
  // Every tool is in exactly one group or is an everyday one.
  const grouped = Object.values(GROUPS).flatMap((group) => group.tools);
  assert.equal(new Set(grouped).size, grouped.length);
  for (const tool of all) if (!first.some((one) => one.name === tool.name)) assert.ok(grouped.includes(tool.name), `${tool.name} has no group`);
  for (const tool of MORE_TOOLS) assert.ok(grouped.includes(tool.spec.name), `${tool.spec.name} has no group`);
  // Read-only offers no group that only writes, and no write through one.
  const reading = toolSpecs(host, "read", false, new Set(Object.keys(GROUPS) as (keyof typeof GROUPS)[]));
  assert.ok(!reading.some((tool) => MORE_TOOLS.some((one) => one.write && one.spec.name === tool.name)));
  assert.ok(!reading.some((tool) => tool.name === "undo_last_change"));
});

test("load_tools names what it brings and refuses an unknown group", async () => {
  const { run } = await agent();
  assert.match(await run("load_tools", { groups: ["history"] }), /^Loaded: list_versions, .*delete_forever/);
  assert.match(await run("load_tools", { groups: ["magic"] }), /^Failed: Name one or more of these groups/);
});

test("tables: Markdown and CSV are read and changed, and every other byte stays", async () => {
  const a = await agent();
  assert.match(await a.run("read_table", { path: "Budget" }), /"header":\["item","cost","note"\].*"row":2,"cells":\["food","50",""\]/);
  await a.wrote("edit_table", { path: "budget", changes: [{ op: "add_row", values: { item: "bus", cost: 12 } }] });
  assert.equal(await a.text("Budget.csv"), `${BUDGET}bus,12,\n`);
  await a.wrote("edit_table", { path: "Budget.csv", changes: [{ op: "set_cell", row: 1, column: "cost", value: "120" }, { op: "add_column", header: "who", values: ["me"] }] });
  assert.equal(await a.text("Budget.csv"), "item,cost,note,who\nrent,120,\"a, b\",me\nfood,50,,\nbus,12,,\n");

  await a.wrote("edit_table", { path: "Plan", changes: [{ op: "add_row", values: ["bus", "12"] }, { op: "set_cell", row: 2, column: 2, value: "55" }] });
  const plan = await a.text("Plan.md");
  const [head, tail] = PLAN.split("| food | 50 |\n");
  assert.ok(plan.startsWith(head), "what stood before the table is untouched");
  assert.ok(plan.endsWith(tail), "what stood after the table is untouched");
  assert.match(plan, /\| food \| +55 \|\n\| bus \| +12 \|\n/);

  // One value fills a new column; what a change does not know is refused, not dropped.
  await a.wrote("edit_table", { path: "Budget.csv", changes: [{ op: "add_column", header: "twice", value: "=[@cost]*2" }] });
  assert.equal(await a.text("Budget.csv"), "item,cost,note,who,twice\nrent,120,\"a, b\",me,=[@cost]*2\nfood,50,,,=[@cost]*2\nbus,12,,,=[@cost]*2\n");
  await a.wrote("edit_table", { path: "Budget.csv", changes: [{ op: "delete_column", column: "twice" }] });
  await a.refused("edit_table", { path: "Budget.csv", changes: [{ op: "add_column", header: "x", formula: "=1" }] }, /add_column has no “formula”, so nothing was done\. It takes: header, column, value, values/);

  // Sorting goes by what a formula shows, not by its text.
  await a.wrote("edit_table", { path: "Budget", changes: [{ op: "set_cell", row: 2, column: "cost", value: "=B2+1" }, { op: "sort", column: "cost", direction: "descending" }] });
  assert.match(await a.text("Budget.csv"), /^item,cost,note,who\nfood,=[^\n]*\nrent,120,/);

  const deleted = await a.wrote("edit_table", { path: "Plan", changes: [{ op: "delete_row", row: 3 }] });
  assert.equal(deleted.change.ask, true, "deleting a row asks in every mode");

  await a.refused("read_table", { path: "Flow" }, /Flow\.md has no table/);
  await a.refused("edit_table", { path: "Budget", changes: [{ op: "set_cell", row: 9, column: "cost", value: "1" }] }, /no row 9/);
  await a.refused("edit_table", { path: "Budget", changes: [{ op: "set_cell", row: 1, column: "price", value: "1" }] }, /no column “price”.*item, cost/);
  await a.refused("edit_table", { path: "Budget", changes: [{ op: "add_row", values: { item: "x" } }, { op: "explode" }] }, /no table change “explode”/);
});

test("CSV formulas: the model learns them, reads their values, and gets the new values with every change", async () => {
  const a = await agent({ ...FILES, "Costs.csv": "Item,Qty,Price,Total\r\n\"Tea, green\",2,3.5,=[@Qty]*[@Price]\r\nMilk,4,1,\r\nAll,,,=SUM(D2:D3)\r\n" });
  assert.match(await a.run("load_tools", { groups: ["tables"] }), /A Markdown table never holds one[\s\S]*LOOKUP\(value, search, result\)/);
  assert.match(await a.run("read_table", { path: "Costs" }), /"formula":"=\[@Qty\]\*\[@Price\]","value":"7"/);

  const added = await a.wrote("edit_table", { path: "Costs", changes: [{ op: "set_cell", row: 2, column: "Total", value: "=[@Qty]*[@Price]" }] });
  assert.match(added.result, /row 2 Total \(D3\) =\[@Qty\]\*\[@Price\] is 4; row 3 Total \(D4\) =SUM\(D2:D3\) is 11/);
  assert.equal(await a.text("Costs.csv"), "Item,Qty,Price,Total\r\n\"Tea, green\",2,3.5,=[@Qty]*[@Price]\r\nMilk,4,1,=[@Qty]*[@Price]\r\nAll,,,=SUM(D2:D3)\r\n");

  // An error comes first, with what it means.
  assert.match((await a.wrote("edit_table", { path: "Costs", changes: [{ op: "set_cell", row: 1, column: "Price", value: "a lot" }] })).result,
    /formulas show an error; correct them\. Formulas now: row 1 Total \(D2\).*#VALUE! \(.+\)/);

  // The total stays last when asked.
  await a.wrote("edit_table", { path: "Costs", changes: [{ op: "set_cell", row: 1, column: "Price", value: "0.5" }, { op: "sort", column: "Total", direction: "descending", keep_last: 1 }] });
  assert.match(await a.text("Costs.csv"), /Total\r\nMilk,[^\n]*\n"Tea, green",[^\n]*\nAll,,,=SUM\(D2:D3\)\r\n$/);

  await a.refused("edit_table", { path: "Costs", changes: [{ op: "set_cell", row: 1, column: "Total", value: "=VLOOKUP(A2,A2:C4,3)" }] },
    /There is no function VLOOKUP\. The closest are LOOKUP\(value, search, result\).*All functions: SUM/);
  await a.refused("edit_table", { path: "Plan", changes: [{ op: "add_column", header: "tax", values: ["=B2*0.2"] }] }, /A Markdown table holds no formulas.*to_csv/);
});

test("a Markdown table becomes a CSV block, where a formula works", async () => {
  const a = await agent();
  const done = await a.wrote("edit_table", { path: "Plan", changes: [{ op: "to_csv" }, { op: "add_row", values: ["all", "=SUM(B2:B3)"] }] });
  assert.match(done.result, /=SUM\(B2:B3\) is 150/);
  const [head, tail] = PLAN.split(/\| item[\s\S]*\| 50 \|\n/);
  const plan = await a.text("Plan.md");
  assert.ok(plan.startsWith(head) && plan.endsWith(tail), "the rest of the note is byte for byte");
  assert.match(plan, /```csv\nitem,cost\nrent,100\nfood,50\nall,=SUM\(B2:B3\)\n```/);
});

test("bases are queried, created and changed", async () => {
  const a = await agent();
  assert.match(await a.run("query_base", { path: "Books" }), /"total":\d+.*"path":"Plan\.md"/);
  assert.match(await a.run("query_base", { filters: ['file.inFolder("Projects")'] }), /"total":2/);
  await a.refused("query_base", { path: "Books", view: "Nope" }, /no view “Nope”\. Its views are: All/);
  await a.wrote("create_base", { title: "Work", filters: ['file.hasTag("work")'], columns: ["file.name", "status"] });
  assert.match(await a.text("Work.base"), /file\.hasTag\("work"\)/);
  assert.match(await a.run("query_base", { path: "Work" }), /"total":2/);
  await a.refused("create_base", { title: "Work" }, /Work\.base already exists/);
  const before = await a.text("Work.base");
  await a.wrote("change_base", { path: "Work", sort: [{ property: "file.name", descending: true }] });
  const after = await a.text("Work.base");
  for (const line of before.split("\n")) assert.ok(after.includes(line), `kept: ${line}`);
  await a.refused("change_base", { path: "Work" }, /Say what changes/);
  const added = await a.wrote("change_base", { path: "Work", op: "add", name: "Cards", layout: "cards" });
  assert.equal(added.change.ask, undefined);
  assert.equal((await a.wrote("change_base", { path: "Work", op: "delete", view: "Cards" })).change.ask, true);
});

test("comments are listed, added, changed and removed", async () => {
  const a = await agent();
  assert.match(await a.run("list_comments", { path: "Plan" }), /"number":1.*"text":"about rent"/);
  await a.wrote("add_comment", { path: "Plan", quote: "Intro", text: "too short" });
  assert.match(await a.text("Plan.md"), /Intro.*too short.*😀 stays\./);
  await a.wrote("edit_comment", { path: "Plan", number: 1, text: "longer" });
  assert.match(await a.text("Plan.md"), /longer/);
  const removed = await a.wrote("remove_comment", { path: "Plan", number: 1 });
  assert.equal(removed.change.ask, true);
  const plan = await a.text("Plan.md");
  assert.ok(plan.endsWith(PLAN.slice(PLAN.indexOf("\n- [ ] open task"))), "the rest is byte for byte");
  await a.refused("add_comment", { path: "Plan", quote: "not there", text: "x" }, /not found/);
  await a.refused("edit_comment", { path: "Plan", number: 7, text: "x" }, /no comment 7/);
  await a.refused("remove_comment", { path: "Plan", number: 7 }, /no comment 7/);
  await a.refused("list_comments", { path: "Nothing" }, /No note matches “Nothing”/);
});

test("Mermaid diagrams are read and changed", async () => {
  const a = await agent();
  assert.match(await a.run("read_diagram", { path: "Flow" }), /"kind":"flowchart"/);
  await a.wrote("edit_diagram", { path: "Flow", operations: [{ op: "relabel_node", id: "B", label: "Done" }] });
  const flow = await a.text("Flow.md");
  assert.match(flow, /B\[Done\]/);
  assert.ok(flow.startsWith("# Flow\n\n```mermaid\nflowchart TD\n") && flow.endsWith("```\n\nAfter.\n"));
  await a.refused("read_diagram", { path: "Plan" }, /no Mermaid diagram/);
  await a.refused("edit_diagram", { path: "Flow", operations: [{ op: "delete_node", id: "Z" }] }, /(?!Something went wrong)\bZ\b/);
});

test("versions are listed, read and put back, keeping what stands now", async () => {
  const a = await agent();
  const note = await a.host.readNote("Plan.md");
  await a.snapshots.record("Plan.md", new TextEncoder().encode("# Plan\n\nYesterday's text.\n"), "edit", Date.now() - 86_400_000, new Date(Date.now() - 86_400_000).toISOString(), false);
  const listed = JSON.parse(await a.run("list_versions", { path: "Plan" }));
  const old = listed.versions.find((version: { bytes: number }) => version.bytes === 26);
  assert.ok(old, JSON.stringify(listed));
  assert.match(await a.run("read_version", { path: "Plan", version: old.id }), /Yesterday's text/);
  await a.wrote("restore_version", { path: "Plan", version: old.id });
  assert.equal(await a.text("Plan.md"), "# Plan\n\nYesterday's text.\n");
  await a.cards.at(-1)!.undo!();
  assert.equal(await a.text("Plan.md"), note.source);
  await a.refused("list_versions", { path: "Ghost" }, /No note matches “Ghost”/);
  await a.refused("read_version", { path: "Plan", version: "abc" }, /no saved version “abc”/);
  await a.refused("restore_version", { path: "Plan", version: "abc" }, /no saved version “abc”/);
});

test("a file goes to the Trash, comes back, and is deleted for good only when asked", async () => {
  const a = await agent();
  const trashed = await a.wrote("trash_file", { path: "Projects/Two" });
  assert.equal(trashed.change.ask, true);
  assert.ok(!(await a.host.listPaths()).includes("Projects/Two.md"));
  assert.match(await a.run("list_trash"), /"path":"Projects\/Two\.md"/);
  const back = await a.wrote("restore_from_trash", { name: "Two" });
  assert.match(back.result, /It is at Projects\/Two\.md/);
  assert.equal(await a.text("Projects/Two.md"), FILES["Projects/Two.md"]);
  // Pictures and PDFs can go to the Trash too.
  await a.wrote("trash_file", { path: "report.pdf" });
  const gone = await a.wrote("delete_forever", { name: "report.pdf" });
  assert.equal(gone.change.ask, true);
  assert.equal(gone.change.reversible, false);
  assert.ok(!(await a.paths()).some((path) => path.includes("report")));
  await a.refused("trash_file", { path: "Ghost" }, /No file matches “Ghost”/);
  await a.refused("restore_from_trash", { name: "Ghost" }, /No deleted file matches/);
  await a.refused("delete_forever", { name: "Plan" }, /No deleted file matches “Plan”/);
});

test("done tasks move to an archive, one note or all, and nothing is lost on the way", async () => {
  const a = await agent();
  const one = await a.wrote("move_done_tasks", { from: "Plan", to: "Archive" });
  assert.equal(one.change.ask, undefined, "one note is not a bulk change");
  assert.match(one.result, /1 moved to Archive\.md/);
  assert.equal(await a.text("Plan.md"), PLAN.replace("- [x] done task #task\n  its detail\n", ""));
  assert.match(await a.text("Archive.md"), /- \[x\] done task #task\n {2}its detail\n/);
  const archive = await a.text("Archive.md");

  const all = await a.wrote("move_done_tasks", { to: "Archive" });
  assert.equal(all.change.ask, true, "many notes at once asks in every mode");
  assert.equal(await a.text("Projects/One.md"), (FILES["Projects/One.md"] as string).replace("- [x] shipped #task\n", ""));
  assert.equal(await a.text("Projects/Two.md"), (FILES["Projects/Two.md"] as string).replace("- [x] filed #task\n", ""));
  const full = await a.text("Archive.md");
  assert.ok(full.startsWith(archive));
  assert.match(full, /shipped/);
  assert.match(full, /filed/);
  await all.undo!();
  assert.equal(await a.text("Archive.md"), archive);
  assert.equal(await a.text("Projects/One.md"), FILES["Projects/One.md"]);

  // A source changed after the move keeps the archive as it is: the tasks stay somewhere.
  await a.wrote("move_done_tasks", { to: "Archive" });
  const two = await a.host.readNote("Projects/Two.md");
  await a.host.editNote({ path: two.path, revision: two.revision, patches: [{ startByte: 0, endByte: 0, replacement: "typed\n" }] });
  const moved = await snapshot(a);
  await assert.rejects(a.cards.at(-1)!.undo!(), /Projects\/Two\.md changed after the AI edit, so nothing was undone/);
  assert.deepEqual(await snapshot(a), moved);
  assert.match(await a.text("Archive.md"), /filed/);

  await a.refused("move_done_tasks", { to: "Archive" }, /no done tasks/);
  await a.refused("move_done_tasks", { from: "Archive", to: "Archive" }, /already in that note/);
});

test("a task becomes a note and back", async () => {
  const a = await agent();
  const made = await a.wrote("convert_task_to_note", { path: "Plan", task: "open task" });
  assert.match(made.result, /The task's note is .*open task\.md/);
  assert.equal(made.change.creates, true, "taking it back deletes the note, so that asks first");
  assert.match(await a.text("Plan.md"), /\[\[.*open task.*\]\]/);
  await made.undo!();
  assert.equal(await a.text("Plan.md"), PLAN);
  await a.refused("convert_task_to_note", { path: "Plan", task: "no such task" }, /has no task “no such task”/);
});

test("the daily note is read, made once, and the Inbox is filled and sorted", async () => {
  const a = await agent();
  assert.match(await a.run("read_daily_note"), /There is no daily note/);
  const made = await a.wrote("create_daily_note");
  assert.match(made.result, /\.md/);
  assert.match(await a.run("read_daily_note"), /\d{4}-\d{2}-\d{2}\.md/);
  await a.refused("create_daily_note", {}, /already exists/);
  await a.refused("read_daily_note", { date: "soon" }, /is not a day/);

  const caught = await a.wrote("capture_to_inbox", { title: "Call the bank", body: "About the card.", tags: ["money"] });
  const path = caught.change.preview.path;
  assert.match(await a.text(path), /About the card\./);
  assert.match(await a.run("list_inbox"), /Call the bank/);
  await a.refused("capture_to_inbox", { title: "  " }, /needs a title/);

  const done = await a.wrote("process_inbox", { path: "Inbox/Idea", action: "done" });
  assert.match(await a.text("Inbox/Idea.md"), /processed: true/);
  assert.match(await a.text("Inbox/Idea.md"), /An idea\.\n$/);
  await done.undo!();
  assert.equal(await a.text("Inbox/Idea.md"), FILES["Inbox/Idea.md"]);
  await a.wrote("process_inbox", { path: "Inbox/Idea", action: "move", folder: "Ideas" });
  assert.equal(await a.text("Ideas/Idea.md"), FILES["Inbox/Idea.md"]);
  assert.equal((await a.wrote("process_inbox", { path, action: "trash" })).change.ask, true);
  await a.refused("process_inbox", { path: "Plan", action: "done" }, /not waiting in the Inbox/);
});

test("templates are listed, added to a note and used for a new one", async () => {
  const a = await agent();
  assert.match(await a.run("list_templates"), /Meeting/);
  const added = await a.wrote("insert_template", { path: "Projects/One", template: "Meeting" });
  assert.equal(await a.text("Projects/One.md"), `${FILES["Projects/One.md"]}## Agenda\n\n- \n`);
  await added.undo!();
  assert.equal(await a.text("Projects/One.md"), FILES["Projects/One.md"]);
  await a.refused("insert_template", { path: "Plan", template: "Nope" }, /template/i);
  await a.wrote("create_note", { title: "Monday", body: "", template: "Meeting" });
  assert.match(await a.text("Monday.md"), /## Agenda/);
  await a.refused("create_note", { title: "Tuesday", body: "", template: "Nope" }, /No template matches “Nope”/);
});

test("a tag is renamed everywhere, with a preview, and can be taken back", async () => {
  const a = await agent();
  const renamed = await a.wrote("rename_tag", { from: "work", to: "job" });
  assert.equal(renamed.change.ask, true);
  assert.match(renamed.change.preview.after, /Projects\/One\.md\nProjects\/Two\.md/);
  assert.equal(await a.text("Projects/One.md"), (FILES["Projects/One.md"] as string).replace("#work", "#job"));
  await renamed.undo!();
  assert.equal(await a.text("Projects/One.md"), FILES["Projects/One.md"]);
  await a.refused("rename_tag", { from: "nothing", to: "job" }, /No note has the tag #nothing/);
});

test("folders, properties and types go through the host's preview, apply and undo", async () => {
  // These need a store with folder journals (the browser probe covers them for real).
  const calls: string[] = [];
  const base = await agent({ ...FILES, "Projects/Two.md": (FILES["Projects/Two.md"] as string).replace("---\n", "---\ntype: Note\n") });
  const host: Host = { ...base.host,
    planFolder: async (action) => action.kind === "move" && action.path === "Projects"
      ? { action, from: "Projects", to: action.new_path, entries: [{ path: "Projects", revision: null }, { path: "Projects/One.md", revision: "1" }], links: [], problems: [], collisions: action.new_path === "Templates" ? ["Templates"] : [], revision: "r" }
      : { action, from: "", to: "", entries: [], links: [], problems: [], collisions: [], revision: "r" },
    moveFolder: async (plan) => { calls.push(`move ${plan.from} ${plan.to}`); return { id: "f1", from: plan.from, to: plan.to }; },
    undoFolder: async (id) => { calls.push(`undo ${id}`); return { id, from: "", to: "" }; },
    previewBulkChange: async (change) => ({ id: "b1", files: change.action === "rename_property" && change.key === "status" ? [{ path: "Projects/Two.md", expected_revision: "1" }] : [], objects: [], links: 0, differences: [], notices: [] }),
    applyBulkChange: async (_, id) => { calls.push(`bulk ${id}`); return { id: "b1-done", files: [] }; },
    undoBulkChange: async (id) => { calls.push(`undo ${id}`); return { id, files: [] }; },
    objectTypes: async () => ({ types: [{ name: "Book", icon: "book", folder: "Books", file_name: "{{title}}", properties: [{ key: "status", kind: "text" }] }] }) as never,
    previewTypeChange: async (path, to) => ({ id: "t1", from: path, to: `Books/${path.split("/").pop()}`, expected_revision: "1", frontmatter: { start_byte: 0, end_byte: 0, replacement: "" }, kept: [to], links: [] }),
    applyTypeChange: async (path, to, _, id) => { calls.push(`type ${path} ${to} ${id}`); return { id: "t1-done", files: [] }; },
    undoTypeChange: async (id) => { calls.push(`undo ${id}`); return { id, files: [] }; },
  };
  base.context.host = host;
  const moved = await base.wrote("move_folder", { path: "Projects", new_path: "Work/Projects" });
  const renamed = await base.wrote("rename_property", { from: "status", to: "state" });
  const typed = await base.wrote("change_note_type", { path: "Projects/Two", type: "Book" });
  assert.equal(moved.change.ask, true);
  assert.match(moved.change.preview.after, /^1 file in Work\/Projects$/);
  assert.equal(renamed.change.noOpen, true, "a rename over many files opens none of them");
  assert.equal(renamed.change.ask, true);
  assert.match(typed.result, /It is at Books\/Two\.md/);
  for (const card of [moved, renamed, typed]) await card.undo!();
  assert.deepEqual(calls, ["move Projects Work/Projects", "bulk b1", "type Projects/Two.md Book t1", "undo f1", "undo b1-done", "undo t1-done"]);
  await base.refused("move_folder", { path: "Projects", new_path: "Templates" }, /already there/);
  await base.refused("move_folder", { path: "Ghost", new_path: "Else" }, /no folder “Ghost”/);
  await base.refused("rename_property", { from: "color", to: "c" }, /Nothing uses the property “color”/);
  await base.refused("change_note_type", { path: "Plan", type: "Film" }, /no type “Film”\. The types are: Book/);
});

const TRIPS = `<!doctype html><title>Trips</title><main id="app"></main><script>frostflake.query.tasks();</script>
<script type="application/json" data-frostflake-state="ndjson">
{"id":"r1","ts":"2026-01-01T00:00:00Z","d":"test","v":1}
</script>
`;

test("a card follows its artifact, an older copy can be linked, and the model reads what runs", async () => {
  const { noteRun, noteRunError, clearArtifactRuns } = await import("../../../../packages/ui/src/artifact-runs.ts");
  const a = await agent({ ...FILES, "Pages/Trips.artifact.html": TRIPS });
  const layout = async () => (await a.host.hearthRead!())!.layout.cards as any[];

  const added = await a.wrote("add_home_card", { title: "Trips", path: "Trips" });
  assert.match(added.result, /follows Pages\/Trips\.artifact\.html: change that file and the card runs the new version.*try_card/);
  const [card] = await layout();
  assert.equal(card.follows, "Pages/Trips.artifact.html");
  assert.doesNotMatch((await a.host.hearthCardRead!(card.id)).source, /"r1"/, "the spare page has no saved data");

  // A copy from before: its page stays, and it is linked on request.
  await a.wrote("add_home_card", { title: "Old trips", html: TRIPS.replace("tasks", "search") });
  const old = (await layout())[1], page = (await a.host.hearthCardRead!(old.id)).source;
  assert.equal(old.follows, undefined);
  const linked = await a.wrote("add_home_card", { card: "Old trips", path: "Trips" });
  assert.equal((await layout())[1].follows, "Pages/Trips.artifact.html");
  assert.equal((await a.host.hearthCardRead!(old.id)).source, page);
  await a.refused("add_home_card", { card: "Old trips", path: "Trips" }, /follows Pages\/Trips\.artifact\.html already/);
  await linked.undo!();
  assert.equal((await layout())[1].follows, undefined, "undone");

  // What runs, from the window's own record.
  const file = await a.host.readArtifact!("Pages/Trips.artifact.html", { kind: "file" });
  assert.match(await a.run("read_home"), /"page":"follows Pages\/Trips\.artifact\.html","version":"[0-9a-f]{8}","state":"not run in this window yet"/);
  noteRun("Pages/Trips.artifact.html", file.trustRevision, "running");
  noteRunError("Pages/Trips.artifact.html", "Error: no such list (line 4 of the script)");
  noteRun("Pages/Trips.artifact.html", file.trustRevision, "stopped", "Stopped: its code worked for 5 seconds without a pause.");
  let [facts] = JSON.parse(await a.run("read_home"));
  assert.deepEqual([facts.state, facts.why, facts.errors[0].text], ["stopped", "Stopped: its code worked for 5 seconds without a pause.", "Error: no such list (line 4 of the script)"]);
  await a.wrote("replace_in_artifact", { path: "Trips", find: "query.tasks()", replace: "query.tasks({})" });
  [facts] = JSON.parse(await a.run("read_home"));
  assert.match(facts.newer, /the present one starts when Home is open/);
  assert.match(await a.text("Pages/Trips.artifact.html"), /"r1"/, "the saved data stays through an edit");
  clearArtifactRuns();

  await a.refused("try_card", { card: "Trips" }, /cannot be tried here/);
});

test("an argument a tool does not have is refused by name, and nothing is written", async () => {
  const a = await agent(), before = await a.text("Plan.md");
  await a.refused("add_task", { text: "Buy oats", note_path: "Plan" }, /add_task has no argument “note_path”, so nothing was done\. It takes: text, path/);
  assert.equal(await a.text("Plan.md"), before);
});

test("Home cards and pins are added, listed and taken away", async () => {
  const a = await agent();
  assert.equal(await a.run("read_home"), "Home has no cards.");
  const card = await a.wrote("add_home_card", { title: "Clock", html: "<!doctype html><title>Clock</title><p>12:00</p>" });
  assert.match(await a.run("read_home"), /"title":"Clock"/);
  await a.refused("add_home_card", { title: "", html: "<p>x</p>" }, /needs a title/);
  const removed = await a.wrote("remove_home_card", { card: "clock" });
  assert.equal(removed.change.ask, true);
  assert.equal(await a.run("read_home"), "Home has no cards.");
  await removed.undo!();
  assert.match(await a.run("read_home"), /Clock/);
  await a.refused("remove_home_card", { card: "Radio" }, /no card “Radio”\. The cards are: Clock/);
  assert.ok(card.change.page);
  // A saved artifact goes on Home as a copy, without the data it saved.
  const state = '<script type="application/json" data-frostflake-state="ndjson">';
  await a.wrote("create_artifact", { title: "Score", html: `<!doctype html><title>Score</title><p>0</p>${state}{"id":"a"}</script>` });
  const copied = await a.wrote("add_home_card", { title: "Score", path: "Score" });
  assert.equal(copied.change.page, `<!doctype html><title>Score</title><p>0</p>${state}</script>`);
  await a.refused("add_home_card", { title: "Radio", path: "Radio" }, /Radio/);

  assert.equal(await a.run("list_pins"), "Nothing is pinned.");
  await a.wrote("pin_note", { path: "Plan" });
  await a.wrote("pin_note", { path: "Flow", position: 1 });
  assert.match(await a.run("list_pins"), /"position":1,"path":"Flow\.md".*"position":2,"path":"Plan\.md"/);
  const unpinned = await a.wrote("unpin_note", { path: "Flow" });
  await unpinned.undo!();
  assert.match(await a.run("list_pins"), /"position":1,"path":"Flow\.md"/);
  await a.refused("pin_note", { path: "Plan" }, /already pinned/);
  await a.refused("unpin_note", { path: "Budget.csv" }, /not pinned|No note matches/);
});

test("an attached file or a text is saved into the vault, and a PDF is read", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 0, 1, 2]);
  const a = await agent(FILES, { files: () => [{ name: "photo.png", data: new Blob([bytes], { type: "image/png" }) }] });
  const saved = await a.wrote("import_attachment", { note: "Projects/One" });
  assert.match(saved.result, /It is at .*photo\.png/);
  assert.match(await a.text("Projects/One.md"), /!\[\[.*photo\.png\]\]\n$/);
  assert.ok((await a.text("Projects/One.md")).startsWith(FILES["Projects/One.md"] as string));
  const path = /It is at (.*photo\.png)\./.exec(saved.result)![1];
  assert.deepEqual([...(await a.store.read(path)).bytes], [...bytes]);
  await saved.undo!();
  assert.equal(await a.text("Projects/One.md"), FILES["Projects/One.md"]);
  await a.wrote("import_attachment", { text: "a;b\n", name: "data.txt", folder: "Files" });
  assert.equal(await a.text("Files/data.txt"), "a;b\n");
  await a.refused("import_attachment", { attachment: "cv.docx" }, /No attached file is named “cv\.docx”\. Attached: photo\.png/);
  await a.refused("import_attachment", { text: "x", name: "noextension" }, /extension/);

  assert.match(await a.run("read_pdf", { path: "report" }), /1 pages[\s\S]*Quarterly results are fine/);
  await a.refused("read_pdf", { path: "Plan" }, /No PDF matches “Plan”/);
  await a.refused("read_pdf", { path: "report", from_page: 4 }, /has 1 pages/);
});

test("undo takes back the latest change and asks when that removes a file", async () => {
  let undone = 0;
  const a = await agent(FILES, { lastChange: () => null });
  await a.refused("undo_last_change", {}, /no change of this chat/);
  a.context.lastChange = () => ({ title: "Create X.md", preview: { path: "X.md", before: "", after: "x" }, removes: true, takeBack: async () => { undone++; return null; } });
  const card = await a.wrote("undo_last_change");
  assert.match(card.result, /latest change of this chat that still stood is taken back/);
  assert.equal(card.change.ask, true);
  assert.equal(card.change.undoes, true);
  assert.equal(undone, 1);
});

test("read-only mode refuses every new write", async () => {
  const a = await agent(FILES, { mode: "read" });
  const was = await snapshot(a);
  for (const tool of MORE_TOOLS.filter((one) => one.write)) assert.match(await a.run(tool.spec.name, {}), /Writing is turned off/);
  assert.match(await a.run("undo_last_change"), /Writing is turned off/);
  assert.deepEqual(await snapshot(a), was);
  assert.equal(a.cards.length, 0);
});

test("a base gets computed columns, tells their values, and a function it does not know is refused", async () => {
  const a = await agent({ ...FILES, "Trips/Rome.md": "---\nstart: 2026-03-10\nend: 2026-03-14\n---\n# Rome\n", "Trips/Oslo.md": "---\nstart: 2026-04-01\nend: 2026-04-02\n---\n# Oslo\n" });
  const nights = "((date(end) - date(start)) / 86400000).round(0)";
  const made = await a.wrote("create_base", { title: "Trips", filters: ['file.inFolder("Trips")'], columns: ["file.name", "start"], formulas: { Nights: nights }, view_name: "All trips" });
  assert.match(made.result, /It is at Trips\.base and lists 2 notes in the view “All trips”\. Computed now: .*Rome\.md: Nights 4/);
  assert.match(await a.run("query_base", { path: "Trips" }), /"Nights":4/);
  const before = await a.text("Trips.base");
  const wider = await a.wrote("change_base", { path: "Trips", formulas: { Long: "if(formula.Nights > 2, \"yes\", \"no\")" } });
  assert.match(wider.result, /Oslo\.md: Nights 1, Long no/);
  assert.match(await a.text("Trips.base"), /name: All trips/);
  await a.wrote("change_base", { path: "Trips", formulas: { Long: "" } });
  assert.doesNotMatch(await a.text("Trips.base"), /Long/);
  assert.ok(before.includes("Nights"));
  await a.refused("change_base", { path: "Trips", formulas: { Bad: "DAYS(end, start)" } }, /cannot be shown: .*Nothing was written; load_tools with bases/);
});

test("a diagram that does not draw is refused before it is written, with the reason", async () => {
  const a = await agent();
  const bad = "# Trip\n\n```mermaid\nflowchart TD\n  A[Tent (two people)] --> B\n```\n";
  await a.refused("create_note", { title: "Trip", body: bad }, /“flowchart TD” cannot be drawn, so nothing was written: Parse error on line 2/);
  await a.refused("append_to_note", { path: "Plan", text: "```mermaid\nnonsense\n```" }, /cannot be drawn/);
  await a.refused("replace_in_note", { path: "Flow", find: "A[Start]", replace: "A[Start (x)]" }, /cannot be drawn/);
  await a.wrote("replace_in_note", { path: "Flow", find: "After.", replace: "Later." });
  await a.wrote("replace_in_note", { path: "Flow", find: "A[Start]", replace: 'A["Start (x)"]' });
  await a.refused("edit_diagram", { path: "Plan", operations: [{ op: "add_node" }] }, /has no Mermaid diagram\. To make one/);
  const callout = "> [!note] Way\n> ```mermaid\n> flowchart TD\n>   A --> B\n> ```\n";
  await a.wrote("append_to_note", { path: "Plan", text: callout });
});

test("a new file says where it is, and a note without a type is told how to get one", async () => {
  const a = await agent();
  assert.match((await a.wrote("create_note", { title: "Visit", folder: "Trips", body: "Text" })).result, /It is at Trips\/Visit\.md\./);
  assert.match((await a.wrote("create_canvas", { title: "Board", nodes: [{ id: "a", text: "One", x: 0, y: 0, width: 200, height: 80 }] })).result, /It is at Board\.canvas\./);
  await a.wrote("create_object_type", { name: "Trip", properties: [{ key: "status", kind: "text", choices: ["idea", "booked"] }] });
  await a.refused("change_note_type", { path: "Plan", type: "Trip" }, /has no type yet.*set_properties.*"type": "Trip"/);
});
