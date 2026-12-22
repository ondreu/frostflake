import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { writeProperty } from "./bases";
import { errorMessage, type NoteHost, type ObjectType } from "./host";

// An object notebook's Inbox (Convert, Append, Mark processed) loads on demand.
const ObjectInbox = lazy(() => import("./object-dialogs").then((module) => ({ default: module.ObjectInbox })));
import { Icon } from "./icons";
import { InboxCapture, InboxDays, InboxEmpty, InboxRow } from "./inbox-parts";
import { afterMove, withDrawingSaved } from "./drawing-model";
import { useGlideList } from "./use-glide-list";
import { useNoteWords } from "./task-parts";
import { t } from "./i18n";
import {
  inboxGroups, inboxNotes, patchedText, planProcess, type InboxCandidate, type InboxGroup, type InboxNote,
  type ProcessingMode,
} from "./inbox-model";
import { DEFAULT_DAILY_APP_SETTINGS, dailySettings } from "./daily-model";
import { useSettings } from "./settings";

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
export function processInboxNote(
  host: NoteHost,
  note: { path: string },
  processing: ProcessingMode,
  folder: string,
): Promise<{ path: string; processed: boolean }> {
  // A drawing just drawn in is saved first.
  return withDrawingSaved(note.path, async () => {
    try {
      const { path, processed } = await processSaved(host, note, processing, folder);
      return { path, processed };
    } catch (error) {
      // Archiving moves the file and then marks it: it may have moved before it failed.
      const plan = planProcess(note, processing, folder);
      const there = (path: string) => host.readNote(path).then(() => true, () => false);
      if (plan.kind !== "edit" && !(await there(note.path)) && await there(plan.newPath)) throw afterMove(error, plan.newPath);
      throw error;
    }
  });
}

async function processSaved(
  host: NoteHost,
  note: { path: string },
  processing: ProcessingMode,
  folder: string,
): Promise<{ path: string; processed: boolean }> {
  // The shared-core host methods plan the same acts (flag/replace/move/
  // archive) with revision checks; use them when the host has them.
  if (host.processInboxNote) {
    const current = await host.readNote(note.path);
    return host.processInboxNote(note.path, current.revision, processing, folder);
  }
  const plan = planProcess(note, processing, folder);
  if (plan.kind === "edit") {
    await writeProperty(host, note.path, plan.edit);
    return { path: note.path, processed: true };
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
    await writeProperty(host, plan.newPath, { set: { processed: true } });
  }
  return { path: plan.newPath, processed: processing === "archive" };
}

/** What the check does under the setting, in words. */
function processingLabel(mode: ProcessingMode, folder: string): string {
  return mode === "move" ? t("inbox.doneMoves", "Moves to {folder}", { folder })
    : mode === "archive" ? t("inbox.doneArchives", "Moves to {folder}, marked as processed", { folder })
    : t("inbox.doneMarks", "Stays where it is, marked as processed");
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
      {!!count && <em className="count" aria-hidden="true">{count}</em>}
    </button>
  );
}

