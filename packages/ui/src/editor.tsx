import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";
import { errorMessage, type Capabilities, type FileKind, type NoteHost, type Snapshot } from "./host";
import { byteRange, visibleSource, type Selection } from "./selection";
import { item, type DraftItem } from "./batch-item";
import { BaseView, BasesNav, type BaseTarget } from "./bases";
import { ContextPanel } from "./context-panel";
import { DailyCard, DailySettingsSection, DailyView, hasDaily, useToday, type DailyInfo } from "./daily-view";
import { dayLabel, shortDayLabel, todayString } from "./daily-model";
import { ExplorerPanel } from "./explorer";
import { NewObjectButton, NewObjectDialog } from "./new-object";
import { ObjectsSettingsSection, useObjectTypes } from "./objects-view";
import { ExternalFile, ImageView, TextView, baseName } from "./attachments";
import { isSheet } from "./grid";
import { isCanvas } from "./canvas";
import { CanvasView } from "./canvas-view";
import { isDrawing } from "./excalidraw";
import { createDrawing, isDrawingPath } from "./drawing-model";
import { Icon } from "./icons";
import { InboxDetails, InboxNav, InboxProbe, InboxSummary, InboxView, type InboxStatus } from "./inbox-view";
import type { InboxNote } from "./inbox-model";
import { MobileSearch, type MobileDockItem, type MobileMenuItem, type MobilePanel } from "./mobile";
import { Preview, type Anchor } from "./preview";
import { firstBlockIsTitleHeading } from "./note-title";
import { Shell } from "./shell";
import { decideDraftAsync } from "./draft-store";
import { wholeNotePatches } from "./units";
import { useSyncFileRefresh } from "./sync-refresh-hook";
import { SheetView } from "./sheet";
import { QuickSwitcher, type SwitcherCommand } from "./switcher";
import { GraphView } from "./graph";
import { TaskDetails, TasksView, useTasks } from "./tasks-view";
import { openCount } from "./tasks-model";
import type { SettingsSection } from "./settings";

export type PanelContext = {
  capabilities: Capabilities;
  openPath: (path: string) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  note: Snapshot | undefined;
  queue: DraftItem[];
  setQueue: (queue: DraftItem[]) => void;
  recoveryId: string | null;
  setRecoveryId: (id: string | null) => void;
  /** Reloads the file explorer after files were added, moved, or removed. */
  refreshFiles: () => void;
};

export type EditorProps = {
  host: NoteHost;
  /** The vault name shown in the sidebar header. */
  subtitle?: string;
  /** More of the sidebar, under "Open a note" (for example the notes list). */
  sidebar?: (context: PanelContext) => ReactNode;
  /** The context panel's sections: search, batch, recovery, ... */
  panels?: (context: PanelContext) => ReactNode;
  /** More full-screen context views for the phone shell (desktop context panels stay as they are). */
  mobilePanels?: (context: PanelContext) => MobilePanel[];
  /** More phone dock items besides the built-in Inbox, Tasks, and Daily. */
  mobileDock?: MobileDockItem[];
  /** In the top bar, at the right: sync at a glance. */
  status?: (context: PanelContext) => ReactNode;
  /** Settings sections the app adds, such as Sync. */
  settings?: (context: PanelContext) => SettingsSection[];
  /** Advances only when a sync round writes notes; idle rounds leave it alone. */
  syncChanges?: number;
  /** Listen for text shared from another app; the callback opens the saved note. */
  onShare?: (open: (path: string) => void) => () => void;
  /** Listen for system file drops (desktop); the callback receives imported paths and a refresh. */
  onFileDrop?: (onImported: (path: string) => void) => () => void;
};

// The drawing editor (and Excalidraw behind it) loads when a drawing opens.
const DrawingEditor = lazy(() => import("./drawing-editor").then((module) => ({ default: module.DrawingEditor })));

/** How many recently opened notes the sidebar lists. */
const RECENT = 8;

/** Paths the editor opens as notes; every other file opens as an attachment. */
const NOTE_LIKE = /\.(md|csv|tsv|base|canvas|excalidraw)$/i;

function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.excalidraw\.md$|\.(md|csv|canvas|excalidraw)$/i, "");
}

