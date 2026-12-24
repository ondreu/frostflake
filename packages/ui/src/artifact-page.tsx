// An artifact as a document of its own: the page runs on the whole panel, and
// its code is one press away. What it may read or change is asked for by the
// artifact view, as for an artifact inside a note.
import { useEffect, useState, type ReactNode } from "react";
import { cleanArtifactSource } from "./artifact-source.ts";
import { ArtifactView } from "./artifact-view";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { wholeNotePatches } from "./units";

/** Unsaved code by vault and path, so looking at another tab loses nothing. */
type Draft = { base: Snapshot; text: string };
const vaults = new WeakMap<NoteHost, Map<string, Draft>>();
function draftsOf(host: NoteHost): Map<string, Draft> {
  const found = vaults.get(host) ?? new Map<string, Draft>();
  vaults.set(host, found);
  return found;
}

export default function ArtifactPage({ host, path, title, canWrite, onAskAi, onHearth, onOpenNote, onOpenTasks, onChanged }: {
  host: NoteHost; path: string; title: ReactNode; canWrite: boolean;
  onAskAi?: () => void;
  /** Puts a copy of the page on Hearth as a card; its saved data stays in the file. */
  onHearth?: (card: { title: string; source: string }) => void;
  onOpenNote: (path: string) => Promise<void> | void; onOpenTasks: () => void; onChanged: () => void;
}) {
  const drafts = draftsOf(host);
  const [code, setCode] = useState(() => drafts.has(path));
  const [draft, setDraft] = useState(() => drafts.get(path) ?? null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = !!draft && draft.text !== draft.base.source;
  useEffect(() => {
    if (!code || draft) return;
    let live = true;
    host.readNote(path).then((base) => { if (live) setDraft({ base, text: base.source }); }, (error) => { if (live) setProblem(errorMessage(error)); });
    return () => { live = false; };
  }, [host, path, code, draft]);
  function edit(text: string) {
    if (!draft) return;
    const next = { ...draft, text };
    if (text === draft.base.source) drafts.delete(path); else drafts.set(path, next);
    setDraft(next);
  }
  function toHearth() {
    setProblem("");
    host.readNote(path).then(({ source }) => onHearth!({ title: (path.split("/").pop() ?? path).replace(/\.artifact\.html$/i, ""), source: cleanArtifactSource(source) }),
      (error) => setProblem(errorMessage(error)));
  }
  function drop() { drafts.delete(path); setDraft(null); setProblem(""); }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setProblem("");
    try {
      if (changed) await host.editNote({ path, revision: draft.base.revision, patches: wholeNotePatches(draft.base.source, draft.text) });
      drop();
      setCode(false);
      onChanged();
    } catch (error) {
      setProblem((error as { kind?: string } | null)?.kind === "conflict"
        ? t("artifact.codeConflict", "This artifact changed elsewhere, so nothing was saved. Copy your code, then discard it to see the current version.") : errorMessage(error));
    } finally { setBusy(false); }
  }
  return <div className="artifact-page">
    <header className="note-header" data-path={path}>
      <h1>{title}</h1>
      {code ? <>
        <button type="button" className="secondary" disabled={busy} onClick={() => { drop(); setCode(false); }}>{changed ? t("artifact.discardCode", "Discard changes") : t("artifact.closeCode", "Close code")}</button>
        {canWrite && <button type="button" className="primary" disabled={busy || !changed} onClick={() => void save()}>{t("artifact.saveCode", "Save and run")}</button>}
      </> : <>
        {onAskAi && canWrite && <button type="button" className="secondary" onClick={onAskAi}><Icon name="spark" /><span>{t("artifact.askAi", "Ask AI")}</span></button>}
        {onHearth && <button type="button" className="secondary" onClick={toHearth}><Icon name="home" /><span>{t("hearth.library.addToHearth", "Add to Hearth")}</span></button>}
        <button type="button" className="secondary" onClick={() => setCode(true)}><Icon name="code" /><span>{canWrite ? t("artifact.editCode", "Edit code") : t("artifact.viewCode", "View code")}</span></button>
      </>}
    </header>
    {problem && <p className="notice" role="alert">{problem}</p>}
    {code ? draft && <textarea className="artifact-page-code" aria-label={t("artifact.codeLabel", "The artifact's code")} spellCheck={false} autoCapitalize="off" autoCorrect="off"
      readOnly={!canWrite || busy} value={draft.text} onChange={(event) => edit(event.currentTarget.value)} />
      : <div className="artifact-page-body"><ArtifactView host={host} path={path} selection={{ kind: "file" }} embedded onOpenNote={onOpenNote} onOpenTasks={onOpenTasks} onVaultChanged={onChanged} /></div>}
  </div>;
}
