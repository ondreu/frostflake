import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCENE_SOURCE, createDrawing, drawingAttemptName, drawingName, initialScene, isDrawingPath, joinPath,
  drawingNameFor, afterMove, dropKeptDrawings, holdDrawing, keepDrawing, keptDrawing, keptState, newDrawingName, parseScene, pictureBackground, pictureParts, sceneForSave, setDrawingVault, withDrawingDeleted, withDrawingSaved, withFolderSaved,
} from "../src/drawing-model.ts";
import type { Snapshot } from "../src/host.ts";

test("drawing paths and names: both Obsidian forms, and the default name of a new drawing", () => {
  assert.equal(isDrawingPath("Pump.excalidraw.md"), true);
  assert.equal(isDrawingPath("Folder/Pump.excalidraw"), true);
  assert.equal(isDrawingPath("Pump.md"), false);
  assert.equal(drawingName("Folder/Pump.excalidraw.md"), "Pump");
  assert.equal(drawingName("Pump.excalidraw"), "Pump");
  assert.equal(drawingName("Pump.md"), "Pump.md");

  // Local time, two-digit fields, the plugin's default prefix.
  const name = newDrawingName(new Date(2026, 11, 10, 9, 5, 7));
  assert.equal(name, "Drawing 2026-12-10 09.05.07.excalidraw.md");
  assert.equal(drawingAttemptName(name, 1), name);
  assert.equal(drawingAttemptName(name, 2), "Drawing 2026-12-10 09.05.07 2.excalidraw.md");
  assert.equal(drawingAttemptName(name, 3), "Drawing 2026-12-10 09.05.07 3.excalidraw.md");

  assert.equal(joinPath("Excalidraw", name), `Excalidraw/${name}`);
  assert.equal(joinPath("/Sketches/", name), `Sketches/${name}`);
  assert.equal(joinPath("", name), name);
  assert.equal(joinPath("  ", name), name);
});

const SCENE = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "https://excalidraw.com",
  elements: [
    { id: "a", type: "rectangle", isDeleted: false },
    { id: "b", type: "text", isDeleted: true },
  ],
  appState: { theme: "dark", viewBackgroundColor: "#eeeeee", gridSize: null, zoom: { value: 1 } },
  files: {},
});

test("a scene is parsed for the editor, and shown in the app's theme with the file's own theme kept", () => {
  const scene = parseScene(SCENE);
  assert.equal(scene.source, "https://excalidraw.com");
  assert.equal(scene.elements.length, 2);
  const start = initialScene(scene, "light");
  assert.equal(start.appState.theme, "light");
  assert.equal(start.appState.viewBackgroundColor, "#eeeeee");
  assert.equal(start.scrollToContent, true);
  // The file keeps its own theme, which the editor never writes back.
  const saved = sceneForSave(scene, { elements: start.elements, appState: { ...start.appState, theme: "light" }, files: {} });
  assert.equal((saved.appState as Record<string, unknown>).theme, "dark");

  assert.throws(() => parseScene("{}"), /no elements/);
  assert.throws(() => parseScene("[1]"), /no elements/);
  assert.throws(() => parseScene("{nope"), /not valid JSON/);
  assert.equal(parseScene(JSON.stringify({ elements: [] })).source, DEFAULT_SCENE_SOURCE);
});

test("new shapes start as architect, solid, bold and round, unless the file says otherwise; the file is not told", () => {
  const scene = parseScene(SCENE);
  const { appState } = initialScene(scene, "light");
  assert.deepEqual([appState.currentItemRoughness, appState.currentItemFillStyle, appState.currentItemStrokeStyle, appState.currentItemStrokeWidth, appState.currentItemRoundness],
    [0, "solid", "solid", 2, "round"]);
  assert.equal(initialScene({ ...scene, appState: { currentItemRoughness: 2 } }, "light").appState.currentItemRoughness, 2);
  const saved = sceneForSave(scene, { elements: scene.elements, appState, files: {} });
  assert.equal(Object.keys(saved.appState as object).some((key) => key.startsWith("currentItem")), false);
});

test("a save keeps the file's theme and deleted elements, and takes the background from Excalidraw", () => {
  const scene = parseScene(SCENE);
  const current = {
    elements: [{ id: "a", type: "ellipse", isDeleted: false }, { id: "b", type: "text", isDeleted: true }],
    appState: { viewBackgroundColor: "#ffffff", gridSize: 20, theme: "light", scrollX: 40, zoom: { value: 2 } },
    files: { f1: { mimeType: "image/png" } },
  };
  const saved = sceneForSave(scene, current);
  assert.equal(saved.type, "excalidraw");
  assert.equal(saved.version, 2);
  assert.equal(saved.source, "https://excalidraw.com");
  assert.deepEqual(saved.elements, current.elements);
  assert.deepEqual(saved.files, { f1: { mimeType: "image/png" } });
  // Background and grid from Excalidraw; theme and zoom stay the file's.
  assert.deepEqual(saved.appState, { theme: "dark", viewBackgroundColor: "#ffffff", gridSize: 20, zoom: { value: 1 } });
  // A grid that Excalidraw leaves unset is saved as null.
  const noGrid = sceneForSave(scene, { ...current, appState: { viewBackgroundColor: "#eeeeee" } });
  assert.equal((noGrid.appState as Record<string, unknown>).gridSize, null);
});

