import assert from "node:assert/strict";
import { test } from "node:test";
import { createFileTemplate, fileFromTemplate, filledText, ownTemplate, templatesOfKind } from "../src/file-templates.ts";
import type { NoteHost } from "../src/host.ts";
import { arrangementText, PLAIN, readArrangement, withLook } from "../src/object-look.ts";
import { newMenuEntries } from "../src/object-shell-model.ts";
import { sampleNow } from "../src/template-variables.ts";

const paths = ["Templates/Budget.csv", "Templates/Canvas.canvas", "Templates/Board.canvas", "Templates/Table.csv", "Templates/Drawing.excalidraw.md"];

test("the template called after its kind comes first, or the one that was chosen", () => {
  assert.deepEqual(templatesOfKind("canvases", paths), ["Templates/Canvas.canvas", "Templates/Board.canvas"]);
  assert.deepEqual(templatesOfKind("canvases", paths, "Templates/Board.canvas"), ["Templates/Board.canvas", "Templates/Canvas.canvas"]);
  assert.deepEqual(templatesOfKind("canvases", paths, "Templates/Gone.canvas")[0], ownTemplate("canvases"));
  assert.deepEqual(templatesOfKind("drawings", paths), ["Templates/Drawing.excalidraw.md"]);
  assert.deepEqual(templatesOfKind("artifacts", paths), []);
});

test("the chosen default is kept with the look, and leaves with it", () => {
  const chosen = withLook(withLook(PLAIN, "tables", { color: "rose" }), "tables", { template: "Templates/Budget.csv" });
  assert.deepEqual(readArrangement(arrangementText(null, chosen)), chosen);
  assert.deepEqual(withLook(chosen, "tables", { template: null }).looks.tables, { color: "rose" });
  assert.equal(readArrangement(arrangementText(arrangementText(null, chosen), withLook(chosen, "tables", { template: null }))).looks.tables?.template, undefined);
});

test("variables are filled in where they fit, and nothing else changes", () => {
  const sample = { ...sampleNow("Canvas", "Plan"), now: new Date(2026, 2, 7, 9, 5) };
  assert.equal(filledText('{"text":"{{date}} {{title}} {{own}}"}', sample), '{"text":"2026-03-07 Plan {{own}}"}');
  assert.equal(filledText('{"text":"{{title}}"}', { ...sample, title: 'A "b"' }), '{"text":"{{title}}"}', "a quote would end the text");
  assert.equal(filledText("a,{{title}}", { ...sample, title: "b,c" }, /[",\n]/), "a,{{title}}", "a comma would make a column");
});

function vault(files: Record<string, string>) {
  const written = new Map(Object.entries(files));
  const host = {
    readNote: async (path: string) => { if (!written.has(path)) throw { code: "not_found" }; return { path, source: written.get(path)!, revision: "1" }; },
    importAttachment: async ({ bytes, name, folder }: { bytes: Uint8Array; name: string; folder?: string }) => {
      const path = `${folder ?? "Canvases"}/${name}`;
      written.set(path, new TextDecoder().decode(bytes));
      return { path, embed: "" };
    },
    createCompanion: async (path: string, source: string) => { const at = path.replace(/([^/]+)$/, ".$1.properties.md"); written.set(at, source); return { path: at, source, revision: "1" }; },
  } as unknown as NoteHost;
  return { host, written };
}

test("a new file has what its template holds, its properties too", async () => {
  const { host, written } = vault({ "Templates/Canvas.canvas": '{"nodes":[1]}', "Templates/.Canvas.canvas.properties.md": "---\nstatus: open\n---\n", "Templates/Board.canvas": "{}" });
  const path = await fileFromTemplate(host, "canvases", "Templates/Canvas.canvas");
  assert.equal(path, "Canvases/New canvas.canvas");
  assert.equal(written.get(path), '{"nodes":[1]}');
  assert.equal(written.get("Canvases/.New canvas.canvas.properties.md"), "---\nstatus: open\n---\n");
  written.delete("Canvases/.New canvas.canvas.properties.md");
  await fileFromTemplate(host, "canvases", "Templates/Board.canvas");
  assert.ok(!written.has("Canvases/.New canvas.canvas.properties.md"), "none when the template has none");
  assert.equal(await createFileTemplate(host, "canvases", "Trip", "Templates/Canvas.canvas"), "Templates/Trip.canvas");
  assert.equal(written.get("Templates/.Trip.canvas.properties.md"), "---\nstatus: open\n---\n");
});

test("New offers the further templates right after their kind", () => {
  const entries = newMenuEntries([], null, { drawing: true, files: true, templates: { canvas: ["Templates/Board.canvas"] } });
  const at = entries.findIndex(({ kind }) => kind === "canvas");
  assert.deepEqual(entries.slice(at, at + 2).map(({ label, ...entry }) => [label, "template" in entry ? entry.template : undefined]), [["Canvas", undefined], ["Board", "Templates/Board.canvas"]]);
});
