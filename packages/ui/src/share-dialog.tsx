import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { shownLink } from "./note-names.ts";
import { isPlainNote, LINK_TIMES, LINK_USUAL, MIN_PASSWORD, MOST_FILES, lastsText, type LinkProtection } from "./share-copy.ts";
import { sharedFiles, type ShareDepth, type SharedFiles } from "./share-files.ts";
import type { ShareHost } from "./share-host.ts";
import { NOTES, pathsOf } from "./vault-paths.ts";
import "./share.css";

// A link to the whole notebook or to one note: what it shares, for how long,
// and who gets in. Opened from a note's menu and from Settings → Sync.

/** `path` null: the note is still to be chosen. */
export type ShareWhat = { kind: "vault" } | { kind: "note"; path: string | null };

function Choice<Value extends string | number>({ name, value, options, disabled, onChange, hint }: {
  name: string; value: Value; options: readonly (readonly [Value, string])[]; disabled: boolean; onChange: (value: Value) => void; hint?: string;
}) {
  return (
    <div className="share-choice">
      <b>{name}</b>
      <div className="seg" role="group" aria-label={name}>
        {options.map(([one, label]) => <button key={one} type="button" aria-pressed={one === value} disabled={disabled} onClick={() => onChange(one)}>{label}</button>)}
      </div>
      {hint && <p className="instruction">{hint}</p>}
    </div>
  );
}

/** What comes with the note, before the link is made: nothing is shared unseen. */
function Shared({ files }: { files: SharedFiles }) {
  const count = files.notes.length + files.attachments.length;
  if (count === 1) return <p className="instruction" role="status">{t("share.onlyThis", "Only this note is shared.")}</p>;
  return (
    <details className="share-files">
      <summary role="status">{[files.notes.length === 1 ? t("share.noteOne", "1 note") : t("share.notes", "{count} notes", { count: files.notes.length }),
        ...(files.attachments.length ? [files.attachments.length === 1 ? t("share.attachmentOne", "1 attachment") : t("share.attachments", "{count} attachments", { count: files.attachments.length })] : [])].join(", ")}</summary>
      <ul>{[...files.notes, ...files.attachments].map((path) => <li key={path}>{path}</li>)}</ul>
    </details>
  );
}