test("a new drawing takes the plugin's name, or the next free suffix; other failures are not retried", async () => {
  const taken = new Set([
    "Excalidraw/Drawing 2026-12-10 09.05.07.excalidraw.md",
    "Excalidraw/Drawing 2026-12-10 09.05.07 2.excalidraw.md",
  ]);
  const host = {
    createDrawing: async (path: string) => {
      if (taken.has(path)) throw { kind: "failed", code: "exists", message: "taken" };
      return { path, source: "", revision: "r1" };
    },
  };
  const made = await createDrawing(host as never, "Excalidraw", newDrawingName(new Date(2026, 11, 10, 9, 5, 7)));
  assert.equal(made.path, "Excalidraw/Drawing 2026-12-10 09.05.07 3.excalidraw.md");

  const disk = { createDrawing: async () => { throw { kind: "failed", code: "storage_failed", message: "full" }; } };
  await assert.rejects(createDrawing(disk as never, ""), (error: { code: string }) => error.code === "storage_failed");
  await assert.rejects(createDrawing({} as never, ""), (error: { code: string }) => error.code === "read_only");
});

test("a drawing made in a note is named after the note, and its name fits a link and a disk", async () => {
  assert.equal(drawingNameFor("Work/Pump.md"), "Pump – drawing.excalidraw.md");
  assert.equal(drawingNameFor("Čerpadlo 2.md"), "Čerpadlo 2 – drawing.excalidraw.md");
  assert.equal(drawingNameFor("C# [draft] | A^2.md"), "C draft A 2 – drawing.excalidraw.md");
  assert.equal(drawingNameFor("##.md"), "Drawing.excalidraw.md");
  assert.ok(new TextEncoder().encode(drawingNameFor(`${"😀".repeat(200)}.md`)).length < 240);
  const host = { createDrawing: async (path: string) => {
    if (path === "Excalidraw/Pump – drawing.excalidraw.md") throw { kind: "failed", code: "exists" };
    return { path, source: "", revision: "r1" };
  } };
  assert.equal((await createDrawing(host as never, "Excalidraw", drawingNameFor("Pump.md"))).path, "Excalidraw/Pump – drawing 2.excalidraw.md");
});

test("a picture takes only plain colours from the file, no links and no image from the network", () => {
  const evil = 'url(https://example.invalid/x)';
  const shown = pictureParts({
    elements: [{ id: "a", type: "rectangle", strokeColor: evil, backgroundColor: 'red" onload="x', link: "https://example.invalid" },
      { id: "b", type: "line", strokeColor: "#e03131", backgroundColor: "rgba(1, 2, 3, 0.5)" }, { id: "c", isDeleted: true }],
    files: { one: { dataURL: "data:image/png;base64,AA" }, two: { dataURL: "https://example.invalid/i.png" } },
  });
  assert.deepEqual(shown.elements.map((item) => [item.id, item.strokeColor, item.backgroundColor, item.link]),
    [["a", "#1e1e1e", "transparent", null], ["b", "#e03131", "rgba(1, 2, 3, 0.5)", null]]);
  assert.deepEqual(Object.keys(shown.files), ["one"]);
  assert.equal(pictureBackground({ appState: { viewBackgroundColor: evil } }), "#ffffff");
  assert.equal(pictureBackground({ appState: { viewBackgroundColor: "#eeeeee" } }), "#eeeeee");
});

test("a file moves with the snapshot its open drawing saved, and without one as it is", async () => {
  const saved = { path: "a.excalidraw.md", revision: "2", source: "" } as Snapshot;
  const seen: (string | undefined)[] = [];
  const move = async (from?: Snapshot) => { seen.push(from?.revision); return { ...saved, path: "b.excalidraw.md" }; };
  const release = holdDrawing(saved.path, async (change) => { await change(saved); });
  await withDrawingSaved(saved.path, move);
  await withDrawingSaved("other.md", move);
  release();
  await withDrawingSaved(saved.path, move);
  assert.deepEqual(seen, ["2", undefined, undefined]);
});

test("a drawing kept as the page closed is saved, dropped or asked about", () => {
  const file = parseScene(SCENE);
  const mine = JSON.stringify({ ...JSON.parse(SCENE), elements: [...file.elements, { id: "new" }] });
  assert.equal(keptState({ revision: "1", scene: SCENE }, "2", file), "saved");
  assert.equal(keptState({ revision: "1", scene: mine }, "1", file), "save");
  assert.equal(keptState({ revision: "1", scene: mine }, "2", file), "conflict");
});