/** The folder crumbs and the name above a note or an attachment. */
function DocHeader({ path, name, hideName = false }: { path: string; name: string; hideName?: boolean }) {
  return (
    <header className="note-header" data-path={path}>
      {path.includes("/") && (
        <p className="crumbs" aria-label="Folder">
          {path.split("/").slice(0, -1).map((folder, index) => (
            <span key={index}>{folder}</span>
          ))}
        </p>
      )}
      {!hideName && <h1>{name}</h1>}
    </header>
  );
}

/** The context panel's card for the open note: kind, title, path, size, and revision. */
function NoteCard({ note }: { note: Snapshot }) {
  const folder = note.path.includes("/") ? note.path.split("/").slice(0, -1).join(" / ") : "Vault";
  const words = note.source.split(/\s+/).filter(Boolean).length;
  return (
    <section className="ctx-card" aria-label="Open note">
      <p className="ctx-kicker">{folder} · {isCanvas(note.path) ? "Canvas" : isSheet(note.path) ? "Table" : isDrawingPath(note.path) ? "Drawing" : "Note"}</p>
      <h3>{noteName(note.path)}</h3>
      <p className="ctx-path">{note.path}</p>
      <p className="ctx-meta"><span>{words} words</span><span>rev {note.revision.slice(0, 7)}</span></p>
    </section>
  );
}

