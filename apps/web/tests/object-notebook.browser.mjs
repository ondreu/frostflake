import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../package.json", import.meta.url));
const playwright = require("playwright");
const { createServer } = await import("vite");
const web = fileURLToPath(new URL("../", import.meta.url));
const browserArg = process.argv.indexOf("--browser");
const browserName = browserArg >= 0 ? process.argv[browserArg + 1]
  : process.argv.find((arg) => arg.startsWith("--browser="))?.slice("--browser=".length)
  ?? process.env.PKM_TEST_BROWSER ?? "chromium";
if (!playwright[browserName]) throw new Error(`Unknown browser ${browserName}`);
const wasmDir = process.env.PKM_WASM_DIR ? resolve(process.env.PKM_WASM_DIR) : join(web, "public");
// The build copies the release wasms to public/ under the short names; a
// checkout that builds the wasm crates directly has the `_web` outputs.
const wasmFiles = new Map([
  ["/pkm_web.wasm", ["pkm_web.wasm"]],
  ["/pkm_workflows.wasm", ["pkm_workflows.wasm", "pkm_workflows_web.wasm"]],
  ["/pkm_sheets.wasm", ["pkm_sheets.wasm", "pkm_sheets_web.wasm"]],
  ["/pkm_tables.wasm", ["pkm_tables.wasm", "pkm_tables_web.wasm"]],
]);
async function readWasm(names) {
  for (const name of names) {
    try { return await readFile(join(wasmDir, name)); } catch { /* try the next name */ }
  }
  return null;
}
const vite = await createServer({
  root: web,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [{
    name: "object-notebook-fixture",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url === "/object-notebook-fixture") {
          response.setHeader("Content-Type", "text/html");
          response.end("<!doctype html><title>Object notebook fixture</title>");
          return;
        }
        const names = wasmFiles.get(request.url);
        if (!names) return next();
        void readWasm(names).then((bytes) => {
          if (!bytes) return response.writeHead(404).end();
          response.setHeader("Content-Type", "application/wasm");
          response.end(bytes);
        }, next);
      });
    },
  }],
});

