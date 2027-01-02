import { fileEdited } from "./file-dates.ts";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";
import { errorMessage, type NoteHost, type Patch, type Snapshot } from "./host";
import { drawingSaved, holdDrawing, initialScene, keepDrawing, keptDrawing, keptState, loadExcalidrawFonts, parseScene, sceneForSave, type DrawingApi, type DrawingScene } from "./drawing-model";
import { useDarkMode } from "./settings";
import { savesOnLeave } from "./leave-safely";

// An Excalidraw drawing in the document panel. The scene JSON comes from the
// shared core (readDrawing) and goes back through planDrawingSave, which
// returns one byte patch; this component never parses the file format. It
// autosaves 800 ms after the last change a person made. A save that finds
// the file changed outside stops autosaving and offers two ways on.

/** Excalidraw is loaded only when a drawing opens (drawing-excalidraw.tsx holds the one import). */
const DrawingSurface = lazy(() => {
  loadExcalidrawFonts();
  return import("./drawing-excalidraw");
});

const SAVE_DELAY_MS = 800;

type Start = { data: ReturnType<typeof initialScene> } | { error: string };

const hasParts = (elements: readonly unknown[]) => (elements as { isDeleted?: boolean }[]).some((element) => !element.isDeleted);

/** Reads a drawing's scene from the shared core, as the note's snapshot holds it. */
async function readScene(host: NoteHost, snapshot: Snapshot): Promise<DrawingScene> {
  const data = await host.readDrawing(snapshot.path, snapshot.source);
  return parseScene(data.scene);
}

