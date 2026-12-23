// Drawing helpers that need no React, so `node --test` runs them: the file
// names of drawings, creating one, the scene the editor loads, and the scene
// it saves. The file format itself is the shared core's; this module only
// moves the scene JSON between the file and Excalidraw.

import { color } from "./excalidraw.ts";
import type { NoteHost, Snapshot } from "./host";

/** An Excalidraw drawing: an Obsidian `.excalidraw.md` note or a plain `.excalidraw` JSON file. */
export function isDrawingPath(path: string): boolean {
  return /\.excalidraw(\.md)?$/i.test(path);
}

/** The name a drawing shows as: `Pump.excalidraw.md` is `Pump`. */
export function drawingName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.excalidraw(\.md)?$/i, "");
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The default name of a new drawing, as the Obsidian Excalidraw plugin
 * writes it: `Drawing YYYY-MM-DD HH.mm.ss.excalidraw.md`, in local time.
 */
export function newDrawingName(now: Date): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  return `Drawing ${day} ${time}.excalidraw.md`;
}

/**
 * The name of a drawing made in a note: `Pump.md` gives `Pump – drawing.excalidraw.md`.
 * What a wikilink cannot hold is left out, and a long title is cut so that the name fits every disk.
 */
export function drawingNameFor(notePath: string): string {
  const title = (notePath.split("/").pop() ?? "").replace(/\.md$/i, "").replace(/[#^[\]|]/g, " ").replace(/\s+/g, " ").trim();
  const short = [...title].slice(0, 50).join("").trim();
  return `${short ? `${short} – drawing` : "Drawing"}.excalidraw.md`;
}

/** The name for attempt `attempt` (1 is the plain name): ` 2`, ` 3`, ... before `.excalidraw.md`. */
export function drawingAttemptName(name: string, attempt: number): string {
  if (attempt <= 1) return name;
  return name.replace(/\.excalidraw\.md$/i, ` ${attempt}.excalidraw.md`);
}

/** A vault path in `folder` (`""` is the vault root); slashes at the ends of the folder are dropped. */
export function joinPath(folder: string, name: string): string {
  const clean = folder.trim().replace(/^\/+|\/+$/g, "");
  return clean ? `${clean}/${name}` : name;
}

/** Attempts at a free name before giving up; a note with this many drawings is unlikely. */
const CREATE_ATTEMPTS = 50;

/**
 * Creates a drawing in `folder` ("" is the vault root) and returns its
 * snapshot. A taken name (`exists`, or `equivalent_exists` on a case-insensitive
 * disk) tries the next suffix; any other failure is thrown as it is.
 */
export async function createDrawing(host: NoteHost, folder: string, name = newDrawingName(new Date())): Promise<Snapshot> {
  if (!host.createDrawing) throw { kind: "failed", code: "read_only", message: "This app cannot create drawings." };
  const create = host.createDrawing.bind(host);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await create(joinPath(folder, drawingAttemptName(name, attempt)));
    } catch (error) {
      const failure = error as { kind?: string; code?: string } | null;
      const taken = failure?.kind === "failed" && (failure.code === "exists" || failure.code === "equivalent_exists");
      if (!taken || attempt >= CREATE_ATTEMPTS) throw error;
    }
  }
}

/** Excalidraw reads its font folder from this at run time: the app's own origin, so the CSP stays `font-src 'self'`. */
export function loadExcalidrawFonts(): void {
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL(".", document.baseURI).href;
}

/** Says that a drawing was saved, so that a note that shows it draws it again. */
export const drawingSaves = new EventTarget();
export const drawingSaved = (path: string) => drawingSaves.dispatchEvent(new CustomEvent("saved", { detail: path }));

/** Where a file is after a change: with its bytes when the change gives them, or null when it is deleted. */
type Moved = { path: string; source?: string } | null;
type FileChange<T extends Moved = Moved> = (saved?: Snapshot) => Promise<T>;
/**
 * How an open drawing lets something else change its file: it saves what is
 * drawn, waits for the change, and goes on at the new place. `anyway` also
 * runs a change when the drawing cannot be saved.
 */
export type HoldDrawing = (change: FileChange, anyway?: boolean) => Promise<void>;

/** The drawings open in an editor, by path; one that has closed stays until its last save is done. */
const openDrawings = new Map<string, HoldDrawing>();

/** Announces an open drawing; returns how to take that back. */
export function holdDrawing(path: string, hold: HoldDrawing): () => void {
  openDrawings.set(path, hold);
  return () => { if (openDrawings.get(path) === hold) openDrawings.delete(path); };
}

