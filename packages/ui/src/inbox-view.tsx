import { badgeText } from "./tasks-model.ts";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { foldersOfVault } from "./vault-paths.ts";
import { errorMessage, type NoteHost, type ObjectType } from "./host";
import { Popover, MenuItem, boxOf } from "./base-popover";
import { Icon } from "./icons";
import { InboxCapture, InboxDays, InboxEmpty, InboxRow } from "./inbox-parts";
import { withDrawingSaved } from "./drawing-model";
import { gatherInbox } from "./inbox-gather.ts";
import { inboxActions, type InboxActions, type InboxSaid } from "./inbox-actions.ts";
import { captureRest, captureTags, convertCapture, finishCapture, inboxDone } from "./inbox-finish.ts";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { PopMenu } from "./pop-menu";
import { inboxMenu } from "./inbox-menu.ts";
import { appMenu } from "./menu-targets";
import { useNotebook } from "./notebook-kind";
import { doneWords } from "./rules-model.ts";
import { openTaskDialog, TASKS_CHANGED_EVENT } from "./task-dialog.tsx";
import { useGlideList } from "./use-glide-list";
import { useNoteWords } from "./task-parts";
import { useVaultRules, type RulesState } from "./use-rules.ts";
import { t } from "./i18n";
import { inboxGroups, inboxNotes, type InboxGroup, type InboxNote } from "./inbox-model";
import { useSettings } from "./settings";
import type { InboxDone } from "./host";
import { shownPath } from "./note-names.ts";
import { noteMoved } from "./use-note-names.ts";

const MakeWindow = lazy(() => import("./inbox-convert").then((module) => ({ default: module.MakeWindow })));
const AppendWindow = lazy(() => import("./inbox-convert").then((module) => ({ default: module.AppendWindow })));
const ProcessedItems = lazy(() => import("./inbox-convert").then((module) => ({ default: module.ProcessedItems })));

// The Inbox view of every vault: what its rule finds (without one, notes with
// an `inbox` source that are not processed yet), by day, newest first; see
// inbox-gather.ts. The check finishes a capture the way the settings say, and
// a capture can become a task, a note or an object, or part of a note.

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

const actionsOf = (host: NoteHost) => inboxActions(host, errorMessage);
/** A drawing is not text: it can be finished and moved, not poured into a note. */
const isDrawing = (path: string) => /\.excalidraw\.md$/i.test(path);

/** Everything one can do with a capture, the same in the list and in the panel. */
function useInbox(host: NoteHost, refresh: number): {
  actions: InboxActions; rules: RulesState; done: InboxDone; objects: boolean;
  finish: (note: InboxNote, how?: InboxDone) => void; toTask: (note: InboxNote) => void;
} {
  const { settings } = useSettings();
  const objects = useNotebook() === "objects";
  const rules = useVaultRules(host, refresh);
  const actions = actionsOf(host);
  const done = inboxDone(rules.rules, settings, objects);

  function finish(note: InboxNote, how: InboxDone = done) {
    const { title } = note;
    void actions.run(note.path, () => withDrawingSaved(note.path, async () => {
      const made = await finishCapture(host, note.path, how);
      noteMoved(note.path, made.path);
      const said: InboxSaid = { undo: async () => { await made.undo(); noteMoved(made.path, note.path); }, undoes: t("inbox.undoProcess", "Undo process"), text: how.to === "trash" ? t("inbox.movedToTrash", "Moved {title} to Trash.", { title })
        : how.to === "folder" ? t("inbox.movedTo", "Moved {title} to {folder}.", { title, folder: how.folder ?? "" })
        : t("inbox.processedOne", "Processed {title}.", { title }) };
      return { path: made.path, ...said };
    }));
  }

  function toTask(note: InboxNote) {
    void (async () => {
      const { source } = await host.readNote(note.path);
      const tags = captureTags((await host.properties(source)).properties ?? [], rules.rules);
      openTaskDialog({
        draft: { text: note.title, tags },
        capture: {
          rest: captureRest(source, note.title),
          keep: (make) => actions.run(note.path, () => withDrawingSaved(note.path, async () => {
            const made = await convertCapture(host, note.path, source, make);
            const undo = async () => { await made.undo(); window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path: made.path } })); };
            return { path: made.path, undo, undoes: t("inbox.undoConvert", "Undo convert"), open: made.path,
              text: t("inbox.madeTask", "Made the task {title}. The capture is in Trash.", { title: note.title }) };
          }), true),
        },
      });
    })().catch((error) => actions.say({ text: errorMessage(error), problem: true }));
  }
  return { actions, rules, done, objects, finish, toTask };
}