/** A stand-in for the device's storage: its keys are its own properties, as in a browser. */
function deviceStorage(): Record<string, string> {
  const store = Object.create({
    getItem(this: Record<string, string>, key: string) { return this[key] ?? null; },
    setItem(this: Record<string, string>, key: string, value: string) { this[key] = value; },
    removeItem(this: Record<string, string>, key: string) { delete this[key]; },
  }) as Record<string, string>;
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  return store;
}
const COPY = { revision: "1", scene: SCENE };

test("a kept copy follows a move or a folder's move, and nothing stays under the old path", async () => {
  const store = deviceStorage();
  setDrawingVault("v");
  keepDrawing("v", "A/a.excalidraw.md", COPY);
  await withDrawingSaved("A/a.excalidraw.md", async () => ({ path: "B/a.excalidraw.md" }));
  assert.deepEqual(Object.keys(store), ["pkm.drawing.v.B/a.excalidraw.md"]);
  await withFolderSaved("B", "C/B", async () => {});
  assert.deepEqual(keptDrawing("v", "C/B/a.excalidraw.md"), COPY);
  assert.equal(Object.keys(store).length, 1);
  // A move that is refused moves nothing.
  await assert.rejects(withDrawingSaved("C/B/a.excalidraw.md", async () => { throw new Error("taken"); }));
  await assert.rejects(withFolderSaved("C", "D", async () => { throw new Error("taken"); }));
  assert.deepEqual(keptDrawing("v", "C/B/a.excalidraw.md"), COPY);
});

test("a move that fails after the file has moved takes the kept copy and the open drawing along", async () => {
  deviceStorage();
  setDrawingVault("v");
  keepDrawing("v", "A/a.excalidraw.md", COPY);
  let open: unknown = "A/a.excalidraw.md";
  const release = holdDrawing("A/a.excalidraw.md", async (change) => { open = await change(); });
  const late = { kind: "failed", code: "link_update_failed", message: "The links could not be updated." };
  await assert.rejects(withDrawingSaved("A/a.excalidraw.md", async () => { throw afterMove(late, "B/a.excalidraw.md"); }),
    (error) => error === late);
  release();
  assert.deepEqual(open, { path: "B/a.excalidraw.md" });
  assert.equal(keptDrawing("v", "A/a.excalidraw.md"), null, "nothing stays under the old path");
  assert.deepEqual(keptDrawing("v", "B/a.excalidraw.md"), COPY);
  // The same for a delete whose file is in the Trash already.
  await assert.rejects(withDrawingDeleted("B/a.excalidraw.md", async () => { throw afterMove({ ...late }, ".trash/a.excalidraw.md"); }));
  assert.equal(keptDrawing("v", "B/a.excalidraw.md"), null);
});

test("deleting a drawing, a folder or a vault deletes its kept copies and no others", async () => {
  const store = deviceStorage();
  setDrawingVault("v");
  for (const path of ["a.excalidraw.md", "F/b.excalidraw.md", "Folder/c.excalidraw.md"]) keepDrawing("v", path, COPY);
  keepDrawing("other", "a.excalidraw.md", COPY);
  await assert.rejects(withDrawingDeleted("a.excalidraw.md", async () => { throw new Error("conflict"); }));
  assert.ok(keptDrawing("v", "a.excalidraw.md"), "a refused delete keeps it");
  await withDrawingDeleted("a.excalidraw.md", async () => {});
  await withFolderSaved("F", null, async () => {});
  assert.deepEqual(Object.keys(store), ["pkm.drawing.v.Folder/c.excalidraw.md", "pkm.drawing.other.a.excalidraw.md"]);
  dropKeptDrawings("v");
  assert.deepEqual(Object.keys(store), ["pkm.drawing.other.a.excalidraw.md"]);
});

test("every drawing open in a folder is saved before the folder changes, and told where it is", async () => {
  deviceStorage();
  const seen: string[] = [];
  const hold = (name: string) => holdDrawing(name, async (change, anyway) => {
    seen.push(`save ${name}${anyway ? " anyway" : ""}`);
    const moved = await change();
    seen.push(`${name} -> ${moved?.path ?? "gone"}`);
  });
  const release = [hold("F/a.excalidraw.md"), hold("F/G/b.excalidraw.md"), hold("Else/c.excalidraw.md")];
  assert.equal(await withFolderSaved("F", "H", async () => { seen.push("move"); return 7; }), 7);
  assert.deepEqual(seen.splice(0).sort(), ["F/G/b.excalidraw.md -> H/G/b.excalidraw.md", "F/a.excalidraw.md -> H/a.excalidraw.md", "move", "save F/G/b.excalidraw.md", "save F/a.excalidraw.md"]);
  await withFolderSaved("F/G", null, async () => {});
  assert.deepEqual(seen, ["save F/G/b.excalidraw.md anyway", "F/G/b.excalidraw.md -> gone"]);
  for (const each of release) each();
});