/** A failure that came after the file had already moved: it says where the file is now. */
export const afterMove = (error: unknown, to: string): object => Object.assign(error instanceof Object ? error : new Error(String(error)), { moved_to: to });
function movedTo(error: unknown): string | null {
  const to = (error as { moved_to?: unknown } | null)?.moved_to;
  return typeof to === "string" ? to : null;
}

/**
 * Moves, renames or processes a file. An open drawing first saves what is
 * drawn, and gives the snapshot that holds it; it throws when that cannot be
 * saved. A copy kept on this device goes along, also when the file moved and
 * what comes after the move failed.
 */
export async function withDrawingSaved<T extends { path: string }>(path: string, change: FileChange<T>): Promise<T> {
  const hold = openDrawings.get(path);
  let result!: T;
  let problem: { error: unknown } | null = null;
  const run = async (saved?: Snapshot): Promise<{ path: string; source?: string }> => {
    try {
      return (result = await change(saved));
    } catch (error) {
      const to = movedTo(error);
      if (to === null) throw error;
      problem = { error };
      return { path: to };
    }
  };
  let moved!: { path: string };
  if (hold) await hold(async (saved) => (moved = await run(saved)));
  else moved = await run();
  moveKept(path, moved.path);
  if (problem) throw (problem as { error: unknown }).error;
  return result;
}

/** Deletes a file, with what is drawn in it so far; a copy kept on this device goes too. */
export async function withDrawingDeleted<T>(path: string, change: (saved?: Snapshot) => Promise<T>): Promise<T> {
  const hold = openDrawings.get(path);
  let result!: T;
  let problem: { error: unknown } | null = null;
  const run = async (saved?: Snapshot): Promise<null> => {
    try {
      result = await change(saved);
    } catch (error) {
      // In the Trash already: only what comes after it failed.
      if (movedTo(error) === null) throw error;
      problem = { error };
    }
    return null;
  };
  if (hold) await hold(run, true);
  else await run();
  dropKeptDrawing(openVault, path);
  if (problem) throw (problem as { error: unknown }).error;
  return result;
}

/** The same for a whole folder: `to` is its new path, or null when it is deleted. */
export async function withFolderSaved<T>(from: string, to: string | null, change: () => Promise<T>): Promise<T> {
  let result!: T;
  let run = async () => { result = await change(); };
  for (const [path, hold] of openDrawings) {
    if (!path.startsWith(`${from}/`)) continue;
    const next = run;
    run = () => hold(async () => {
      await next();
      return to === null ? null : { path: to + path.slice(from.length) };
    }, to === null);
  }
  await run();
  for (const path of keptPaths(openVault)) {
    if (!path.startsWith(`${from}/`)) continue;
    if (to === null) dropKeptDrawing(openVault, path);
    else moveKept(path, to + path.slice(from.length));
  }
  return result;
}

/**
 * A drawing the page closed on before its save was done. A closing page has
 * no time for a save, only for this device's own storage.
 */
export type KeptDrawing = { revision: string; scene: string };
const keptKey = (vault: string, path: string) => `pkm.drawing.${vault}.${path}`;

/** False when the device has no room or no storage. */
export function keepDrawing(vault: string | undefined, path: string, kept: KeptDrawing | null): boolean {
  if (!vault) return false;
  try {
    if (kept) localStorage.setItem(keptKey(vault, path), JSON.stringify(kept));
    else localStorage.removeItem(keptKey(vault, path));
    return true;
  } catch { return false; }
}
export function keptDrawing(vault: string | undefined, path: string): KeptDrawing | null {
  if (!vault) return null;
  try {
    const kept = JSON.parse(localStorage.getItem(keptKey(vault, path)) ?? "null") as KeptDrawing | null;
    return typeof kept?.revision === "string" && typeof kept.scene === "string" ? kept : null;
  } catch { return null; }
}

/** The vault on the screen: moves and deletes look for kept copies there. */
let openVault: string | undefined;
export const setDrawingVault = (vault: string | undefined): void => { openVault = vault; };

function keptPaths(vault: string | undefined): string[] {
  if (!vault) return [];
  try {
    const start = keptKey(vault, "");
    return Object.keys(localStorage).filter((key) => key.startsWith(start)).map((key) => key.slice(start.length));
  } catch { return []; }
}
export const dropKeptDrawing = (vault: string | undefined, path: string): void => { keepDrawing(vault, path, null); };
/** A deleted vault leaves no drawing behind on this device. */
export const dropKeptDrawings = (vault: string): void => { for (const path of keptPaths(vault)) dropKeptDrawing(vault, path); };