/** Task, or a note (an object, where notes have types). */
function ConvertButton({ note, objects, busy, inbox, primary = false }: {
  note: InboxNote; objects: boolean; busy: boolean; inbox: ReturnType<typeof useInbox>; primary?: boolean;
}) {
  const [at, setAt] = useState<Box | null>(null);
  const phone = useIsMobile();
  const choose = (run: () => void) => () => { setAt(null); run(); };
  const two = (name: string, says: string) => <>{name}<small>{says}</small></>;
  return <>
    <button type="button" className={primary ? "primary" : "secondary"} disabled={busy} data-inbox-convert aria-haspopup="menu" aria-expanded={at !== null}
      aria-label={t("inbox.convertOne", "Convert {title}", { title: note.title })} onClick={(event) => setAt(boxOf(event.currentTarget))}>
      {t("inbox.convert", "Convert to")}<Icon name="down" /></button>
    {at && <Popover label={t("inbox.convertTitle", "Convert “{title}”", { title: note.title })} anchor={at} sheet={phone} onClose={() => setAt(null)}>
      <div className="inbox-convert-menu">
        <MenuItem icon="tasks" label={two(t("inbox.convertTask", "Task…"), t("inbox.convertTaskHint", "Opens the task window with this name."))} onClick={choose(() => inbox.toTask(note))} />
        <MenuItem icon={objects ? "objects" : "file"} onClick={choose(() => inbox.actions.ask({ kind: "make", note }))}
          label={objects ? two(t("inbox.convertObject", "Object…"), t("inbox.convertObjectHint", "Pick a type and fill in its properties."))
            : two(t("inbox.convertNote", "Note…"), t("inbox.convertNoteHint", "Give it a name, a folder and properties."))} />
      </div>
    </Popover>}
  </>;
}

/** "More": all that can be done with one capture. */
function MoreButton({ note, inbox, canWrite, busy, onOpen, onDetails }: {
  note: InboxNote; inbox: ReturnType<typeof useInbox>; canWrite: boolean; busy: boolean; onOpen: () => void; onDetails: () => void;
}) {
  const { settings } = useSettings();
  const [at, setAt] = useState<Box | null>(null);
  const label = t("inbox.moreFor", "More for {title}", { title: note.title });
  const beside = appMenu.current?.openBeside;
  return <>
    <button type="button" className="icobtn" aria-label={label} title={t("inbox.more", "More")} disabled={busy} data-inbox-more
      aria-haspopup="menu" aria-expanded={at !== null} onClick={(event) => setAt(boxOf(event.currentTarget))}><Icon name="dots" /></button>
    {at && <PopMenu at={at} label={label} onClose={() => setAt(null)} items={inboxMenu(
      { canWrite, drawing: isDrawing(note.path), objects: inbox.objects, done: inbox.done, archive: settings.inboxFolder.trim() || "Inbox/Processed" },
      { open: onOpen, beside: beside && (() => beside(note.path)), details: onDetails, task: () => inbox.toTask(note), make: () => inbox.actions.ask({ kind: "make", note }),
        append: () => inbox.actions.ask({ kind: "append", note }), finish: (how) => inbox.finish(note, how) })} />}
  </>;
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
      {!!count && <em className="count" aria-hidden="true">{badgeText(count)}</em>}
    </button>
  );
}