export function Editor({ host, subtitle, sidebar, panels, mobilePanels, mobileDock, status: statusSlot, settings, onShare, onFileDrop, syncChanges }: EditorProps) {
  const [recent, setRecent] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<Capabilities>({
    write: false, batch: false, recover: false, search: false,
  });
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [queue, setQueue] = useState<DraftItem[]>([]);
  /** Whether the graph is shown instead of the note. */
  const [graphOn, setGraphOn] = useState(false);
  /** Whether the Tasks view is shown instead of the note. */
  const [tasksOn, setTasksOn] = useState(false);
  /** Whether the Inbox view is shown instead of the note. */
  const [inboxOn, setInboxOn] = useState(false);
  /** The capture selected in the Inbox view, shown in the context panel. */
  const [inboxSelected, setInboxSelected] = useState<InboxNote | null>(null);
  /** Whether the Daily view is shown instead of the note. */
  const [dailyOn, setDailyOn] = useState(false);
  /** The day the Daily view shows (a local YYYY-MM-DD). */
  const [dailyDay, setDailyDay] = useState(() => todayString());
  /** The open day's note, shown in the context panel. */
  const [dailyInfo, setDailyInfo] = useState<DailyInfo | null>(null);
  /** Whether the inbox is on and how many captures wait: the sidebar row and the phone dock's badge. */
  const [inboxStatus, setInboxStatus] = useState<InboxStatus>({ enabled: false, count: null });
  const today = useToday();
  const dailyEnabled = hasDaily(host);
  /** Whether the quick switcher is open (Ctrl+K or Cmd+K). */
  const [switching, setSwitching] = useState(false);
  const [note, setNote] = useState<Snapshot>();
  /** A file shown instead of a note (an image, text, or a file the apps open elsewhere), or null. */
  const [attachment, setAttachment] = useState<{ path: string; kind: FileKind } | null>(null);
  const [selection, setSelection] = useState<Selection>();
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  /** Both versions of a held draft conflict in Source view (WEX-01), or null. */
  const [draftConflict, setDraftConflict] = useState<{ mine: string; theirs: string } | null>(null);
  const [status, setStatus] = useState("");
  const [view, setView] = useState<"preview" | "source">("preview");
  const [filesVersion, setFilesVersion] = useState(0);
  const refreshFiles = useCallback(() => setFilesVersion((version) => version + 1), []);
  // Notes written by sync are not local edits, so nothing else bumps the
  // version; every host feeds the same applied-change marker here.
  useSyncFileRefresh(syncChanges, refreshFiles);
  /** A base shown instead of the note, or null. */
  const [base, setBase] = useState<BaseTarget | null>(null);
  /** Where in the opened note to go: a heading or block a link named. */
  const [anchor, setAnchor] = useState<(Anchor & { nonce: number }) | undefined>();
  /** The vault's tasks, shared by the sidebar count, the Tasks view, and its details; a saved task edit reloads the open note. */
  const tasks = useTasks(host, filesVersion, (saved) => { if (note?.path === saved) void loadNote(saved); });
  /** The vault's object types (Settings → Objects, New object, the explorer's Objects list). */
  const objects = useObjectTypes(host, filesVersion);
  /** The New object dialog: open with the type chosen (null: the first), or closed. */
  const [creating, setCreating] = useState<{ type: string | null } | null>(null);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSwitching(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    void host.capabilities().then(setCapabilities, (error) => setStatus(errorMessage(error)));
  }, [host]);
  const canWrite = capabilities.write;
  const canBatch = capabilities.batch;
  const canCreateObject = typeof host.createObject === "function" && !objects.error && objects.types.length > 0;
  const switcherCommands: SwitcherCommand[] = canCreateObject && canWrite ? [
    { id: "new-object", label: "New object…", icon: "plus", run: () => setCreating({ type: null }) },
    ...objects.types.map((type): SwitcherCommand => ({
      id: `new:${type.name}`, label: `New ${type.name}`, icon: "plus", run: () => setCreating({ type: type.name }),
    })),
  ] : [];

  /** Opens the created object and says what happened to its base. */
  async function objectCreated(path: string, message: string) {
    setCreating(null);
    setFilesVersion((version) => version + 1);
    await openPath(path);
    setStatus(message);
  }

  async function loadNote(notePath: string) {
    setBusy(true);
    try {
      const current = await host.readNote(notePath);
      if (current.path !== note?.path) setReplacement("");
      setNote(current);
      setAttachment(null);
      setRecent((paths) => [current.path, ...paths.filter((path) => path !== current.path)].slice(0, RECENT));
      setSelection(undefined);
      setConflict(false);
      setDraftConflict(null);
      setStatus("Note loaded.");
      // WEX-02: a draft held for this note (crash, reload, stale tab) is
      // restored, merged, or conflict-bannered here too, so Source view
      // never silently shows the saved text over an unsaved draft. The
      // live-preview editor runs the same decision on its own open; the
      // banner below is Source view's surface for the same draft.
      if (host.getDraft && canWrite) {
        void (async () => {
          const stored = await host.getDraft!(current.path).catch(() => null);
          if (!stored || stored.path !== current.path) return;
          const merge = async (base: string, ours: string, theirs: string) => {
            if (!host.mergeNotes) return { clean: false } as const;
            return host.mergeNotes(base, ours, theirs).catch(() => ({ clean: false } as const));
          };
          const outcome = await decideDraftAsync(stored, current, merge);
          if (outcome.action === "saved") {
            await host.clearDraft?.(current.path).catch(() => undefined);
            return;
          }
          if (outcome.action === "conflict") {
            setDraftConflict({ mine: stored.text, theirs: current.source });
            return;
          }
          const text = outcome.action === "merged" ? outcome.text : stored.text;
          const patches = wholeNotePatches(current.source, text);
          if (patches.length === 0) {
            await host.clearDraft?.(current.path).catch(() => undefined);
            return;
          }
          const saved = await host.editNote({ path: current.path, revision: current.revision, patches });
          await host.clearDraft?.(current.path).catch(() => undefined);
          setNote(saved);
          if (outcome.action === "merged") setStatus("Merged with changes made elsewhere.");
        })();
      }
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  /** Opens a file that is not a note: classified by the shared core from its bytes. */
  async function openAttachment(nextPath: string) {
    if (nextPath !== note?.path && replacement &&
      !window.confirm("Discard the draft replacement and open another note?")) return;
    setBusy(true);
    try {
      const kind = await host.fileKind(nextPath);
      setReplacement("");
      setBase(null);
      setAttachment({ path: nextPath, kind });
      setRecent((paths) => [nextPath, ...paths.filter((path) => path !== nextPath)].slice(0, RECENT));
      setStatus("");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function openPath(nextPath: string, at?: Anchor) {
    setGraphOn(false);
    setTasksOn(false);
    setInboxOn(false);
    setDailyOn(false);
    // `Note.md#Heading` and `Note.md#^block`, as canvas file cards name them.
    const hash = /^(.*?\.(?:md|csv|base|canvas))#(.*)$/i.exec(nextPath);
    if (hash && !at) {
      nextPath = hash[1];
      at = hash[2].startsWith("^") ? { block: hash[2].slice(1) } : { heading: hash[2].split("#").pop() };
    }
    if (!NOTE_LIKE.test(nextPath)) {
      await openAttachment(nextPath);
      return;
    }
    setAnchor(at?.heading || at?.block || at?.byte !== undefined ? { ...at, nonce: Date.now() } : undefined);
    if (nextPath === note?.path && at && !base && !attachment) {
      setView("preview");
      return;
    }
    if (/\.base$/i.test(nextPath)) {
      setAttachment(null);
      setBase({ base: nextPath, view: 0 });
      return;
    }
    if (nextPath !== note?.path && replacement &&
      !window.confirm("Discard the draft replacement and open another note?")) return;
    setBase(null);
    await loadNote(nextPath);
  }

  /** Creates a drawing in `folder` with the plugin's default name, and opens it. */
  async function newDrawingIn(folder: string) {
    setBusy(true);
    try {
      const created = await createDrawing(host, folder);
      setFilesVersion((version) => version + 1);
      await openPath(created.path);
      setStatus("Drawing created.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function enqueueEdit() {
    if (!note || !selection || !canSave || queue.length >= 6) return;
    const { startByte, endByte } = byteRange(note.source, selection);
    setQueue([...queue, item(note.path, {
      kind: "edit", expected_revision: note.revision,
      start_byte: startByte, end_byte: endByte, replacement,
    })]);
  }

  function select(event: SyntheticEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd } = event.currentTarget;
    setSelection({ start: selectionStart, end: selectionEnd });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note || !selection || !canSave) return;

    setBusy(true);
    try {
      const current = await host.editNote({
        path: note.path,
        revision: note.revision,
        patches: [{ ...byteRange(note.source, selection), replacement }],
      });
      setNote(current);
      setReplacement("");
      setSelection(undefined);
      if (current.recovery_id) setRecoveryId(current.recovery_id);
      setStatus("Change saved.");
    } catch (error) {
      const result = error as { kind?: string; recovery_id?: string } | null;
      if (result?.kind === "conflict") {
        setConflict(true);
        setStatus("The note changed outside this editor. Reload the latest version and select the range again. Your draft replacement is still available.");
      } else if (result?.kind === "recovery_required" && result.recovery_id) {
        setConflict(true);
        setRecoveryId(result.recovery_id);
        setStatus("Review the saved recovery versions before editing again.");
      } else {
        setStatus(errorMessage(error));
      }
    } finally {
      setBusy(false);
    }
  }

  const source = note ? visibleSource(note.source) : "";
  const selectedText = selection ? source.slice(selection.start, selection.end) : "";
  // An Excalidraw drawing (an `.excalidraw.md` note) is read-only here.
  const drawing = !!note && (isDrawingPath(note.path) || (/\.md$/i.test(note.path) && isDrawing(note.source)));
  // In Preview, a first H1 that repeats the file name is the title itself:
  // the separate page heading would show the same words twice.
  const titleInBody = !!note && view === "preview" && !isSheet(note.path) && !isCanvas(note.path) && !drawing
    && firstBlockIsTitleHeading(note.source, noteName(note.path));
  // Canvases and drawings are never edited as raw text here.
  const canWriteSource = canWrite && !!note && !isCanvas(note.path) && !drawing;
  const canSave = canWriteSource && selection && !busy && !conflict &&
    (selection.start !== selection.end || replacement.length > 0);

  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;
  useEffect(() => onShare?.((path) => void openPathRef.current(path)), [onShare]);
  // System file drops (desktop): imports already landed natively; refresh
  // the tree and say where each file went.
  useEffect(() => onFileDrop?.((path) => { refreshFiles(); setStatus(`Imported ${path}.`); }), [onFileDrop]);
  // A drop over the open note (from the desktop bridge): import the paths
  // into the note and let the editor insert their embeds.
  useEffect(() => {
    const importer = host.importPaths;
    if (!importer) return;
    const onDrop = (event: Event) => {
      const detail = (event as CustomEvent<{ paths: string[] }>).detail;
      const target = note?.path;
      if (!detail?.paths?.length || !target) return;
      void importer({ paths: detail.paths, notePath: target }).then((imported) => {
        refreshFiles();
        for (const item of imported) setStatus(`Imported ${item.path}.`);
        window.dispatchEvent(new CustomEvent("pkm-embed-imported", { detail: imported }));
      }, (error) => setStatus(errorMessage(error)));
    };
    window.addEventListener("pkm-import-paths", onDrop);
    return () => window.removeEventListener("pkm-import-paths", onDrop);
  }, [host, note?.path]);

  /** Whether the graph, the Tasks view, the Inbox view, or the Daily view replaces the note. */
  const overlay = graphOn || tasksOn || inboxOn || dailyOn;
  /** The attachment shown now, or null while a base, the graph, or the tasks are shown. */
  const shownAttachment = attachment && !base && !overlay ? attachment : null;
  const context: PanelContext = {
    capabilities, openPath, busy, setBusy, note, queue, setQueue, recoveryId, setRecoveryId,
    refreshFiles,
  };
  const phonePanels: MobilePanel[] = [
    { id: "search", label: "Search", render: () => <MobileSearch host={host} open={(path) => void openPath(path)} /> },
    ...(statusSlot ? [{
      id: "sync", label: "Sync",
      render: () => (
        <div className="mobile-sync">
          {statusSlot(context)}
          <p className="instruction">Sync setup and details are in Settings.</p>
        </div>
      ),
    }] : []),
    ...(mobilePanels?.(context) ?? []),
  ];
  const phoneNote = !!note && !base && !overlay && !shownAttachment;
  const previewLabel = note ? (isSheet(note.path) ? "Grid" : isCanvas(note.path) ? "Canvas" : drawing ? "Drawing" : "Preview") : "Preview";
  const phoneMenu: MobileMenuItem[] = phoneNote ? [
    { id: "view-preview", label: previewLabel, icon: "file", checked: view === "preview", onSelect: () => setView("preview") },
    { id: "view-source", label: "Source", icon: "type", checked: view === "source", onSelect: () => setView("source") },
    { id: "reload", label: "Reload latest version", icon: "refresh", disabled: busy, onSelect: () => void loadNote(note.path) },
  ] : [];
  const phoneDock: MobileDockItem[] = [
    {
      id: "inbox", label: "Inbox", icon: "inbox", visible: inboxStatus.enabled,
      badge: inboxStatus.count ?? undefined,
      render: ({ showNote }) => (
        <InboxView host={host} canWrite={canWrite} refresh={filesVersion} selectedPath={null}
          onSelect={() => {}}
          onOpen={(path) => { void openPath(path); showNote(); }}
          onProcessed={() => setFilesVersion((version) => version + 1)} />
      ),
    },
    {
      id: "tasks", label: "Tasks", icon: "tasks", visible: tasks.enabled,
      badge: tasks.tasks ? openCount(tasks.tasks) : undefined,
      onSelect: () => void tasks.reload(),
      render: ({ showNote }) => (
        <TasksView state={tasks} canWrite={canWrite}
          onOpen={(task) => { void openPath(task.path, { byte: task.start_byte }); showNote(); }} />
      ),
    },
    {
      id: "daily", label: "Daily", icon: "calendar", visible: dailyEnabled,
      onSelect: () => setDailyDay(today),
      render: ({ showNote }) => (
        <DailyView host={host} canWrite={canWrite} day={dailyDay} onDay={setDailyDay} today={today}
          onInfo={setDailyInfo} onStatus={setStatus} onRecovery={setRecoveryId} inlineStatus
          openPath={(next, at) => { void openPath(next, at); showNote(); }}
          onCreated={() => setFilesVersion((version) => version + 1)} />
      ),
    },
    ...(mobileDock ?? []),
  ];
  return (
    <Shell
      mobileDock={phoneDock}
      mobileMenu={phoneMenu}
      mobileStatus={base ? "" : status}
      mobileTitle={graphOn ? "Graph" : tasksOn ? "Tasks" : inboxOn ? "Inbox" : dailyOn ? "Daily"
        : base ? (base.base ? noteName(base.base).replace(/\.base$/i, "") : "Views")
        : shownAttachment ? baseName(shownAttachment.path) : note ? noteName(note.path) : "Frostflake"}
      mobileDocPath={shownAttachment?.path ?? note?.path ?? base?.base ?? (graphOn ? "graph" : tasksOn ? "tasks" : inboxOn ? "inbox" : dailyOn ? "daily" : null)}
      mobilePanels={phonePanels}
      top={(
        <div className="brand">
          <span className="vault-mark" aria-hidden="true">{(subtitle?.trim()[0] ?? "F").toUpperCase()}</span>
          <div className="who">
            <b className="subtitle" title={subtitle}>{subtitle || "Frostflake"}</b>
            <p>{canWrite ? "Test writes enabled" : "Read-only"}</p>
          </div>
        </div>
      )}
      sidebar={(
        <>
          {canCreateObject && (
            <NewObjectButton types={objects.types} disabled={busy || !canWrite}
              onPick={(type) => setCreating({ type })} />
          )}
          <button type="button" className="switch-open" disabled={busy} aria-keyshortcuts="Control+K"
            onClick={() => setSwitching(true)}>
            <Icon name="search" /><span>Go to file</span><kbd>Ctrl K</kbd>
          </button>
          {switching && (
            <QuickSwitcher host={host} recent={recent} commands={switcherCommands} onClose={() => setSwitching(false)}
              onOpen={(next) => void openPath(next)} />
          )}
          <InboxNav count={inboxStatus.count} current={inboxOn}
            onOpen={() => { setBase(null); setGraphOn(false); setTasksOn(false); setDailyOn(false); setInboxOn(true); }} />
          {tasks.enabled && (
            <button type="button" className="row tasks-open" aria-current={tasksOn}
              onClick={() => { setBase(null); setGraphOn(false); setInboxOn(false); setDailyOn(false); setTasksOn(true); void tasks.reload(); }}>
              <Icon name="tasks" /><span>Tasks</span>
              {tasks.tasks && <em className="count" aria-label={`${openCount(tasks.tasks)} open`}>{openCount(tasks.tasks)}</em>}
            </button>
          )}
          {dailyEnabled && (
            <button type="button" className="row daily-open" aria-current={dailyOn}
              onClick={() => { setBase(null); setGraphOn(false); setTasksOn(false); setInboxOn(false); setDailyDay(today); setDailyOn(true); }}>
              <Icon name="calendar" /><span>Daily</span>
              <em className="count" title={dayLabel(today)}>{shortDayLabel(today)}</em>
            </button>
          )}
          <BasesNav host={host} current={base} refresh={filesVersion}
            onTarget={(next) => { setGraphOn(false); setTasksOn(false); setInboxOn(false); setDailyOn(false); setBase(next); }} />
          <ExplorerPanel host={host} current={base?.base ?? shownAttachment?.path ?? note?.path} refresh={filesVersion} disabled={busy}
            objects={objects.available && !objects.error ? objects.types : null}
            onImported={(path) => { refreshFiles(); setStatus(`Imported ${path}.`); }}
            open={(next) => void openPath(next)}
            newDrawing={host.createDrawing && canWrite ? (folder) => void newDrawingIn(folder) : undefined} />
          {recent.length > 0 && (
            <section aria-labelledby="recent-heading">
              <h2 id="recent-heading" className="cap">Recent</h2>
              {recent.map((recentPath) => (
                <button key={recentPath} type="button" className="row" title={recentPath}
                  aria-current={recentPath === (shownAttachment?.path ?? note?.path)} disabled={busy}
                  onClick={() => void openPath(recentPath)}>
                  <Icon name="file" /><span>{noteName(recentPath)}</span>
                </button>
              ))}
            </section>
          )}
          {sidebar?.(context)}
          <button type="button" className="row graph-open" aria-current={graphOn}
            onClick={() => { setBase(null); setTasksOn(false); setInboxOn(false); setDailyOn(false); setGraphOn(true); }}>
            <Icon name="graph" /><span>Graph</span>
          </button>
        </>
      )}
      docHead={(
        <>
          {graphOn && (
            <span className="row" aria-current="true"><Icon name="graph" /><span>Graph</span></span>
          )}
          {tasksOn && !graphOn && (
            <span className="row" aria-current="true"><Icon name="tasks" /><span>Tasks</span></span>
          )}
          {inboxOn && !graphOn && (
            <span className="row" aria-current="true"><Icon name="inbox" /><span>Inbox</span></span>
          )}
          {dailyOn && !graphOn && (
            <span className="row" aria-current="true"><Icon name="calendar" /><span>Daily</span></span>
          )}
          {base && !overlay && (
            <span className="row" aria-current="true">
              <Icon name="table" /><span>{base.base ? noteName(base.base).replace(/\.base$/i, "") : "Views"}</span>
            </span>
          )}
          {note && !base && !overlay && !attachment && (
            <span className="row" aria-current="true" title={note.path}>
              <Icon name="file" /><span>{noteName(note.path)}</span>
            </span>
          )}
          {shownAttachment && (
            <span className="row" aria-current="true" title={shownAttachment.path}>
              <Icon name="file" /><span>{baseName(shownAttachment.path)}</span>
            </span>
          )}
          <span className="grow" />
          {!base && <p className="status" role="status">{status}</p>}
          {note && !base && !overlay && !shownAttachment && (
            <>
              <button type="button" className="icobtn" title="Reload latest version" disabled={busy}
                onClick={() => void loadNote(note.path)}>
                <Icon name="refresh" /><span className="visually-hidden">Reload latest version</span>
              </button>
              <div className="seg" role="group" aria-label="View">
                <button type="button" aria-pressed={view === "preview"} onClick={() => setView("preview")}>{isSheet(note.path) ? "Grid" : isCanvas(note.path) ? "Canvas" : drawing ? "Drawing" : "Preview"}</button>
                <button type="button" aria-pressed={view === "source"} onClick={() => setView("source")}>Source</button>
              </div>
            </>
          )}
        </>
      )}
      context={(
        <>
          {note && !base && !overlay && !shownAttachment && <NoteCard note={note} />}
          {note && !base && !overlay && !shownAttachment && (
            <ContextPanel host={host} path={note.path} revision={note.revision} refresh={filesVersion}
              onOpen={(next) => void openPath(next)} />
          )}
          {tasksOn && tasks.selected && (
            <TaskDetails task={tasks.selected} today={tasks.today} canWrite={canWrite}
              busy={tasks.pending !== null} onStatus={(status) => void tasks.setStatus(tasks.selected!, status)}
              onOpen={() => void openPath(tasks.selected!.path, { byte: tasks.selected!.start_byte })} />
          )}
          {inboxOn && inboxSelected && (
            <InboxDetails host={host} note={inboxSelected} canWrite={canWrite}
              onOpen={(path) => void openPath(path)}
              onProcessed={() => setFilesVersion((version) => version + 1)} />
          )}
          {inboxOn && !inboxSelected && <InboxSummary />}
          {dailyOn && dailyInfo && <DailyCard info={dailyInfo} today={today} />}
          {panels?.(context)}
        </>
      )}
      topRight={statusSlot?.(context)}
      settingsSections={[
        ...(dailyEnabled ? [{
          id: "daily", name: "Daily notes", icon: "calendar" as const,
          render: () => <DailySettingsSection host={host} />,
        }] : []),
        ...(objects.available ? [{
          id: "objects", name: "Objects", icon: "objects" as const,
          render: () => <ObjectsSettingsSection host={host} state={objects} canWrite={canWrite} />,
        }] : []),
        ...(settings?.(context) ?? []),
      ]}
      mobileFab={canCreateObject ? (
        <button type="button" className="fab" aria-label="New object" disabled={busy || !canWrite}
          onClick={() => setCreating({ type: null })}>
          <Icon name="plus" />
        </button>
      ) : undefined}
      probe={(
        <>
          <InboxProbe host={host} refresh={filesVersion} onChange={setInboxStatus} />
          {creating && canCreateObject && (
            <NewObjectDialog host={host} types={objects.types} initialType={creating.type} canWrite={canWrite}
              onClose={() => setCreating(null)}
              onCreated={(receipt, message) => void objectCreated(receipt.path, message)} />
          )}
        </>
      )}
    >
      {recoveryId && <p className="notice"><a href="#recovery">Review recovery record</a></p>}

      {tasksOn && !graphOn && (
        <TasksView state={tasks} canWrite={canWrite}
          onOpen={(task) => void openPath(task.path, { byte: task.start_byte })} />
      )}
      {inboxOn && !graphOn && (
        <InboxView host={host} canWrite={canWrite} refresh={filesVersion}
          selectedPath={inboxSelected?.path ?? null}
          onSelect={setInboxSelected}
          onOpen={(path) => void openPath(path)}
          onProcessed={() => setFilesVersion((version) => version + 1)} />
      )}
      {dailyOn && !graphOn && (
        <DailyView host={host} canWrite={canWrite} day={dailyDay} onDay={setDailyDay} today={today}
          onInfo={setDailyInfo} onStatus={setStatus} onRecovery={setRecoveryId}
          openPath={(next, at) => void openPath(next, at)}
          onCreated={() => setFilesVersion((version) => version + 1)} />
      )}
      {graphOn && (
        <GraphView host={host} current={note?.path ?? null} refresh={filesVersion}
          onOpen={(next) => void openPath(next)} />
      )}
      {base && !overlay && (
        <BaseView host={host} target={base} canWrite={canWrite} refresh={filesVersion}
          onOpen={(next) => void openPath(next)} onTarget={setBase} />
      )}
      {!note && !base && !overlay && (
        <p className="instruction">Open a note from the sidebar.</p>
      )}
      {shownAttachment && (
        <section className="att-view" key={shownAttachment.path}>
          <DocHeader path={shownAttachment.path} name={baseName(shownAttachment.path)} />
          {shownAttachment.kind.kind === "image" && (
            <ImageView host={host} path={shownAttachment.path} mime={shownAttachment.kind.mime} />
          )}
          {shownAttachment.kind.kind === "text" && (
            <TextView host={host} path={shownAttachment.path} language={shownAttachment.kind.language} />
          )}
          {shownAttachment.kind.kind !== "image" && shownAttachment.kind.kind !== "text" && (
            <ExternalFile host={host} path={shownAttachment.path} kind={shownAttachment.kind} />
          )}
        </section>
      )}
      {note && !base && !overlay && !shownAttachment && (
        <section>
          <DocHeader path={note.path} name={noteName(note.path)} hideName={titleInBody} />
          {view === "preview" && isSheet(note.path) && (
            <SheetView key={note.path} host={host} note={note} canWrite={canWrite}
              onNote={setNote} onStatus={setStatus} />
          )}
          {view === "preview" && isCanvas(note.path) && (
            <CanvasView key={note.path} host={host} note={note} canWrite={canWrite}
              onNote={setNote} onStatus={setStatus} onOpen={(next) => void openPath(next)} />
          )}
          {view === "preview" && drawing && (
            <Suspense fallback={<p className="instruction">Opening the drawing…</p>}>
              <DrawingEditor key={note.path} host={host} note={note} canWrite={canWrite}
                onNote={setNote} onStatus={setStatus} onRecovery={setRecoveryId} />
            </Suspense>
          )}
          {view === "preview" && !isSheet(note.path) && !isCanvas(note.path) && !drawing && (
            <Preview key={note.path} host={host} note={note} canWrite={canWrite}
              onNote={setNote} onStatus={setStatus} onRecovery={setRecoveryId} anchor={anchor}
              onFilesImported={refreshFiles}
              openPath={(next, at) => void openPath(next, at)} />
          )}
          {view === "source" && <div className={canWriteSource ? "editor with-replacement" : "editor"}>
            {draftConflict && (
              <div className="banner draft-conflict" role="alert">
                <p>This part of the note changed elsewhere, so your edit was not saved. Your text is kept below until you choose.</p>
                <p>Your version:</p>
                <pre>{draftConflict.mine}</pre>
                <p>Latest version:</p>
                <pre>{draftConflict.theirs}</pre>
                <div className="actions">
                  <button type="button" onClick={() => void (async () => {
                    if (!note) return;
                    const latest = await host.readNote(note.path);
                    const patches = wholeNotePatches(latest.source, draftConflict.mine);
                    if (patches.length > 0) {
                      const saved = await host.editNote({ path: note.path, revision: latest.revision, patches });
                      setNote(saved);
                    }
                    await host.clearDraft?.(note.path).catch(() => undefined);
                    setDraftConflict(null);
                    setStatus("Saved your version.");
                  })()}>Keep mine</button>
                  <button type="button" className="secondary" onClick={() => void (async () => {
                    if (!note) return;
                    await host.clearDraft?.(note.path).catch(() => undefined);
                    setDraftConflict(null);
                    setStatus("Kept the latest version; your draft was discarded.");
                  })()}>Keep theirs</button>
                  <button type="button" className="secondary"
                    onClick={() => void navigator.clipboard?.writeText(draftConflict.mine).then(() => setStatus("Copied."))}>
                    Copy my text
                  </button>
                </div>
              </div>
            )}
            <label>
              Markdown
              <textarea key={note.path + ":" + note.revision} value={source}
                readOnly spellCheck={false} onSelect={select} onClick={select} onKeyUp={select} />
            </label>
            {canWriteSource && (
              <form className="replacement" onSubmit={save}>
                <p className="instruction">
                  {selection
                    ? selection.start === selection.end
                      ? "Text will be inserted at the cursor."
                      : "Selected text"
                    : "Select text or place the cursor in the Markdown source."}
                </p>
                {selectedText && <pre className="selection">{selectedText}</pre>}
                <label>
                  Replacement
                  <textarea value={replacement} onChange={(event) => setReplacement(event.currentTarget.value)}
                    disabled={busy} spellCheck={false} data-markdown-replacement />
                </label>
                <div className="actions">
                  <button disabled={!canSave}>Save change</button>
                  {canBatch && (
                    <button type="button" className="secondary" disabled={!canSave || queue.length >= 6}
                      onClick={enqueueEdit}>Add edit to batch</button>
                  )}
                </div>
              </form>
            )}
          </div>}
        </section>
      )}
    </Shell>
  );
}
