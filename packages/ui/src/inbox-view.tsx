import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { writeProperty } from "./bases";
import { errorMessage, type NoteHost, type ObjectType } from "./host";

// An object notebook's Inbox (Convert, Append, Mark processed) loads on demand.
const ObjectInbox = lazy(() => import("./object-dialogs").then((module) => ({ default: module.ObjectInbox })));
import { Icon } from "./icons";
import { t } from "./i18n";
import {
  captureBody, inboxGroups, planProcess, type InboxCandidate, type InboxGroup, type InboxNote,
  type ProcessingMode,
} from "./inbox-model";
import { DEFAULT_DAILY_APP_SETTINGS, dailySettings } from "./daily-model";
import { useSettings } from "./settings";
import { dateLink, relativeDate } from "./units";

// The Inbox view: the vault's captures (notes with an `inbox` source that
// are not processed yet), grouped by source, newest first. Gathering uses
// the host's existing methods — list the notes, read each one, and read its
// properties through the shared core; the automatic base's columns are only
// the most-used properties, so they cannot be relied on to carry `inbox`.
// Processing a capture applies the model's plan: a frontmatter edit through
// writeProperty (one byte patch, planned by the core), or a move through
// the host's move method when it has one.

/** Reads pages of 16 notes at a time so a large vault does not flood the host. */
async function gatherInbox(host: NoteHost): Promise<InboxCandidate[]> {
  const paths = (await host.listPaths()).filter((path) => /\.md$/i.test(path));
  const candidates: (InboxCandidate | null)[] = new Array(paths.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      const path = paths[index];
      try {
        const note = await host.readNote(path);
        const properties = await host.properties(note.source);
        candidates[index] = {
          path,
          properties: properties.properties ?? [],
          source: note.source,
        };
      } catch {
        // Deleted since it was listed, or unreadable: not a capture to show.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, paths.length) }, () => worker()));
  return candidates.filter((candidate): candidate is InboxCandidate => candidate !== null);
}

type InboxState = {
  /** Null until the first load lands. */
  groups: InboxGroup[] | null;
  count: number;
  error: string;
  reload: () => Promise<void>;
};

/** Loads the captures (again when `refresh` changes), like `useTasks`. */
function useInboxNotes(host: NoteHost, refresh: number, enabled: boolean): InboxState {
  const [groups, setGroups] = useState<InboxGroup[] | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const run = ++latest.current;
    try {
      const next = inboxGroups(await gatherInbox(host));
      if (run !== latest.current) return;
      setGroups(next);
      setError("");
    } catch (problem) {
      if (run === latest.current) setError(errorMessage(problem));
    }
  }, [host, enabled]);

  useEffect(() => { if (enabled) void reload(); }, [enabled, reload, refresh]);

  return {
    groups,
    count: groups?.reduce((sum, group) => sum + group.notes.length, 0) ?? 0,
    error,
    reload,
  };
}

/** Applies the processing plan for one capture under its mode. */
export async function processInboxNote(
  host: NoteHost,
  note: { path: string },
  processing: ProcessingMode,
  folder: string,
): Promise<void> {
  // The shared-core host methods plan the same acts (flag/replace/move/
  // archive) with revision checks; use them when the host has them.
  if (host.processInboxNote) {
    const current = await host.readNote(note.path);
    await host.processInboxNote(note.path, current.revision, processing, folder);
    return;
  }
  const plan = planProcess(note, processing, folder);
  if (plan.kind === "edit") {
    await writeProperty(host, note.path, plan.edit);
    return;
  }
  if (!host.moveNote) {
    throw {
      kind: "failed", code: "move_unavailable",
      message: "This host cannot move notes yet, so the capture was not processed. Choose the Flag or Replace mode in Settings → Inbox.",
    };
  }
  const current = await host.readNote(note.path);
  await host.moveNote(note.path, current.revision, plan.newPath);
  if (processing === "archive") {
    const moved = await host.readNote(plan.newPath);
    await writeProperty(host, plan.newPath, { set: { processed: true } });
    void moved;
  }
}

function processingLabel(mode: ProcessingMode): string {
  return mode === "replace" ? "Replace the source with processed"
    : mode === "move" ? "Move to a folder"
    : mode === "archive" ? "Move to a folder, then flag processed" : "Add processed: true";
}

/** A capture's created date, relative when the setting asks for it. */
function Created({ value, relative }: { value: string; relative: boolean }) {
  if (!value) return null;
  const day = relative && /^\d{4}-\d{2}-\d{2}/.test(value) ? dateLink(value.slice(0, 10)) : null;
  return <span className="inbox-created"><time dateTime={value} title={value}>{day ? relativeDate(day, new Date()) : value}</time></span>;
}