export function InboxView({ host, canWrite, refresh, selectedPath, onSelect, onOpen, onProcessed, objectTypes, inlineDetails }: {
  host: NoteHost;
  /** An object notebook's types, to convert to. */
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
  const [opened, setOpened] = useState<string | null>(null);
  const { actions, rules, done, objects, finish, toTask } = useInbox(host, refresh);
  const { pending, said, ask, version } = useSyncExternalStore(actions.subscribe, actions.read);
  const inbox = useInboxNotes(host, refresh + version + rules.version, settings.inboxEnabled);
  const groups = inbox.groups;
  const glide = useGlideList(".inbox-day, .inbox-day > h3, .inbox-row, .inbox-empty");

  // The panel beside the list can change it too: whoever did, the rest of the app hears it here.
  const seen = useRef(version);
  const changed = useRef(onProcessed);
  changed.current = onProcessed;
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    changed.current();
  }, [version]);

  // A processed (or deleted) capture leaves the list; its selection goes with it.
  useEffect(() => {
    if (!groups || !selectedPath) return;
    if (!groups.some((group) => group.notes.some((note) => note.path === selectedPath))) {
      onSelect(null);
    }
  }, [groups, selectedPath, onSelect]);

  async function saveCapture(text: string): Promise<boolean> {
    if (!host.captureNote) return false;
    let saved = false;
    await actions.run("capture", async (before) => {
      const first = text.split(/\r?\n/)[0].replace(/^#+\s*/, "").trim();
      // A plain new note would get properties of its own and never show up here.
      await host.captureNote!({ title: first || "Untitled capture", body: text, source: "app" });
      saved = true;
      return { text: t("inbox.saved", "Saved to the Inbox."), undo: before?.undo, undoes: before?.undoes };
    });
    return saved;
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
  const busy = pending !== null;
  const hint = doneWords(done);
  const chosen = inlineDetails ? opened : selectedPath;
  const select = (note: InboxNote) => { if (inlineDetails) setOpened(opened === note.path ? null : note.path); else onSelect(note); };
  const problem = inbox.error || rules.problem;
  return (
    <section className={`inbox-view${objects ? " object-inbox" : ""}`} aria-label={t("workspace.inbox", "Inbox")} ref={glide}>
      <header className="inbox-head">
        <h2>{t("workspace.inbox", "Inbox")}</h2>
        <p className="inbox-sub">{notes ? notes.length > 0 && t("inbox.waiting", "{count} to process", { count: notes.length }) : !problem && t("inbox.loading", "Loading…")}</p>
      </header>
      {canWrite && host.captureNote && <InboxCapture host={host} busy={busy} onSave={saveCapture} />}
      <div className="inbox-status" data-said={said ? "" : undefined}><p role="status">{said?.text || problem}</p>
        {said?.open && <button type="button" className="link" data-inbox-made onClick={() => onOpen(said.open!)}>{t("inbox.openMade", "Open")}</button>}
        {said?.undo && <button type="button" className="ghost" data-inbox-undo disabled={busy} onClick={() => void actions.undo(t("inbox.undone", "Undone."))}>
          <Icon name="undo" />{said.undoes ?? t("common.undo", "Undo")}</button>}
        {!said && problem && <button type="button" className="secondary" onClick={() => open("inbox")}>{t("inbox.settings", "Inbox settings")}</button>}
      </div>
      {notes && notes.length === 0 && !problem && <InboxEmpty />}
      <InboxDays items={notes ?? []} label={t("inbox.toProcess", "To process")} row={(note, when) => (
        <InboxRow key={note.path} leaving={pending === note.path} path={note.path} title={note.title} excerpt={note.excerpt} source={note.source} created={note.created} when={when}
          selected={note.path === chosen} busy={busy}
          doneLabel={t("inbox.processOne", "Process {title}", { title: note.title })} doneHint={hint}
          onDone={canWrite ? () => finish(note) : undefined}
          onOpen={() => onOpen(note.path)} onSelect={() => select(note)}
          actions={canWrite && <>
            {!isDrawing(note.path) && <>
              <ConvertButton note={note} objects={objects} busy={busy} inbox={{ actions, rules, done, objects, finish, toTask }} />
              <button type="button" className="secondary" disabled={busy} data-inbox-append aria-label={t("inbox.appendOne", "Append {title} to a note", { title: note.title })}
                onClick={() => actions.ask({ kind: "append", note })}>{t("inbox.append", "Append to…")}</button></>}
            <MoreButton note={note} inbox={{ actions, rules, done, objects, finish, toTask }} canWrite={canWrite} busy={busy} onOpen={() => onOpen(note.path)} onDetails={() => select(note)} />
          </>} />
      )} />
      {objects && <Suspense fallback={null}><ProcessedItems host={host} refresh={`${refresh} ${version}`} onOpen={onOpen} /></Suspense>}
      {inlineDetails && notes?.some((note) => note.path === opened) && <div className="inbox-sheet">
        <InboxDetails host={host} note={notes.find((note) => note.path === opened)!} canWrite={canWrite} onOpen={onOpen} onClose={() => setOpened(null)} />
      </div>}
      {ask && <Suspense fallback={null}>
        {ask.kind === "make" ? <MakeWindow key={ask.note.path} host={host} note={ask.note} types={objects ? objectTypes ?? [] : null} rules={rules.rules} actions={actions} onClose={() => actions.ask(null)} />
          : <AppendWindow key={ask.note.path} host={host} note={ask.note} objects={objects} actions={actions} onClose={() => actions.ask(null)} />}
      </Suspense>}
    </section>
  );
}

/** The context panel for the selected capture (the Tasks view's TaskDetails place). */
export function InboxDetails({ host, note, canWrite, onOpen, onClose }: {
  host: NoteHost;
  note: InboxNote;
  canWrite: boolean;
  onOpen: (path: string) => void;
  /** Where it opened over the list. */
  onClose?: () => void;
}) {
  const { settings } = useSettings();
  const inbox = useInbox(host, 0);
  const { actions, done, finish } = inbox;
  const { pending } = useSyncExternalStore(actions.subscribe, actions.read);
  const [folder, setFolder] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const words = useNoteWords();
  const busy = pending !== null;
  const usual = settings.inboxFolder.trim() || "Inbox/Processed";
  useEffect(() => {
    setFolder("");
    let live = true;
    void foldersOfVault(host).then((all) => { if (live) setFolders(all.filter((folder) => !folder.startsWith("."))); }, () => {});
    return () => { live = false; };
  }, [host, note.path]);

  return (
    <>
      <section className="ctx-card" aria-label="Selected capture">
        <div className="inbox-card-head"><h3>{note.title}</h3>
          {onClose && <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>}</div>
        {note.excerpt && <p>{words(note.excerpt)}</p>}
        <p className="ctx-path">{shownPath(note.path)}</p>
        <div className="actions">
          {canWrite && (
            <button type="button" className="primary" disabled={busy} title={doneWords(done)} onClick={() => finish(note)}>
              <Icon name="check" />{pending === note.path ? t("inbox.processing", "Processing…") : t("inbox.process", "Process")}
            </button>
          )}
          <button type="button" className="secondary" onClick={() => onOpen(note.path)}>{t("inbox.openNote", "Open note")}</button>
        </div>
      </section>
      {canWrite && <section className="ctx-section inbox-choices" role="group" aria-label="Capture details">
        {!isDrawing(note.path) && <>
          <h4>{t("inbox.orUse", "Make something of it")}</h4>
          <div className="inbox-choice">
            <ConvertButton note={note} objects={inbox.objects} busy={busy} inbox={inbox} />
            <button type="button" className="secondary" disabled={busy} onClick={() => actions.ask({ kind: "append", note })}>{t("inbox.append", "Append to…")}</button>
          </div></>}
        <h4>{t("inbox.orFolder", "Put it in a folder")}</h4>
        <form className="inbox-choice" onSubmit={(event) => { event.preventDefault(); finish(note, { to: "folder", folder: folder.trim() || usual }); }}>
          <input list="inbox-folders" aria-label={t("inbox.fileFolder", "File into folder")} value={folder} placeholder={usual}
            disabled={busy} onChange={(event) => setFolder(event.currentTarget.value)} />
          <datalist id="inbox-folders">{folders.map((path) => <option key={path} value={path} />)}</datalist>
          <button type="submit" className="secondary" disabled={busy}>{t("inbox.file", "Move")}</button>
        </form>
        <button type="button" className="ghost" disabled={busy} title={t("inbox.archiveHint", "Marks it as processed and moves it to {folder}", { folder: usual })}
          onClick={() => finish(note, { to: "folder", folder: usual, set: { property: "processed", value: "true" } })}>
          {t("inbox.archive", "Archive")}
        </button>
      </section>}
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
  const [saved, setSaved] = useState(false);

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
          setSaved(true);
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
        {saved && <p role="status">{t("inbox.capturedTo", "Saved to your Inbox. Open Inbox to process it.")}</p>}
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
export function InboxSummary({ host }: { host: NoteHost }) {
  const { open } = useSettings();
  const { done, objects } = useInbox(host, 0);
  return (
    <section className="ctx-card" aria-label="Inbox view">
      <h3>{t("workspace.inbox", "Inbox")}</h3>
      <p>{objects ? t("inbox.summaryObjects", "Make each capture a task or an object, add it to one, or check it off.")
        : t("inbox.summary", "Make each capture a task or a note, add it to a note, or check it off.")}</p>
      <dl className="inbox-summary"><dt>{t("inbox.whenDone", "When you check one off")}</dt><dd>{doneWords(done)}</dd></dl>
      <button type="button" className="secondary" onClick={() => open("inbox")}>{t("inbox.settings", "Inbox settings")}</button>
    </section>
  );
}