let browser;
try {
  await vite.listen();
  browser = await playwright[browserName].launch(browserName === "chromium" && process.env.PKM_BROWSER_EXECUTABLE
    ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE }
    : {});
  for (const kind of ["opfs", "indexeddb"]) {
    const page = await browser.newPage();
    try {
      await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/object-notebook-fixture`);
      const result = await page.evaluate(async (kind) => {
        const { loadCore } = await import("/src/core.ts");
        const { openStore } = await import("/src/storage.ts");
        const { browserHost } = await import("/src/browser-host.ts");
        const core = await loadCore("/pkm_web.wasm");
        const { store } = await openStore(core, kind, `object-probe-${crypto.randomUUID()}`);
        const host = browserHost(core, store);
        const encoder = new TextEncoder();
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        for (const file of await core.seedPlan("2026-12-20", true, false)) {
          await store.writeIf(file.path, encoder.encode(file.source), null);
        }
        const path = "Work/Experiment.md";
        const original = "\uFEFF---\r\ntype: Note # outside the usual folder\r\n---\r\nBody\r\n";
        await store.writeIf(path, encoder.encode(original), null);
        // The starting types record the kinds of their properties.
        const kindsBefore = decoder.decode(await store.readBytes(".obsidian/types.json"));
        const change = { action: "add", key: "score", kind: "number", preset: 3 };
        const preview = await host.previewSchemaChange("Note", change);
        const applied = await host.applySchemaChange("Note", change, preview.id);
        const edited = decoder.decode(await store.readBytes(path));
        const registry = JSON.parse(decoder.decode(await store.readBytes(".obsidian/types.json")));
        await host.undoSchemaChange(applied.id);
        const schemaRestored = decoder.decode(await store.readBytes(path)) === original;
        const rename = { action: "rename", key: "lead", to: "owner" };
        const renamePlan = await host.previewSchemaChange("Project", rename);
        const renamed = await host.applySchemaChange("Project", rename, renamePlan.id);
        const projectTemplate = decoder.decode(await store.readBytes("Templates/Project.md"));
        await host.undoSchemaChange(renamed.id);

        // The overview is reviewed like the notes: edited or created after the preview, it is not written over.
        const base = "Views/Projects.base";
        const seededBase = decoder.decode(await store.readBytes(base));
        const refused = [];
        for (const next of [rename, { action: "rename_type", to: "Plán", plural: "Plány" }]) {
          const start = seededBase + "# čí \"status\"\n";
          await store.put(base, encoder.encode(start));
          const plan = await host.previewSchemaChange("Project", next);
          const shown = plan.files.find((file) => file.path === base);
          await store.put(base, encoder.encode(start + "# mine\n"));
          const attempt = async (id) => {
            try { await host.applySchemaChange("Project", next, id); return "applied"; } catch (problem) { return problem.code; }
          };
          const edited = await attempt(plan.id);
          await store.remove(base);
          const without = await host.previewSchemaChange("Project", next);
          await store.put(base, encoder.encode(start));
          const created = await attempt(without.id);
          const kept = decoder.decode(await store.readBytes(base)) === start;
          // What the preview shows is what an unchanged overview gets.
          const again = await host.previewSchemaChange("Project", next);
          const done = await host.applySchemaChange("Project", next, again.id);
          const bytes = encoder.encode(start);
          const { start_byte, end_byte, replacement } = shown.splice ?? { start_byte: 0, end_byte: 0, replacement: "" };
          const planned = decoder.decode(bytes.slice(0, start_byte)) + replacement + decoder.decode(bytes.slice(end_byte));
          const landed = decoder.decode(await store.readBytes(shown.to ?? base)) === planned && planned !== start;
          await host.undoSchemaChange(done.id);
          refused.push({ edited, created, kept, landed, to: shown.to ?? null, absent: without.base_revision });
        }
        await store.put(base, encoder.encode(seededBase));

        const withAttachment = original + "[Manual](manual.pdf)\r\n";
        const canvas = '{"nodes":[{"id":"ref","type":"file","file":"Work/Experiment.md","x":0,"y":0,"width":200,"height":120}],"edges":[]}';
        const pinned = '{"pinned":["Work/Experiment.md"]}\n';
        await store.put(path, encoder.encode(withAttachment));
        await store.put("Work/manual.pdf", new Uint8Array([0, 255, 7]));
        await store.put("Diagram.canvas", encoder.encode(canvas));
        await store.put(".frostflake/pinned.json", encoder.encode(pinned));
        const mode = { mode: "template" };
        const movePlan = await host.previewTypeChange(path, "Person", mode);
        const moved = await host.applyTypeChange(path, "Person", mode, movePlan.id);
        const movedText = decoder.decode(await store.readBytes("People/Experiment.md"));
        const canvasText = decoder.decode(await store.readBytes("Diagram.canvas"));
        const pinnedText = decoder.decode(await store.readBytes(".frostflake/pinned.json"));
        await host.undoTypeChange(moved.id);
        return {
          kind: store.kind,
          notebook: await host.notebookKind(),
          edited,
          registry,
          registryRestored: decoder.decode(await store.readBytes(".obsidian/types.json")) === kindsBefore,
          restored: schemaRestored && decoder.decode(await store.readBytes(path)) === withAttachment,
          projectTemplate,
          refused,
          movedText,
          canvasText,
          pinnedText,
          canvasRestored: decoder.decode(await store.readBytes("Diagram.canvas")) === canvas,
          pinsRestored: decoder.decode(await store.readBytes(".frostflake/pinned.json")) === pinned,
        };
      }, kind);
      assert.equal(result.kind, kind);
      assert.equal(result.notebook, "objects");
      assert.equal(result.edited, "\uFEFF---\r\ntype: Note # outside the usual folder\r\nscore: 3\r\n---\r\nBody\r\n");
      assert.equal(result.registry.score, "number");
      assert.equal(result.registryRestored, true);
      assert.equal(result.restored, true);
      assert.match(result.projectTemplate, /owner: Person/);
      assert.deepEqual(result.refused, [null, "Views/Plány.base"].map((to) => ({ edited: "conflict", created: "conflict", kept: true, landed: true, to, absent: null })));
      assert.match(result.movedText, /\[Manual\]\(\.\.\/Work\/manual\.pdf\)/);
      assert.equal(JSON.parse(result.canvasText).nodes[0].file, "People/Experiment.md");
      assert.deepEqual(JSON.parse(result.pinnedText).pinned, ["People/Experiment.md"]);
      assert.equal(result.canvasRestored, true);
      assert.equal(result.pinsRestored, true);
      console.log(`${kind}: schema add and rename, linked type move and exact Undo passed`);
      const dates = await page.evaluate(async (kind) => {
        const { loadCore } = await import("/src/core.ts");
        const { openStore } = await import("/src/storage.ts");
        const { browserHost } = await import("/src/browser-host.ts");
        const core = await loadCore("/pkm_web.wasm");
        const { store } = await openStore(core, kind, `object-dates-${crypto.randomUUID()}`);
        const host = browserHost(core, store);
        const encoder = new TextEncoder();
        const text = async (path) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await store.readBytes(path));
        for (const file of await core.seedPlan("2026-12-20", true, false)) await store.writeIf(file.path, encoder.encode(file.source), null);
        const out = {};
        const insert = async (at, path, after, added) => {
          const note = await at.readNote(path);
          const byte = encoder.encode(note.source.slice(0, note.source.indexOf(after) + after.length)).length;
          return at.editNote({ path, revision: note.revision, patches: [{ startByte: byte, endByte: byte, replacement: added }] });
        };
        // Made here: both dates at once, and typing on is the same session.
        const made = await host.createObject({ type: "Idea", title: "Fresh" });
        out.made = await text(made.path);
        out.madeEdited = (await insert(host, made.path, "# Fresh", "!")).source;
        out.capture = await text((await host.captureNote({ title: "Thought", body: "x", source: "web" })).path);
        out.note = await text((await host.createNote({ title: "Plan" })).path);
        // An older note, edited twice, then by another device, then moved with its folder.
        const path = "Reading/Old é.md";
        out.original = "\uFEFF---\r\ntype: Idea\r\ncreated: 2020-05-05\r\nupdated: 2020-05-05 # when\r\n---\r\nBody é\r\n- [ ] Return it #task\r\n";
        await store.writeIf(path, encoder.encode(out.original), null);
        await host.readNote(path);
        out.opened = await text(path);
        out.first = (await insert(host, path, "Body é", " one")).source;
        out.stored = await text(path);
        out.second = (await insert(host, path, "Body é", ",")).source;
        out.later = out.second.replace(/updated: \S+/, "updated: 2099-01-01T00:00:00Z");
        await store.put(path, encoder.encode(out.later));
        out.afterSync = (await insert(host, path, "Body é", ";")).source;
        const plan = await host.planFolder({ kind: "move", path: "Reading", new_path: "Shelf" });
        await host.moveFolder(plan);
        out.moved = (await insert(host, "Shelf/Old é.md", "Body é", ".")).source;
        // A task taken out by a new window: the answer names the link where it is.
        await store.put("Shelf/Old é.md", encoder.encode(out.original.replace(/created[^]*when\r\n/, "")));
        const window = browserHost(core, store);
        const task = (await window.noteTasks(await text("Shelf/Old é.md"), "Shelf/Old é.md"))[0];
        const note = await window.readNote("Shelf/Old é.md");
        const converted = await window.convertTask({ ...task, path: note.path, revision: note.revision }, "convert-1");
        const again = await window.convertTask({ ...task, path: note.path, revision: note.revision }, "convert-1");
        const bytes = await store.readBytes(converted.note);
        out.link = new TextDecoder().decode(bytes.slice(converted.start_byte, converted.end_byte));
        out.sameAnswer = JSON.stringify(again) === JSON.stringify(converted);
        out.convertedNote = await text(converted.note);
        out.task = await text(converted.path);
        // A schema change writes every object, but it is no edit of them.
        await store.put("Shelf/Old é.md", encoder.encode(out.original));
        const change = { action: "add", key: "score", kind: "number", preset: 3 };
        const applied = await host.applySchemaChange("Idea", change, (await host.previewSchemaChange("Idea", change)).id);
        out.schema = await text("Shelf/Old é.md");
        await host.undoSchemaChange(applied.id);
        // A type without the property never gets it.
        const remove = { action: "remove", key: "updated" };
        await host.applySchemaChange("Idea", remove, (await host.previewSchemaChange("Idea", remove)).id);
        out.removed = (await insert(host, "Shelf/Old é.md", "Body é", "!")).source;
        await host.createObjectType({ name: "Wine", plural: "Wines", properties: [{ key: "grape", kind: "text" }] });
        await host.createObjectType({ name: "Cheese", plural: "Cheeses", properties: [], dates: ["created"] });
        const types = (await host.objectTypes()).types;
        out.types = ["Wine", "Cheese"].map((name) => types.find((type) => type.name === name).properties.filter((p) => p.auto).map((p) => p.key));
        out.overview = await text("Views/Wines.base").catch(() => "missing");
        return out;
      }, kind);
      const stamp = String.raw`20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d`;
      const written = (source, key) => new RegExp(`^${key}: "?(${stamp})"?$`, "m").exec(source.replaceAll("\r", ""))?.[1];
      for (const source of [dates.made, dates.capture, dates.note, dates.task]) {
        assert.ok(written(source, "created") && written(source, "updated"), source);
        assert.equal(source.match(/^created:/gm).length, 1);
      }
      // The edit may land in the next second, and says so in `updated`.
      const sameTime = (source) => source.replace(/^updated: .*$/m, "updated: now");
      assert.equal(sameTime(dates.madeEdited), sameTime(dates.made.replace("# Fresh", "# Fresh!")));
      assert.equal(dates.opened, dates.original);
      const time = new RegExp(`updated: (${stamp}) # when`).exec(dates.first)?.[1];
      assert.ok(time, dates.first);
      assert.equal(dates.first, dates.original.replace("updated: 2020-05-05", `updated: ${time}`).replace("Body é", "Body é one"));
      assert.equal(dates.stored, dates.first);
      assert.equal(dates.second, dates.first.replace("Body é", "Body é,"));
      assert.equal(dates.afterSync, dates.later.replace("Body é", "Body é;"));
      assert.equal(dates.moved, dates.afterSync.replace("Body é", "Body é."));
      assert.match(dates.link, /^(- )?\[\[[^\]]*Return it\]\]$/);
      assert.equal(dates.sameAnswer, true);
      assert.ok(written(dates.convertedNote, "updated"), dates.convertedNote);
      assert.match(dates.schema, /updated: 2020-05-05 # when/);
      assert.ok(!dates.removed.includes("updated"), dates.removed);
      assert.match(dates.removed, /created: 2020-05-05/);
      assert.deepEqual(dates.types, [["created", "updated"], ["created"]]);
      assert.match(dates.overview, /grape/);
      assert.doesNotMatch(dates.overview, /created|updated/);
      console.log(`${kind}: created and updated passed`);

      const bulk = await page.evaluate(async ({ kind, many }) => {
        const { loadCore } = await import("/src/core.ts");
        const { openStore } = await import("/src/storage.ts");
        const { browserHost } = await import("/src/browser-host.ts");
        const core = await loadCore("/pkm_web.wasm");
        const { store } = await openStore(core, kind, `object-bulk-${crypto.randomUUID()}`);
        const host = browserHost(core, store);
        const encoder = new TextEncoder();
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        const text = async (path) => { const bytes = await store.readBytes(path); return bytes && decoder.decode(bytes); };
        const files = {
          ".frostflake/notebook.json": JSON.stringify({ version: 1, kind: "objects" }),
          ".obsidian/types.json": '{\n  "mine": "text"\n}\n',
          "Templates/Book.md": '---\ntype: Book\nauthor: ""\nfrostflake:\n  plural: Books\n---\n# {{title}}\n',
          "Templates/Paper.md": '---\ntype: Paper\nwriter: ""\nfrostflake:\n  plural: Papers\n---\n# {{title}}\n',
          "Books/Dune.md": "\uFEFF---\r\ntype: Book\r\nauthor: Herbert # him\r\nodd:   1\r\n---\r\nSand é.\r\n",
          "Books/Dune 2.md": "---\ntype: Book\nauthor: Frank\ncreated: 1965-08-01\n---\nMore\n",
          "Papers/P.md": "---\ntype: Paper\nwriter: Ada\n---\nP\n",
          "Index.md": "[[Dune 2]] and [[Dune]]\r\n",
          "Map.canvas": '{"nodes":[{"id":"a","type":"file","file":"Books/Dune 2.md","x":0,"y":0,"width":9,"height":9}],"edges":[]}',
          ".frostflake/pinned.json": '{"pinned": ["Books/Dune 2.md"]}\n',
        };
        for (const [path, source] of Object.entries(files)) await store.writeIf(path, encoder.encode(source), null);
        const watched = [...Object.keys(files), "Novels/Dune.md", "Novels/Dune 2.md", "Books/P.md", "Templates/Novel.md", "Views/Novels.base", "Views/Books.base", ".trash/Books/Dune 2.md", ".trash-meta/Books/Dune 2.md.json"];
        const tree = async () => { const all = {}; for (const path of watched) all[path] = await text(path); return JSON.stringify(all); };
        const merge = (choices) => ({ action: "merge_objects", keep: "Books/Dune.md", other: "Books/Dune 2.md", choices });
        const changes = [
          { action: "add_dates", types: ["Book", "Paper"], keys: ["created", "updated"] },
          { action: "split_type", from: "Book", name: "Novel", plural: "Novels", select: { by: "folder", folder: "Books" } },
          { action: "merge_types", from: "Paper", into: "Book", mapping: { writer: "author" }, add: [] },
          merge({ author: "other" }),
        ];
        const refusal = async (run) => { try { await run(); return "applied"; } catch (problem) { return problem.code; } };
        const rounds = [];
        const before = await tree();
        for (const change of changes) {
          const plan = await host.previewBulkChange(change);
          const quiet = await tree() === before;
          const done = await host.applyBulkChange(change, plan.id);
          const after = JSON.parse(await tree());
          const again = JSON.stringify(await host.applyBulkChange(change, plan.id)) === JSON.stringify(done);
          await host.undoBulkChange(plan.id);
          const restored = await tree() === before;
          // Another device's edit after the preview: nothing is written over it.
          const late = await host.previewBulkChange(change);
          const touched = late.files.find((file) => file.expected_revision).path;
          const own = await store.readBytes(touched);
          await store.put(touched, encoder.encode(`${decoder.decode(own)} `));
          const stale = await refusal(() => host.applyBulkChange(change, late.id));
          await store.put(touched, own);
          // The same for files the change only reads.
          const unread = [];
          for (const path of ["Templates/Book.md", "Index.md", ".obsidian/types.json"]) {
            const seen = await host.previewBulkChange(change);
            const kept = await store.readBytes(path);
            await store.writeIf(path, encoder.encode(`${decoder.decode(kept)}\n`), core.revision(kept));
            unread.push(await refusal(() => host.applyBulkChange(change, seen.id)));
            await store.writeIf(path, kept, core.revision(await store.readBytes(path)));
          }
          rounds.push({ after, quiet, again, restored, stale, unread, untouched: await tree() === before });
        }
        const open = await host.previewBulkChange(merge({}));
        const undecided = await refusal(() => host.applyBulkChange(merge({}), open.id));

        // Many objects: the same checks, all or nothing.
        for (let from = 0; from < many; from += 500) {
          await Promise.all(Array.from({ length: Math.min(500, many - from) }, (_, index) => {
            const number = from + index;
            return store.writeIf(`Papers/Paper ${number}.md`, encoder.encode(`---\ntype: Paper\nwriter: W${number}\n---\nText é ${number} [[Dune 2]]\n`), null);
          }));
        }
        const times = [];
        const timed = async (run) => { const start = performance.now(); const value = await run(); return [value, Math.round(performance.now() - start)]; };
        for (const change of many ? [changes[0], changes[2], changes[3]] : []) {
          const [plan, preview] = await timed(() => host.previewBulkChange(change));
          const [, apply] = await timed(() => host.applyBulkChange(change, plan.id));
          const last = await text(`${change.action === "merge_types" ? "Books" : "Papers"}/Paper ${many - 1}.md`);
          const [, undo] = await timed(() => host.undoBulkChange(plan.id));
          times.push({ action: change.action, files: plan.files.length, preview, apply, undo, last, back: await text(`Papers/Paper ${many - 1}.md`) });
        }
        return { rounds, times, undecided, differences: open.differences.map(({ key }) => key) };
      }, { kind, many: Number(process.env.PKM_BULK_OBJECTS ?? 300) });
      for (const round of bulk.rounds) {
        assert.deepEqual([round.quiet, round.again, round.restored, round.stale, round.untouched], [true, true, true, "conflict", true]);
        assert.deepEqual(round.unread, ["conflict", "conflict", "conflict"]);
      }
      assert.equal(bulk.undecided, "undecided");
      assert.deepEqual(bulk.differences, ["author"]);
      const [dated, split, types, merged] = bulk.rounds.map(({ after }) => after);
      assert.equal(dated["Books/Dune 2.md"], "---\ntype: Book\nauthor: Frank\ncreated: 1965-08-01\nupdated:\n---\nMore\n");
      assert.match(split["Novels/Dune.md"], /type: Novel\r\n/);
      assert.equal(split["Books/Dune.md"], null);
      assert.match(split["Map.canvas"], /Novels\/Dune 2.md/);
      assert.ok(split["Templates/Novel.md"] && split["Views/Novels.base"]);
      assert.equal(types["Books/P.md"], "---\ntype: Book\nauthor: Ada\n---\nP\n");
      // The same bytes as the native test in crates/pkm-vault-fs/tests/bulk_changes.rs.
      assert.equal(merged["Books/Dune.md"], "\uFEFF---\r\ntype: Book\r\nauthor: Frank\r\nodd:   1\r\n# him\r\ncreated: 1965-08-01\r\n---\r\nSand é.\r\n\r\nMore\r\n");
      assert.equal(merged["Index.md"], "[[Dune]] and [[Dune]]\r\n");
      assert.equal(merged["Books/Dune 2.md"], null);
      assert.equal(merged[".trash/Books/Dune 2.md"], "---\ntype: Book\nauthor: Frank\ncreated: 1965-08-01\n---\nMore\n");
      assert.match(merged[".trash-meta/Books/Dune 2.md.json"], /"original_path":"Books\/Dune 2.md"/);
      assert.match(merged["Map.canvas"], /Books\/Dune.md/);
      assert.match(merged[".frostflake/pinned.json"], /Books\/Dune.md/);
      for (const round of bulk.times) {
        assert.notEqual(round.last, round.back);
        assert.match(round.back, /^---\ntype: Paper\nwriter: W\d+\n---\nText é \d+ \[\[Dune 2\]\]\n$/);
        console.log(kind, round.action, `${round.files} files`, `preview ${round.preview} ms, apply ${round.apply} ms, undo ${round.undo} ms`);
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
}