/** What the inbox looks like from outside the view: switched on, and how many captures wait (null until the first load). */
export type InboxStatus = { enabled: boolean; count: number | null };

/**
 * Loads the captures once for the sidebar row and the phone dock's badge, and
 * reports the count. It renders nothing; mount it where the settings are
 * readable (the shell's `probe` slot). The view loads its own list.
 */
export function InboxProbe({ host, refresh, onChange }: {
  host: NoteHost;
  refresh: number;
  onChange: (status: InboxStatus) => void;
}) {
  const { settings } = useSettings();
  const inbox = useInboxNotes(host, refresh, settings.inboxEnabled);
  const count = inbox.groups ? inbox.count : null;
  useEffect(() => { onChange({ enabled: settings.inboxEnabled, count }); }, [onChange, settings.inboxEnabled, count]);
  return null;
}

/** The sidebar's Inbox row, with the unprocessed count; hidden when the inbox is off. */
export function InboxNav({ count, current, onOpen }: {
  /** The unprocessed count from `InboxProbe`; null until it is known. */
  count: number | null;
  current: boolean;
  onOpen: () => void;
}) {
  const { settings } = useSettings();
  if (!settings.inboxEnabled) return null;
  return (
    <button type="button" className="row inbox-open" aria-current={current}
      aria-label={count !== null ? `Inbox, ${count} unprocessed` : "Inbox"}
      onClick={onOpen}>
      <Icon name="inbox" /><span>Inbox</span>
      {count !== null && <em className="count" aria-hidden="true">{count}</em>}
    </button>
  );
}