export function DrawingEditor({ host, note, canWrite, vaultKey, title, back, onNote, onStatus, onRecovery }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  /** Names this vault in the device's own storage. */
  vaultKey?: string;
  /** The drawing's name, which renames it. */
  title: ReactNode;
  /** The way back to the note the drawing was opened from. */
  back?: { label: string; run: () => void };
  onNote: (note: Snapshot) => void;
  onStatus: (status: string) => void;
  /** Called with the recovery id when a save leaves recovery versions behind. */
  onRecovery?: (id: string) => void;
}) {
  const dark = useDarkMode();
  const [start, setStart] = useState<Start | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState<"saved" | "saving" | "failed">("saved");
  /** A drawing with nothing in it says how to begin. */
  const [empty, setEmpty] = useState(false);
  const api = useRef<DrawingApi | null>(null);
  /** Excalidraw has loaded: a choice about a kept drawing needs it. */
  const [ready, setReady] = useState(false);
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
  /** The scene text whose save failed. */
  const failed = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  /** Saves run one after another. */
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** Saves queued or running. */
  const running = useRef(0);
  /** Autosave is stopped after a conflict until the person picks a version. */
  const stopped = useRef(false);
  /** The path under which this device holds the drawing, because the page was closing before a save was done. */
  const kept = useRef<string | null>(null);
  /** The file is deleted: nothing is saved or kept any more. */
  const gone = useRef(false);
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
    if (pending.current === null) dropKept();
    drawingSaved(saved.path);
    fileEdited(host, saved.path);
    if (saved.recovery_id) handlers.current.onRecovery?.(saved.recovery_id);
    // Only the file with this path takes it, also when this editor is gone and another one shows the file.
    handlers.current.onNote(saved);
  }

  /** Queues a save; saves run in order, and a conflict or recovery stops autosave. */
  function enqueue(text: string) {
    pending.current = null;
    failed.current = null;
    if (alive.current) setSaving("saving");
    running.current += 1;
    chain.current = chain.current.then(async () => {
      if (stopped.current) return;
      try {
        await persist(text);
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          stopped.current = true;
          if (alive.current) setConflict(true);
          handlers.current.onStatus("The drawing changed outside this editor.");
        } else if (result?.kind === "recovery_required" && result.recovery_id) {
          stopped.current = true;
          handlers.current.onRecovery?.(result.recovery_id);
          if (alive.current) handlers.current.onStatus("Review the saved recovery versions before editing again.");
        } else handlers.current.onStatus(errorMessage(error));
        // The next stroke, or the button in the bar, tries again.
        failed.current = text;
        if (alive.current) setSaving("failed");
      } finally {
        running.current -= 1;
        if (alive.current && !running.current && pending.current === null) setSaving((state) => state === "failed" ? state : "saved");
      }
    });
  }

  /** Saves at once what waits for its delay, or what could not be saved before. */
  function saveNow() {
    const text = pending.current ?? failed.current;
    if (text === null || stopped.current || gone.current) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    enqueue(text);
  }
  function dropKept() {
    if (kept.current !== null && keepDrawing(vaultKey, kept.current, null)) kept.current = null;
  }
  /** Keeps what is not saved on this device; false when that cannot be done. */
  function keep(): boolean {
    if (!unsaved()) return true;
    if (!api.current || !scene.current) return false;
    const text = sceneText(scene.current, api.current.getSceneElementsIncludingDeleted(), api.current.getAppState(), api.current.getFiles());
    const { path, revision } = current.current;
    if (!keepDrawing(vaultKey, path, { revision, scene: text })) return kept.current === path;
    if (kept.current !== path) dropKept();
    kept.current = path;
    return true;
  }
  /** The scene to open: the file's, or the one this device kept when the page closed on it. */
  function resume(file: DrawingScene): DrawingScene {
    const mine = canWrite ? keptDrawing(vaultKey, note.path) : null;
    if (!mine) return file;
    kept.current = note.path;
    const state = keptState(mine, current.current.revision, file);
    if (state === "saved") { dropKept(); return file; }
    const shown = parseScene(mine.scene);
    touched.current = true;
    if (state === "save") enqueue(sceneText(file, shown.elements, shown.appState, shown.files));
    else {
      stopped.current = true;
      setConflict(true);
      setSaving("failed");
    }
    return { ...file, elements: shown.elements, files: shown.files, appState: { ...file.appState, viewBackgroundColor: shown.appState.viewBackgroundColor } };
  }
  const unsaved = () => !gone.current && (pending.current !== null || failed.current !== null || running.current > 0 || stopped.current);

  // A new name or place for the file waits for what is drawn, and what is
  // drawn meanwhile is saved to the file where it is then.
  useEffect(() => {
    const release = holdDrawing(note.path, (change, anyway) => {
      saveNow();
      const done = chain.current.then(async () => {
        if (!anyway && (stopped.current || failed.current !== null)) throw new Error(t("drawing.saveFirst", "The drawing is not saved yet. Save it first."));
        const saved = current.current;
        const moved = await change(saved);
        if (!moved) {
          gone.current = true;
          window.clearTimeout(timer.current);
          dropKept();
          return;
        }
        if (moved.source !== undefined) current.current = moved as Snapshot;
        else {
          // Bytes that changed on the way are for the next save to find, not to overwrite.
          const read = await host.readNote(moved.path).catch(() => null);
          current.current = read?.source === saved.source ? read : { ...saved, path: moved.path };
        }
        // A copy kept meanwhile goes to the new place, or away when all is saved.
        if (kept.current !== null && kept.current !== moved.path) {
          // Without room for it at the new place it stays, rather than lose the drawing.
          if (unsaved()) keep(); else dropKept();
        }
      });
      chain.current = done.then(() => {}, () => {});
      return done;
    });
    return () => {
      // The last save goes on after the editor closes; until it is done, others wait for it.
      saveNow();
      void chain.current.then(release);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.path]);

  // Opens the drawing once per file (the parent keys this editor by path).
  useEffect(() => {
    alive.current = true;
    let live = true;
    adopt(note).then(
      (parsed) => {
        if (!live) return;
        const shown = resume(parsed);
        setEmpty(!hasParts(shown.elements));
        setStart({ data: initialScene(shown, theme) });
      },
      (error) => { if (live) setStart({ error: errorMessage(error) }); },
    );
    return () => {
      live = false;
      alive.current = false;
      // A change still waiting for its delay is saved, not dropped.
      saveNow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.path]);

  // The file changed outside (a sync, an agent, or another editor): show it
  // when nothing here is unsaved. Our own saves already match the revision.
  useEffect(() => {
    if (note.path !== current.current.path || note.revision === current.current.revision) return;
    const waiting = pending.current !== null || timer.current !== undefined || running.current > 0;
    if (waiting || !scene.current) return;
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
    if (!canWrite || !scene.current || gone.current) return;
    if (empty && hasParts(elements)) setEmpty(false);
    const text = sceneText(scene.current, elements, appState, files);
    if (!touched.current) {
      baseline.current = text;
      return;
    }
    // Excalidraw also reports redraws that change nothing: they neither put off a save nor repeat a failed one.
    if (stopped.current || text === baseline.current || text === pending.current || text === failed.current) return;
    pending.current = text;
    setSaving("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (pending.current !== null) enqueue(pending.current);
    }, SAVE_DELAY_MS);
  }

  // The app goes into the background or closes, or the pointer leaves the page
  // on its way to the browser's own tabs: save now. A closing page keeps what
  // is not saved on this device; only when that fails does the browser ask.
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") { saveNow(); keep(); } };
    const closing = () => { saveNow(); keep(); };
    const left = () => { if (pending.current !== null) saveNow(); };
    const guard = (event: BeforeUnloadEvent) => {
      saveNow();
      if (keep()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const leaving = savesOnLeave(async () => { saveNow(); await chain.current; });
    document.addEventListener("visibilitychange", hidden);
    document.documentElement.addEventListener("pointerleave", left);
    window.addEventListener("pagehide", closing);
    window.addEventListener("beforeunload", guard);
    return () => {
      leaving();
      document.removeEventListener("visibilitychange", hidden);
      document.documentElement.removeEventListener("pointerleave", left);
      window.removeEventListener("pagehide", closing);
      window.removeEventListener("beforeunload", guard);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** A save that failed for another reason than a change elsewhere is tried again as the drawing stands now. */
  function retry() {
    if (!api.current || !scene.current || stopped.current) return;
    enqueue(sceneText(scene.current, api.current.getSceneElementsIncludingDeleted(), api.current.getAppState(), api.current.getFiles()));
  }

  /** Saves the drawing, as it is now, as a picture outside the vault. */
  function picture(type: "png" | "svg") {
    if (!api.current) return;
    const shown = { source: "", elements: [...api.current.getSceneElementsIncludingDeleted()], appState: api.current.getAppState(), files: api.current.getFiles() };
    if (!hasParts(shown.elements)) { onStatus(t("drawing.nothingToSave", "Draw something first.")); return; }
    import("./drawing-picture").then(({ saveDrawing }) => saveDrawing(note.path, shown, type))
      .catch(() => onStatus(t("drawing.pictureFailed", "The picture could not be saved.")));
  }

  /** Reloads the latest version of the file and shows it in the drawing. */
  async function reload() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    try {
      const fresh = await host.readNote(current.current.path);
      const parsed = await adopt(fresh);
      stopped.current = false;
      failed.current = null;
      dropKept();
      setConflict(false);
      setSaving("saved");
      setEmpty(!hasParts(parsed.elements));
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
      <header className="note-header drawing-bar" data-path={note.path}>
        {back && <button type="button" className="btn ghost" data-drawing-back onClick={back.run}><Icon name="chevron" className="back-icon" /> <span>{back.label}</span></button>}
        {title}
        {canWrite && <span role="status" data-drawing-saved={saving}>{saving === "saved" ? t("drawing.saved", "Saved") : saving === "saving" ? t("drawing.saving", "Saving…")
          : conflict ? t("drawing.notSaved", "Not saved") : <button type="button" className="btn" onClick={retry}>{t("drawing.retry", "Not saved. Try again")}</button>}</span>}
      </header>
      {conflict && (
        <div className="notice drawing-conflict" role="alert">
          <p>The drawing changed outside this editor.</p>
          <div className="actions">
            <button type="button" disabled={!ready} onClick={() => void reload()}>Reload latest version</button>
            <button type="button" className="secondary" disabled={!ready} onClick={() => void keepMine()}>Keep my drawing</button>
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
            fresh={canWrite && empty}
            onPicture={picture}
            onApi={(next) => { api.current = next; setReady(true); }}
            onChange={changed}
          />
        </Suspense>
        {canWrite && empty && <p className="drawing-start">{t("drawing.start", "Draw here with the pen, or pick a shape and drag.")}</p>}
      </div>
    </div>
  );
}
