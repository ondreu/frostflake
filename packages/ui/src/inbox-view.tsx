import { useCallback, useEffect, useRef, useState } from "react";
import { writeProperty } from "./bases";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import {
  inboxGroups, planProcess, type InboxCandidate, type InboxGroup, type InboxNote,
  type ProcessingMode,
} from "./inbox-model";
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
}

function processingLabel(mode: ProcessingMode): string {
  return mode === "replace" ? "Replace the source with processed"
    : mode === "move" ? "Move to a folder" : "Add processed: true";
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

export function InboxView({ host, canWrite, refresh, selectedPath, onSelect, onOpen, onProcessed }: {
  host: NoteHost;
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
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");

  async function process() {
    setPending(true);
    setStatus("");
    try {
      await processInboxNote(host, note, settings.inboxProcessing, settings.inboxFolder);
      setStatus(`Processed ${note.title}.`);
      onProcessed();
    } catch (problem) {
      setStatus(errorMessage(problem));
    } finally {
      setPending(false);
    }
  }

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
            <button type="button" disabled={pending} onClick={() => void process()}>
              {pending ? "Processing…" : "Process"}
            </button>
          )}
        </div>
        {status && <p role="status">{status}</p>}
      </section>
    </>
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
          <dd>inbox is set, processed is not true</dd>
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
