import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost, type Patch, type Snapshot } from "./host";
import { initialScene, parseScene, sceneForSave, type DrawingApi, type DrawingScene } from "./drawing-model";
import { useDarkMode } from "./settings";

// An Excalidraw drawing in the document panel. The scene JSON comes from the
// shared core (readDrawing) and goes back through planDrawingSave, which
// returns one byte patch; this component never parses the file format. It
// autosaves 800 ms after the last change a person made. A save that finds
// the file changed outside stops autosaving and offers two ways on.

/** Excalidraw is loaded only when a drawing opens (drawing-excalidraw.tsx holds the one import). */
const DrawingSurface = lazy(() => {
  // Excalidraw reads its font folder from this at run time: the app's own origin, so the CSP stays `font-src 'self'`.
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL(".", document.baseURI).href;
  return import("./drawing-excalidraw");
});

const SAVE_DELAY_MS = 800;

type Start = { data: ReturnType<typeof initialScene> } | { error: string };

/** Reads a drawing's scene from the shared core, as the note's snapshot holds it. */
async function readScene(host: NoteHost, snapshot: Snapshot): Promise<DrawingScene> {
  const data = await host.readDrawing(snapshot.path, snapshot.source);
  return parseScene(data.scene);
}

export function DrawingEditor({ host, note, canWrite, onNote, onStatus, onRecovery }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot) => void;
  onStatus: (status: string) => void;
  /** Called with the recovery id when a save leaves recovery versions behind. */
  onRecovery?: (id: string) => void;
}) {
  const dark = useDarkMode();
  const [start, setStart] = useState<Start | null>(null);
  const [conflict, setConflict] = useState(false);
  const api = useRef<DrawingApi | null>(null);
  /** The latest snapshot of this file: what the next save plans and writes against. */
  const current = useRef<Snapshot>(note);
  /** The file's scene (its source and appState) that every save is built from. */
  const scene = useRef<DrawingScene | null>(null);
  /** The scene text the file holds, as far as this editor knows (the last read, saved, or settled state). */
  const baseline = useRef<string | null>(null);
  /** Whether a person has touched the drawing since it opened; Excalidraw's own setup changes do not count. */
  const touched = useRef(false);
  /** The latest scene text a person changed and that is not saved yet. */
  const pending = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  /** Saves run one after another. */
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** Saves queued or running. */
  const running = useRef(0);
  /** Autosave is stopped after a conflict until the person picks a version. */
  const stopped = useRef(false);
  /** False once the editor is gone: a save that finishes later must not replace another note. */
  const alive = useRef(true);
  const theme = dark ? "dark" : "light";
  const handlers = useRef({ onNote, onStatus, onRecovery });
  handlers.current = { onNote, onStatus, onRecovery };

  /** The scene text for the file's scene and what Excalidraw holds now. */
  function sceneText(base: DrawingScene, elements: readonly unknown[], appState: Record<string, unknown>, files: Record<string, unknown>) {
    return JSON.stringify(sceneForSave(base, { elements, appState, files }));
  }

  /** Takes a snapshot as the file this editor works on, and its scene. */
  async function adopt(snapshot: Snapshot): Promise<DrawingScene> {
    const parsed = await readScene(host, snapshot);
    current.current = snapshot;
    scene.current = parsed;
    // The file's own scene is the first baseline; Excalidraw's setup changes replace it before any touch.
    baseline.current = sceneText(parsed, parsed.elements, parsed.appState, parsed.files);
    touched.current = false;
    pending.current = null;
    return parsed;
  }

  /** Plans one save against the latest file and writes it; a conflict throws. */
  async function persist(text: string): Promise<void> {
    const snapshot = current.current;
    const patch: Patch | null = await host.planDrawingSave(snapshot.path, snapshot.source, text);
    if (!patch) {
      baseline.current = text;
      return;
    }
    const saved = await host.editNote({ path: snapshot.path, revision: snapshot.revision, patches: [patch] });
    current.current = saved;
    baseline.current = text;
    if (saved.recovery_id) handlers.current.onRecovery?.(saved.recovery_id);
    if (alive.current) {
      handlers.current.onNote(saved);
      handlers.current.onStatus("Drawing saved.");
    }
  }

  /** Queues a save; saves run in order, and a conflict or recovery stops autosave. */
  function enqueue(text: string) {
    pending.current = null;
    running.current += 1;
    chain.current = chain.current.then(async () => {
      if (stopped.current) return;
      try {
        await persist(text);
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          stopped.current = true;
          if (alive.current) {
            setConflict(true);
            handlers.current.onStatus("The drawing changed outside this editor.");
          }
        } else if (result?.kind === "recovery_required" && result.recovery_id) {
          stopped.current = true;
          handlers.current.onRecovery?.(result.recovery_id);
          if (alive.current) handlers.current.onStatus("Review the saved recovery versions before editing again.");
        } else if (alive.current) {
          handlers.current.onStatus(errorMessage(error));
        }
      } finally {
        running.current -= 1;
      }
    });
  }

  // Opens the drawing once per file (the parent keys this editor by path).
  useEffect(() => {
    alive.current = true;
    let live = true;
    adopt(note).then(
      (parsed) => { if (live) setStart({ data: initialScene(parsed, theme) }); },
      (error) => { if (live) setStart({ error: errorMessage(error) }); },
    );
    return () => {
      live = false;
      alive.current = false;
      // A change still waiting for its delay is saved, not dropped.
      window.clearTimeout(timer.current);
      if (pending.current !== null && !stopped.current) enqueue(pending.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.path]);

  // The file changed outside (a sync, an agent, or another editor): show it
  // when nothing here is unsaved. Our own saves already match the revision.
  useEffect(() => {
    if (note.path !== current.current.path || note.revision === current.current.revision) return;
    const unsaved = pending.current !== null || timer.current !== undefined || running.current > 0;
    if (unsaved || !scene.current) return;
    let live = true;
    adopt(note).then((parsed) => {
      if (!live || !api.current) return;
      stopped.current = false;
      setConflict(false);
      api.current.updateScene({
        elements: parsed.elements,
        appState: { ...parsed.appState, theme },
        files: parsed.files,
      });
    }, (error) => { if (live) handlers.current.onStatus(errorMessage(error)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.revision]);

  /** Excalidraw changed (by a person, or by its own setup): schedule a save when the scene differs from the file's. */
  function changed(elements: readonly unknown[], appState: Record<string, unknown>, files: Record<string, unknown>) {
    if (!canWrite || !scene.current) return;
    const text = sceneText(scene.current, elements, appState, files);
    if (!touched.current) {
      baseline.current = text;
      return;
    }
    if (stopped.current || text === baseline.current) return;
    pending.current = text;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (pending.current !== null) enqueue(pending.current);
    }, SAVE_DELAY_MS);
  }

  /** Reloads the latest version of the file and shows it in the drawing. */
  async function reload() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    try {
      const fresh = await host.readNote(current.current.path);
      const parsed = await adopt(fresh);
      stopped.current = false;
      setConflict(false);
      api.current?.updateScene({ elements: parsed.elements, appState: { ...parsed.appState, theme }, files: parsed.files });
      onNote(fresh);
      onStatus("Drawing reloaded.");
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }

  /** Keeps what is drawn here and saves it over the latest file. */
  async function keepMine() {
    if (!api.current) return;
    try {
      const fresh = await host.readNote(current.current.path);
      const parsed = await adopt(fresh);
      const text = sceneText(parsed, api.current.getSceneElementsIncludingDeleted(), api.current.getAppState(), api.current.getFiles());
      stopped.current = false;
      setConflict(false);
      enqueue(text);
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }

  // A person's first touch turns on saving; Excalidraw's own setup changes come first.
  const touch = () => { touched.current = true; };

  if (!start) return <p className="instruction">Opening the drawing…</p>;
  if ("error" in start) return <p className="notice" role="alert">{start.error}</p>;
  return (
    <div className="drawing-editor" data-path={note.path} onPointerDownCapture={touch} onKeyDownCapture={touch}>
      {conflict && (
        <div className="notice drawing-conflict" role="alert">
          <p>The drawing changed outside this editor.</p>
          <div className="actions">
            <button type="button" onClick={() => void reload()}>Reload latest version</button>
            <button type="button" className="secondary" onClick={() => void keepMine()}>Keep my drawing</button>
          </div>
        </div>
      )}
      <div className="drawing-canvas">
        <Suspense fallback={<p className="instruction">Loading the drawing editor…</p>}>
          <DrawingSurface
            key={note.path}
            initialData={start.data}
            theme={theme}
            viewModeEnabled={!canWrite}
            onApi={(next) => { api.current = next; }}
            onChange={changed}
          />
        </Suspense>
      </div>
    </div>
  );
}