export function ShareDialog({ host, share, what, notebook, onSync, onClose }: {
  host: NoteHost; share: ShareHost; what: ShareWhat;
  /** The notebook's name, for the guest and for the list of links. */
  notebook: string;
  /** To Settings → Sync, for a notebook that does not sync through the user's devices. */
  onSync?: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState("");
  const [offers, setOffers] = useState<string[]>([]);
  const [depth, setDepth] = useState<ShareDepth>(0);
  const [lasts, setLasts] = useState<number>(LINK_USUAL);
  const [readOnly, setReadOnly] = useState(true);
  const [protection, setProtection] = useState<LinkProtection>("confirm");
  const [password, setPassword] = useState("");
  const [files, setFiles] = useState<SharedFiles | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const synced = !!share.map();
  const chosen = what.kind === "vault" ? null : what.path ?? (isPlainNote(typed) && offers.includes(typed) ? typed : null);
  const choosing = what.kind === "note" && what.path === null;
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  useEffect(() => {
    if (!choosing) return;
    let live = true;
    void pathsOf(host, { ...NOTES, words: typed.replace(/\.md$/i, ""), limit: 50 }).then((found) => { if (live) setOffers(found); }, () => {});
    return () => { live = false; };
  }, [host, choosing, typed]);
  useEffect(() => {
    setFiles(null);
    if (!chosen || !synced) return;
    const stop = new AbortController();
    setError("");
    sharedFiles(host, chosen, depth, stop.signal).then((found) => { if (!stop.signal.aborted) setFiles(found); },
      (problem) => { if (!stop.signal.aborted) setError(errorMessage(problem)); });
    return () => stop.abort();
  }, [host, chosen, depth, synced]);
  useEffect(() => { if (address) copyButton.current?.focus(); }, [address]);
  const short = protection === "password" && [...password].length < MIN_PASSWORD;
  const ready = synced && !short && (what.kind === "vault" || (!!files && !files.tooMany));
  const title = what.kind === "vault" ? t("share.vault", "Invite to this notebook") : t("share.note", "Share a note");
  const close = () => dialog.current?.close();
  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (working || !ready) return;
    setWorking(true);
    setError("");
    try {
      const made = await share.make(chosen ? shownLink(chosen.replace(/\.md$/i, "")) : notebook, files && [...files.notes, ...files.attachments],
        { lasts, read_only: readOnly, protection }, protection === "password" ? password : "");
      setPassword("");
      setAddress(made);
    } catch (problem) { setError(errorMessage(problem)); } finally { setWorking(false); }
  };
  const copy = () => void navigator.clipboard.writeText(address!).then(() => setCopied("yes"), () => setCopied("no"));
  const who = protection === "none" ? t("share.none.hint", "Anybody who has the link gets in, also when it is passed on or found. You are not asked.")
    : protection === "confirm" ? t("share.confirm.hint", "Your devices ask you about each guest. Nobody gets in while you do not answer.")
    : t("share.password.hint", "Send the password another way than the link. After 20 wrong tries the link lets nobody new in.");
  return (
    <dialog ref={dialog} className="new-object share-dialog" aria-label={title} onClose={onClose} onCancel={(event) => { if (working) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={(event) => void make(event)}>
        <h2>{title}</h2>
        {!synced ? <>
          <p>{t("share.needsSync", "A link leads to your own devices: no server keeps your notes. So this notebook has to sync through Mesh sync first.")}</p>
          <div className="actions">
            {onSync && <button type="button" onClick={() => { close(); onSync(); }}>{t("share.toSync", "Open Settings → Sync")}</button>}
            <button type="button" className="secondary" onClick={close}>{t("common.close", "Close")}</button>
          </div>
        </> : address ? <>
          <p role="status">{t("share.made", "The link is ready. Anyone who opens it reads from your devices, so keep Frostflake open on one of them.")}</p>
          {protection === "none" && <p className="share-open"><Icon name="alert" /><span>{t("share.none.again", "Anybody who has this link gets in.")}</span></p>}
          {protection === "password" && <p className="instruction">{t("share.password.again", "Do not send the password together with the link.")}</p>}
          <p className="instruction">{t("share.where", "It is in Settings → Sync, where you see who is connected, copy it again or end it.")}</p>
          <div className="actions">
            <button ref={copyButton} type="button" className="primary" onClick={copy}>{t("share.copy", "Copy link")}</button>
            <button type="button" className="secondary" onClick={close}>{t("common.done", "Done")}</button>
          </div>
          {copied && <p className="instruction" role="status">{copied === "yes" ? t("share.copied", "Copied.") : t("common.copyFailed", "The clipboard could not be written.")}</p>}
        </> : <>
          <div className="new-object-fields share-fields">
            {what.kind === "vault" ? <p className="instruction">{t("share.vault.hint", "The link opens every note of {notebook} in a browser, until it ends.", { notebook })}</p>
              : choosing ? <label>{t("share.which", "Which note?")}
                <input autoFocus required list="share-notes" value={typed} disabled={working} placeholder={t("share.whichHint", "Type its name")} onChange={(event) => setTyped(event.currentTarget.value)} />
                <datalist id="share-notes">{offers.map((path) => <option key={path} value={path} />)}</datalist>
              </label>
              : <p className="share-name"><Icon name="file" /><span>{chosen}</span></p>}
            {what.kind === "note" && chosen && <>
              <Choice name={t("share.depth", "What is shared?")} value={depth} disabled={working} onChange={setDepth}
                options={[[0, t("share.depth.none", "This note")], [1, t("share.depth.one", "Its links too")], [2, t("share.depth.two", "One level more")]]} />
              {files?.tooMany ? <p role="alert" className="notice">{t("share.tooMany", "These are more than {count} files. Choose fewer levels.", { count: MOST_FILES })}</p>
                : files ? <Shared files={files} /> : !error && <p className="instruction" role="status">{t("share.looking", "Looking at the links…")}</p>}
              <p className="instruction">{t("share.settled", "Pictures and files shown in a note come along. What is linked later is not added.")}</p>
            </>}
            <Choice name={t("share.lasts", "For how long?")} value={lasts} disabled={working} onChange={setLasts} options={LINK_TIMES.map((time) => [time, lastsText(time, t)] as const)} />
            <Choice name={t("share.access", "What may guests do?")} value={readOnly ? "read" : "write"} disabled={working} onChange={(value) => setReadOnly(value === "read")}
              options={[["read", t("share.read", "Only read")], ["write", t("share.write", "Read and write")]]}
              hint={readOnly ? undefined : what.kind === "vault" ? t("share.write.vault", "Guests can change, move and delete notes. Settings and keys stay out of reach.") : t("share.write.note", "Guests can change the text of what is shared. They cannot add, rename or delete anything.")} />
            <Choice name={t("share.who", "Who gets in?")} value={protection} disabled={working} onChange={setProtection}
              options={[["confirm", t("share.confirm", "I allow each")], ["password", t("share.password", "Password")], ["none", t("share.none", "Anybody")]]} hint={protection === "none" ? undefined : who} />
            {protection === "none" && <p className="share-open" role="status"><Icon name="alert" /><span>{who}</span></p>}
            {protection === "password" && <label>{t("share.password.label", "Password, at least {count} characters", { count: MIN_PASSWORD })}
              <input type="password" autoComplete="new-password" value={password} disabled={working} onChange={(event) => setPassword(event.currentTarget.value)} /></label>}
          </div>
          {error && <p role="alert" className="notice">{error}</p>}
          <div className="actions">
            <button type="submit" className="primary" disabled={working || !ready}>{working ? t("share.making", "Creating…") : t("share.make", "Create link")}</button>
            <button type="button" className="secondary" disabled={working} onClick={close}>{t("common.cancel", "Cancel")}</button>
          </div>
        </>}
      </form>
    </dialog>
  );
}