/** A kept copy follows its file: what is in it is not saved anywhere else. */
function moveKept(from: string, to: string): void {
  const kept = from === to ? null : keptDrawing(openVault, from);
  // Without room for it at the new place it stays, rather than lose the drawing.
  if (kept && keepDrawing(openVault, to, kept)) dropKeptDrawing(openVault, from);
}

/** What to do with a kept drawing: it is in the file already, it can be saved, or the file has changed since. */
export function keptState(kept: KeptDrawing, revision: string, file: DrawingScene): "saved" | "save" | "conflict" {
  const mine = parseScene(kept.scene);
  const shown = (scene: DrawingScene) => JSON.stringify([scene.elements, scene.appState.viewBackgroundColor]);
  return shown(mine) === shown(file) ? "saved" : kept.revision === revision ? "save" : "conflict";
}

/** The background of a picture of the scene. */
export const pictureBackground = (scene: Pick<DrawingScene, "appState">): string => color(scene.appState.viewBackgroundColor, "#ffffff");

/** What a picture shows: nothing deleted, no links, plain colours only, and no image from the network. */
export function pictureParts(scene: Pick<DrawingScene, "elements" | "files">): { elements: Record<string, unknown>[]; files: Record<string, unknown> } {
  const elements = (scene.elements as Record<string, unknown>[]).filter((element) => !element.isDeleted).map((element) => ({
    ...element, link: null, strokeColor: color(element.strokeColor, "#1e1e1e"), backgroundColor: color(element.backgroundColor, "transparent"),
  }));
  const files = Object.fromEntries(Object.entries(scene.files).filter(([, file]) =>
    /^data:image\//i.test(String((file as { dataURL?: unknown } | null)?.dataURL))));
  return { elements, files };
}

/** Excalidraw's own default for a scene's `source`. */
export const DEFAULT_SCENE_SOURCE = "https://excalidraw.com";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The scene a drawing file holds, as Excalidraw's own scene JSON (not reduced). */
export type DrawingScene = {
  source: string;
  elements: unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
};

/** Excalidraw's imperative API, the parts the editor uses. */
export type DrawingApi = {
  getSceneElementsIncludingDeleted(): readonly unknown[];
  getAppState(): Record<string, unknown>;
  getFiles(): Record<string, unknown>;
  setActiveTool(tool: { type: string; locked?: boolean }): void;
  toggleSidebar(options: { name: string; tab?: string; force?: boolean }): boolean;
  updateScene(scene: { elements?: readonly unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> }): void;
};

/** Parses a scene's JSON text. Throws in words when it is not a scene. */
export function parseScene(text: string): DrawingScene {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("The drawing data is not valid JSON; its text is under Source."); }
  if (!isObject(data) || !Array.isArray(data.elements)) throw new Error("The drawing data has no elements.");
  return {
    source: typeof data.source === "string" ? data.source : DEFAULT_SCENE_SOURCE,
    elements: data.elements,
    appState: isObject(data.appState) ? data.appState : {},
    files: isObject(data.files) ? data.files : {},
  };
}

/**
 * How a new shape is drawn until the person or the file says otherwise:
 * Excalidraw's own values for architect, solid, bold and round edges.
 */
export const DRAWING_DEFAULTS = {
  currentItemRoughness: 0,
  currentItemFillStyle: "solid",
  currentItemStrokeStyle: "solid",
  currentItemStrokeWidth: 2,
  currentItemRoundness: "round",
} as const;

/** What Excalidraw starts from: the file's scene, shown in the app's theme (the file keeps its own theme). */
export function initialScene(scene: DrawingScene, theme: "light" | "dark") {
  return {
    elements: scene.elements,
    appState: { ...DRAWING_DEFAULTS, ...scene.appState, theme },
    files: scene.files,
    scrollToContent: true as const,
  };
}

/**
 * The scene to save, from the file's scene and what Excalidraw holds now.
 * Deleted elements stay (Excalidraw keeps them for undo and collaboration
 * data). The file's own appState is kept, so its theme stays the file's;
 * only the background and grid come from Excalidraw.
 */
export function sceneForSave(
  base: Pick<DrawingScene, "source" | "appState">,
  current: { elements: readonly unknown[]; appState: Record<string, unknown>; files: Record<string, unknown> },
): Record<string, unknown> {
  return {
    type: "excalidraw",
    version: 2,
    source: base.source,
    elements: [...current.elements],
    appState: {
      ...base.appState,
      viewBackgroundColor: current.appState.viewBackgroundColor,
      gridSize: current.appState.gridSize ?? null,
    },
    files: current.files,
  };
}