export function InboxView({ host, canWrite, refresh, selectedPath, onSelect, onOpen, onProcessed, objectTypes }: {
  host: NoteHost;
  /** An object notebook's types: its Inbox processes items into objects instead of today's modes. */
  objectTypes?: ObjectType[] | null;
  canWrite: boolean;
  refresh: number;
  selectedPath: string | null;
  onSelect: (note: InboxNote | null) => void;
  onOpen: (path: string) => void;
  /** Files changed elsewhere too (a processed capture), so the sidebar count follows. */
  onProcessed: () => void;
}) {
  const { settings, open } = useSettings();
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [capture, setCapture] = useState("");
  const [savingCapture, setSavingCapture] = useState(false);
  const inbox = useInboxNotes(host, refresh + version, settings.inboxEnabled);
  const groups = inbox.groups;

  // A processed (or deleted) capture leaves the list; its selection goes with it.
  useEffect(() => {
    if (!groups || !selectedPath) return;
    if (!groups.some((group) => group.notes.some((note) => note.path === selectedPath))) {
      onSelect(null);
    }
  }, [groups, selectedPath, onSelect]);

  async function process(note: InboxNote) {
    setPending(note.path);
    setStatus("");
    try {
      await processInboxNote(host, note, settings.inboxProcessing, settings.inboxFolder);
      setStatus(`Processed ${note.title}.`);
      setVersion((value) => value + 1);
      onProcessed();
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setPending(null);
    }
  }

  async function saveCapture() {
    const text = capture.trim();
    if (!text || savingCapture || !host.createNote) return;
    setSavingCapture(true);
    setStatus("");
    try {
      const first = text.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim().slice(0, 80);
      const title = first || "Untitled capture";
      const today = new Date().toLocaleDateString("en-CA");
      await host.createNote({ title, body: `---\ninbox: app\ncreated: ${today}\n---\n\n${text}\n` });
      setCapture("");
      setCapturing(false);
      setStatus("Saved to the inbox.");
      setVersion((value) => value + 1);
      onProcessed();
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setSavingCapture(false);
    }
  }

  if (objectTypes && settings.inboxEnabled) {
    return <Suspense fallback={<p role="status">{t("inbox.loading", "Loading…")}</p>}>
      <ObjectInbox host={host} types={objectTypes} canWrite={canWrite} refresh={refresh} onOpen={onOpen} onProcessed={onProcessed} />
    </Suspense>;
  }

  if (!settings.inboxEnabled) {
    return (
      <section className="inbox-view" aria-label="Inbox">
        <p className="instruction">The inbox is off. Turn it on in Settings → Inbox.</p>
        <button type="button" className="secondary" onClick={() => open("inbox")}>Inbox settings</button>
      </section>
    );
  }

  return (
    <section className="inbox-view" aria-label="Inbox">
      <header className="inbox-head">
        <div>
          <h2>Inbox</h2>
          <p className="inbox-sub">{groups ? `${inbox.count} ${inbox.count === 1 ? "capture" : "captures"}` : "Loading…"}</p>
        </div>
        <span className="grow" />
        <p className="status" role="status">{status || inbox.error}</p>
        {canWrite && <button type="button" className="secondary" disabled={savingCapture}
          onClick={() => setCapturing(!capturing)}>{capturing ? "Cancel" : "Capture"}</button>}
      </header>
      {capturing && <form className="inbox-capture" onSubmit={(event) => { event.preventDefault(); void saveCapture(); }}>
        <label>{t("inbox.capture", "Capture something")}
          <textarea autoFocus value={capture} disabled={savingCapture}
            placeholder={t("inbox.captureHint", "A thought, a link, a quote…")}
            onChange={(event) => setCapture(event.currentTarget.value)} />
        </label>
        <div className="actions">
          <button type="submit" disabled={!capture.trim() || savingCapture}>{savingCapture ? "Saving…" : "Save to inbox"}</button>
          <button type="button" className="secondary" disabled={savingCapture} onClick={() => setCapturing(false)}>Cancel</button>
        </div>
        {!host.createNote && <p className="instruction">Capture needs a host that can create notes.</p>}
      </form>}
      {groups && groups.length === 0 && (
        <p className="instruction">No unprocessed captures. Notes with an <code>inbox</code> property and no <code>processed: true</code> appear here.</p>
      )}
      {groups?.map((group) => (
        <section key={group.source} className="inbox-group" aria-label={`Inbox: ${group.source}`}>
          <h3>
            <span className="tag teal inbox-chip">{group.source}</span>
            <span className="inbox-group-count">{group.notes.length}</span>
          </h3>
          <ul className="inbox-list">
            {group.notes.map((note) => (
              <li key={note.path} data-path={note.path}
                className={note.path === selectedPath ? "inbox-row selected" : "inbox-row"}
                aria-current={note.path === selectedPath || undefined}
                onClick={() => onSelect(note)}>
                <div className="inbox-row-main">
                  <button type="button" className="link inbox-title" title={note.path}
                    onClick={() => onOpen(note.path)}>{note.title}</button>
                  {note.preview && <span className="inbox-preview">{note.preview}</span>}
                </div>
                <Created value={note.created} relative={settings.relativeDates} />
                {canWrite && (
                  <button type="button" className="secondary inbox-process"
                    aria-label={`Process ${note.title}`}
                    disabled={pending === note.path}
                    onClick={() => void process(note)}>
                    {pending === note.path ? "Processing…" : "Process"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

/** The context panel for the selected capture (the Tasks view's TaskDetails place). */
export function InboxDetails({ host, note, canWrite, onOpen, onProcessed }: {
  host: NoteHost;
  note: InboxNote;
  canWrite: boolean;
  onOpen: (path: string) => void;
  onProcessed: () => void;
}) {
  const { settings } = useSettings();
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [folder, setFolder] = useState("");
  const [taskText, setTaskText] = useState("");
  const [targetPath, setTargetPath] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const firstLine = captureBody(note.path ? "" : "").split(/\r\n|\n/)[0] ?? "";

  async function act(kind: string, run: () => Promise<{ path: string; processed: boolean }>, done: string) {
    setPending(kind);
    setStatus("");
    try {
      const receipt = await run();
      setStatus(done);
      void receipt;
      onProcessed();
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setPending(null);
    }
  }

  async function process() {
    await act("process", async () => {
      if (host.processInboxNote) {
        const current = await host.readNote(note.path);
        return host.processInboxNote(note.path, current.revision, settings.inboxProcessing, settings.inboxFolder);
      }
      await processInboxNote(host, note, settings.inboxProcessing, settings.inboxFolder);
      const after = await host.readNote(note.path).catch(() => null);
      return { path: after?.path ?? note.path, processed: true };
    }, `Processed ${note.title}.`);
  }

  async function fileInto() {
    const target = folder.trim() || settings.inboxFolder;
    await act("file", async () => {
      if (host.processInboxNote) {
        const current = await host.readNote(note.path);
        return host.processInboxNote(note.path, current.revision, "move", target);
      }
      const { moveTarget } = await import("./inbox-model");
      const newPath = moveTarget(note.path, target);
      const current = await host.readNote(note.path);
      await host.moveNote!(note.path, current.revision, newPath);
      return { path: newPath, processed: false };
    }, `Filed in ${folder.trim() || settings.inboxFolder || "Inbox/Processed"}.`);
  }

  async function turnIntoTask() {
    await act("task", async () => {
      const text = taskText.trim() || note.preview;
      if (!text) throw { kind: "failed", code: "empty_capture_body", message: "This capture has no line to turn into a task." };
      // Capture-to-task is a UI daily write: it passes the settings the
      // Daily view uses, never the vault's detected convention silently.
      const effective = dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, ...settings });
      if (host.turnCaptureIntoTask) {
        const current = await host.readNote(note.path);
        return host.turnCaptureIntoTask(note.path, current.revision, undefined, effective);
      }
      await host.addTask!(text, undefined, effective);
      const current = await host.readNote(note.path);
      const patch = await host.planPropertyEdit(current.source, { set: { processed: true } });
      if (patch) await host.editNote({ path: note.path, revision: current.revision, patches: [patch] });
      return { path: note.path, processed: true };
    }, "Task added to today’s daily note.");
  }

  async function moveIntoNote() {
    if (!targetPath) return;
    await act("move", async () => {
      if (host.moveCaptureIntoNote) {
        const current = await host.readNote(note.path);
        return host.moveCaptureIntoNote(note.path, current.revision, targetPath);
      }
      const target = await host.readNote(targetPath);
      const capture = await host.readNote(note.path);
      const { appendCaptureBody } = await import("./inbox-model");
      const replacement = appendCaptureBody(target.source, capture.source);
      const startByte = new TextEncoder().encode(target.source).length;
      await host.editNote({ path: targetPath, revision: target.revision, patches: [{ startByte, endByte: startByte, replacement }] });
      const patch = await host.planPropertyEdit(capture.source, { set: { processed: true } });
      if (patch) await host.editNote({ path: note.path, revision: capture.revision, patches: [patch] });
      return { path: note.path, processed: true };
    }, `Moved into ${targetPath}.`);
  }

  async function archive() {
    await act("archive", async () => {
      if (host.processInboxNote) {
        const current = await host.readNote(note.path);
        return host.processInboxNote(note.path, current.revision, "archive", settings.inboxFolder);
      }
      await processInboxNote(host, note, "archive", settings.inboxFolder);
      return { path: note.path, processed: true };
    }, "Archived.");
  }

  useEffect(() => {
    setTaskText(note.preview);
    setFolder("");
    setTargetPath("");
    setStatus("");
    if (!host.listPaths) return;
    let live = true;
    void host.listPaths().then((items) => { if (live) setPaths(items.filter((path) => /\.md$/i.test(path))); }, () => {});
    return () => { live = false; };
  }, [host, note.path, note.preview]);

  const canAct = canWrite && !!host.processInboxNote;
  void firstLine;

  return (
    <>
      <section className="ctx-card" aria-label="Selected capture">
        <p className="ctx-kicker">Inbox · {note.source}</p>
        <h3>{note.title}</h3>
        <p className="ctx-path">{note.path}</p>
        <p className="ctx-meta">
          {note.created && <span>Created {note.created}</span>}
          <span>Source {note.source}</span>
        </p>
      </section>
      <section className="ctx-section" role="group" aria-label="Capture details">
        <h4>Capture</h4>
        {note.preview && <p>{note.preview}</p>}
        <dl>
          <dt>Processing</dt>
          <dd>{processingLabel(settings.inboxProcessing)}{settings.inboxProcessing === "move" ? ` (${settings.inboxFolder || "Inbox/Processed"})` : ""}</dd>
        </dl>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => onOpen(note.path)}>Open note</button>
          {canWrite && (
            <button type="button" disabled={pending !== null} onClick={() => void process()}>
              {pending === "process" ? "Processing…" : "Process"}
            </button>
          )}
        </div>
        {canAct && (
          <>
            <label>{t("inbox.fileFolder", "File into folder")}
              <input aria-label={t("inbox.fileFolder", "File into folder")} value={folder} placeholder={settings.inboxFolder || "Inbox/Processed"}
                disabled={pending !== null} onChange={(event) => setFolder(event.currentTarget.value)} />
            </label>
            <div className="actions">
              <button type="button" className="secondary" disabled={pending !== null} onClick={() => void fileInto()}>
                {pending === "file" ? "Filing…" : t("inbox.file", "File")}
              </button>
              <button type="button" className="secondary" disabled={pending !== null} onClick={() => void archive()}>
                {pending === "archive" ? "Archiving…" : t("inbox.archive", "Archive")}
              </button>
            </div>
            <label>{t("inbox.taskText", "Task text")}
              <input aria-label={t("inbox.taskText", "Task text")} value={taskText}
                disabled={pending !== null} onChange={(event) => setTaskText(event.currentTarget.value)} />
            </label>
            <div className="actions">
              <button type="button" className="secondary" disabled={pending !== null || !taskText.trim()} onClick={() => void turnIntoTask()}>
                {pending === "task" ? "Adding…" : t("inbox.turnIntoTask", "Turn into a task")}
              </button>
            </div>
            <label>{t("inbox.moveInto", "Move into note")}
              <select aria-label={t("inbox.moveInto", "Move into note")} value={targetPath}
                disabled={pending !== null} onChange={(event) => setTargetPath(event.currentTarget.value)}>
                <option value="">{t("inbox.chooseNote", "Choose a note…")}</option>
                {paths.map((path) => <option key={path} value={path}>{path}</option>)}
              </select>
            </label>
            <div className="actions">
              <button type="button" className="secondary" disabled={pending !== null || !targetPath} onClick={() => void moveIntoNote()}>
                {pending === "move" ? "Moving…" : t("inbox.moveIntoNote", "Move into note")}
              </button>
            </div>
          </>
        )}
        {status && <p role="status">{status}</p>}
      </section>
    </>
  );
}

/** The quick-capture dialog: title, body, and tags into the Inbox. */
export function CaptureDialog({ host, source, onClose, onCaptured }: {
  host: NoteHost;
  source: string;
  onClose: () => void;
  onCaptured?: (path: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);

  const label = t("inbox.captureTitle", "Capture to Inbox");
  return (
    <dialog ref={dialog} className="new-object" aria-label={label} onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !host.captureNote) return;
        const firstLine = body.split(/\r\n|\n/).map((line) => line.trim()).find(Boolean) ?? "";
        const finalTitle = title.trim() || firstLine;
        if (!finalTitle) { setError(t("inbox.captureEmpty", "Write a title or a first line.")); return; }
        setSaving(true);
        setError("");
        try {
          const tags = tagsText.split(",").map((tag) => tag.trim()).filter(Boolean);
          const receipt = await host.captureNote({ title: finalTitle, body, source, tags });
          setSaved(receipt.path);
          onCaptured?.(receipt.path);
        } catch (problem) {
          setError(errorMessage(problem));
        } finally {
          setSaving(false);
        }
      }}>
        <h2>{label}</h2>
        <p className="instruction">{t("inbox.captureHint", "Saved to your Inbox from {source}. Open Inbox to process it.", { source })}</p>
        <label>{t("inbox.title", "Title")} <span className="hint">{t("inbox.titleOptional", "(or leave empty for the first line)")}</span>
          <input value={title} autoFocus disabled={saving} onChange={(event) => setTitle(event.currentTarget.value)} />
        </label>
        <label>{t("inbox.body", "Capture")}
          <textarea value={body} rows={5} disabled={saving} onChange={(event) => setBody(event.currentTarget.value)} />
        </label>
        <label>{t("inbox.tags", "Tags")} <span className="hint">{t("inbox.tagsHint", "(comma-separated, optional)")}</span>
          <input value={tagsText} disabled={saving} onChange={(event) => setTagsText(event.currentTarget.value)} />
        </label>
        {error && <p role="alert" className="notice">{error}</p>}
        {saved && <p role="status" title={saved}>{t("inbox.capturedTo", "Saved to your Inbox. Open Inbox to process it.")}</p>}
        <div className="actions">
          <button type="submit" disabled={saving}>{saving ? t("inbox.capturing", "Capturing…") : t("inbox.capture", "Capture")}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>
            {t("common.close", "Close")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** The context panel while no capture is selected: what the view is and where its settings live. */
export function InboxSummary() {
  const { settings, open } = useSettings();
  return (
    <>
      <section className="ctx-card" aria-label="Inbox view">
        <p className="ctx-kicker">Saved view</p>
        <h3>Inbox</h3>
        <p className="ctx-path">Captures across the vault</p>
      </section>
      <section className="ctx-section" role="group" aria-label="Inbox view settings">
        <h4>View</h4>
        <dl>
          <dt>Filter</dt>
          <dd>Notes you captured that you have not processed yet</dd>
          <dt>Sort</dt>
          <dd>Created, newest first</dd>
          <dt>Group</dt>
          <dd>By source</dd>
          <dt>Processing</dt>
          <dd>{processingLabel(settings.inboxProcessing)}{settings.inboxProcessing === "move" ? ` (${settings.inboxFolder || "Inbox/Processed"})` : ""}</dd>
        </dl>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => open("inbox")}>Inbox settings</button>
        </div>
        <p className="ctx-hint">Select a capture to see its details here. Processing follows the setting (Settings → Inbox).</p>
      </section>
    </>
  );
}