export function InboxView({ host, canWrite, refresh, selectedPath, onSelect, onOpen, onProcessed, objectTypes, inlineDetails }: {
  host: NoteHost;
  /** An object notebook's types: its Inbox processes items into objects instead of today's modes. */
  objectTypes?: ObjectType[] | null;
  canWrite: boolean;
  refresh: number;
  selectedPath: string | null;
  onSelect: (note: InboxNote | null) => void;
  /** Without a panel beside the list (a phone), a capture's choices open under it. */
  inlineDetails?: boolean;
  onOpen: (path: string) => void;
  /** Files changed elsewhere too (a processed capture), so the sidebar count follows. */
  onProcessed: () => void;
}) {
  const { settings, open } = useSettings();
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [undo, setUndo] = useState<(() => Promise<void>) | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const inbox = useInboxNotes(host, refresh + version, settings.inboxEnabled);
  const groups = inbox.groups;
  const glide = useGlideList(".inbox-day, .inbox-day > h3, .inbox-row, .inbox-empty");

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
      // Marking changes one line, so one click brings the exact earlier text back.
      const marks = settings.inboxProcessing === "flag" || settings.inboxProcessing === "replace";
      const before = marks ? await withDrawingSaved(note.path, () => host.readNote(note.path)) : null;
      await processInboxNote(host, note, settings.inboxProcessing, settings.inboxFolder);
      setStatus(t("inbox.processedOne", "Processed {title}.", { title: note.title }));
      setUndo(null);
      if (before) {
        const written = await host.readNote(note.path).catch(() => null);
        const plan = planProcess(note, settings.inboxProcessing, settings.inboxFolder);
        const patch = plan.kind === "edit" ? await host.planPropertyEdit(before.source, plan.edit).catch(() => null) : null;
        // Someone else may have written in between; then there is nothing safe to take back.
        if (written && patch && written.source === patchedText(before.source, patch)) setUndo(() => async () => {
          const { restore } = await import("./object-dialogs");
          await restore(host, written, before.source);
        });
      }
      setVersion((value) => value + 1);
      onProcessed();
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setPending(null);
    }
  }

  async function takeBack() {
    if (!undo) return;
    setPending("undo");
    try {
      await undo();
      setUndo(null);
      setStatus(t("inbox.undone", "Undone."));
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setPending(null);
      setVersion((value) => value + 1);
      onProcessed();
    }
  }

  async function saveCapture(text: string): Promise<boolean> {
    if (!host.captureNote) return false;
    setStatus("");
    try {
      const first = text.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim().slice(0, 80);
      const title = first || "Untitled capture";
      // A plain new note would get properties of its own and never show up here.
      await host.captureNote({ title, body: text, source: "app" });
      setStatus(t("inbox.saved", "Saved to the Inbox."));
      setVersion((value) => value + 1);
      onProcessed();
      return true;
    } catch (problem) {
      setStatus(errorMessage(problem));
      return false;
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

  const notes = groups ? inboxNotes(groups) : null;
  const hint = processingLabel(settings.inboxProcessing, settings.inboxFolder || "Inbox/Processed");
  return (
    <section className="inbox-view" aria-label="Inbox" ref={glide}>
      <header className="inbox-head">
        <h2>{t("workspace.inbox", "Inbox")}</h2>
        <p className="inbox-sub">{notes ? notes.length > 0 && t("inbox.waiting", "{count} to process", { count: notes.length }) : t("inbox.loading", "Loading…")}</p>
      </header>
      {canWrite && host.captureNote && <InboxCapture host={host} busy={pending !== null} onSave={saveCapture} />}
      <div className="inbox-status"><p role="status">{status || inbox.error}</p>
        {undo && <button type="button" className="ghost" data-inbox-undo disabled={pending !== null} onClick={() => void takeBack()}>
          <Icon name="undo" />{t("inbox.undoProcess", "Undo process")}</button>}
      </div>
      {notes && notes.length === 0 && <InboxEmpty />}
      <InboxDays items={notes ?? []} label={t("inbox.toProcess", "To process")} row={(note, when) => (
        <InboxRow key={note.path} leaving={pending === note.path} path={note.path} title={note.title} excerpt={note.excerpt} source={note.source} created={note.created} when={when}
          selected={note.path === (inlineDetails ? opened : selectedPath)} busy={pending !== null}
          doneLabel={t("inbox.processOne", "Process {title}", { title: note.title })} doneHint={hint}
          onDone={canWrite ? () => void process(note) : undefined}
          onOpen={() => onOpen(note.path)} onSelect={() => { if (inlineDetails) setOpened(opened === note.path ? null : note.path); else onSelect(note); }}
          actions={canWrite && <button type="button" className="ghost" aria-label={t("inbox.moreFor", "More for {title}", { title: note.title })}
            aria-expanded={note.path === (inlineDetails ? opened : selectedPath)}
            onClick={() => { if (inlineDetails) setOpened(opened === note.path ? null : note.path); else onSelect(note); }}>{t("inbox.more", "More…")}</button>}
          />
      )} />
      {inlineDetails && notes?.some((note) => note.path === opened) && <div className="inbox-sheet">
        <InboxDetails host={host} note={notes.find((note) => note.path === opened)!} canWrite={canWrite} onOpen={onOpen}
          onProcessed={() => { setOpened(null); setVersion((value) => value + 1); onProcessed(); }} onClose={() => setOpened(null)} />
      </div>}
    </section>
  );
}

/** The context panel for the selected capture (the Tasks view's TaskDetails place). */
export function InboxDetails({ host, note, canWrite, onOpen, onProcessed, onClose }: {
  host: NoteHost;
  note: InboxNote;
  canWrite: boolean;
  onOpen: (path: string) => void;
  onProcessed: () => void;
  /** Where it opened over the list. */
  onClose?: () => void;
}) {
  const { settings } = useSettings();
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [folder, setFolder] = useState("");
  const [taskText, setTaskText] = useState("");
  const [targetPath, setTargetPath] = useState("");
  const [paths, setPaths] = useState<string[]>([]);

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
    await act("process", () => processInboxNote(host, note, settings.inboxProcessing, settings.inboxFolder), `Processed ${note.title}.`);
  }

  async function fileInto() {
    const target = folder.trim() || settings.inboxFolder;
    await act("file", () => processInboxNote(host, note, "move", target), `Filed in ${folder.trim() || settings.inboxFolder || "Inbox/Processed"}.`);
  }

  async function turnIntoTask() {
    await act("task", () => withDrawingSaved(note.path, async () => {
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
    }), "Task added to today’s daily note.");
  }

  async function moveIntoNote() {
    if (!targetPath) return;
    await act("move", () => withDrawingSaved(note.path, async () => {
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
    }), `Moved into ${targetPath}.`);
  }

  async function archive() {
    await act("archive", () => processInboxNote(host, note, "archive", settings.inboxFolder), "Archived.");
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
  const words = useNoteWords();

  return (
    <>
      <section className="ctx-card" aria-label="Selected capture">
        <div className="inbox-card-head"><h3>{note.title}</h3>
          {onClose && <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>}</div>
        {note.excerpt && <p>{words(note.excerpt)}</p>}
        <p className="ctx-path">{note.path}</p>
        <div className="actions">
          {canWrite && (
            <button type="button" className="primary" disabled={pending !== null} title={processingLabel(settings.inboxProcessing, settings.inboxFolder || "Inbox/Processed")}
              onClick={() => void process()}>
              <Icon name="check" />{pending === "process" ? t("inbox.processing", "Processing…") : t("inbox.process", "Process")}
            </button>
          )}
          <button type="button" className="secondary" onClick={() => onOpen(note.path)}>{t("inbox.openNote", "Open note")}</button>
        </div>
      </section>
      <section className="ctx-section inbox-choices" role="group" aria-label="Capture details">
        {canAct && (
          <>
            <h4>{t("inbox.orTask", "Make it a task")}</h4>
            <div className="inbox-choice">
              <input aria-label={t("inbox.taskText", "Task text")} value={taskText}
                disabled={pending !== null} onChange={(event) => setTaskText(event.currentTarget.value)} />
              <button type="button" className="secondary" aria-label={t("inbox.turnIntoTask", "Turn into a task")} disabled={pending !== null || !taskText.trim()} onClick={() => void turnIntoTask()}>
                {pending === "task" ? t("inbox.adding", "Adding…") : t("inbox.addTask", "Add")}
              </button>
            </div>
            <h4>{t("inbox.orNote", "Add it to a note")}</h4>
            <div className="inbox-choice">
              <input list="inbox-notes" aria-label={t("inbox.moveInto", "Move into note")} value={targetPath} placeholder={t("inbox.chooseNote", "Choose a note…")}
                disabled={pending !== null} onChange={(event) => setTargetPath(event.currentTarget.value)} />
              <datalist id="inbox-notes">{paths.filter((path) => path !== note.path).map((path) => <option key={path} value={path} />)}</datalist>
              <button type="button" className="secondary" aria-label={t("inbox.moveIntoNote", "Move into note")} disabled={pending !== null || targetPath === note.path || !paths.includes(targetPath)} onClick={() => void moveIntoNote()}>
                {pending === "move" ? t("inbox.adding", "Adding…") : t("inbox.addTask", "Add")}
              </button>
            </div>
            <h4>{t("inbox.orFolder", "Put it in a folder")}</h4>
            <div className="inbox-choice">
              <input aria-label={t("inbox.fileFolder", "File into folder")} value={folder} placeholder={settings.inboxFolder || "Inbox/Processed"}
                disabled={pending !== null} onChange={(event) => setFolder(event.currentTarget.value)} />
              <button type="button" className="secondary" disabled={pending !== null} onClick={() => void fileInto()}>
                {pending === "file" ? t("inbox.filing", "Moving…") : t("inbox.file", "Move")}
              </button>
            </div>
            <button type="button" className="ghost" disabled={pending !== null} onClick={() => void archive()}>
              {pending === "archive" ? t("inbox.archiving", "Archiving…") : t("inbox.archive", "Archive")}
            </button>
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
        <h3>{t("workspace.inbox", "Inbox")}</h3>
        <p>{t("inbox.summary", "Pick a capture to make it a task, add it to a note or put it in a folder.")}</p>
        <dl className="inbox-summary"><dt>{t("inbox.whenDone", "When you check one off")}</dt>
          <dd>{processingLabel(settings.inboxProcessing, settings.inboxFolder || "Inbox/Processed")}</dd></dl>
        <button type="button" className="secondary" onClick={() => open("inbox")}>{t("inbox.settings", "Inbox settings")}</button>
      </section>
    </>
  );
}
