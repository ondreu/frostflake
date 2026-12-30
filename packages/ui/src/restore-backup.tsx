import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { holdsLeave } from "./leave-safely";
import type { BackupFile } from "./safety-backup-model";
import { backupLabel, foundText, restoredName, restoreProgress, type FoundBackup, type RestoredBackup, type RestoreHost } from "./restore-model.ts";
import type { ExportProgress } from "./vault-export-model.ts";
import "./import-wizard.css";

/**
 * "Restore a backup": a daily backup or an export becomes a new notebook. The
 * file is read to its end before anything is offered, and no notebook that is
 * there is written to.
 */
export function RestoreBackup({ host, files = [], onClose, onDone, mayOpen }: {
  host: RestoreHost;
  /** The backups of the notebook at hand, oldest first. */
  files?: readonly BackupFile[];
  onClose: () => void;
  /** The restored notebook is open: the page goes on with it. */
  onDone: () => void;
  /** Asked before the notebook at hand is left for the restored one. */
  mayOpen?: () => Promise<boolean>;
}) {
  const [source, setSource] = useState("");
  const [found, setFound] = useState<FoundBackup | null>(null);
  const [name, setName] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [restored, setRestored] = useState<RestoredBackup | null>(null);
  const [doing, setDoing] = useState<"check" | "restore" | "open" | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [message, setMessage] = useState("");
  const running = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = restored ? "done" : found ? "name" : "file";
  const own = files.filter((file) => file.source).reverse();

  useEffect(() => {
    let live = true;
    void host.folders?.usual().then((folder) => { if (live) setParent((now) => now ?? folder); }, () => undefined);
    return () => { live = false; running.current?.abort(); };
  }, [host]);
  // A new step starts at its heading, for the eye and for a screen reader.
  const seen = useRef(step);
  useEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  async function work<Result>(what: "check" | "restore", action: (watch: { onProgress: typeof setProgress; signal: AbortSignal }) => Promise<Result>): Promise<Result | null> {
    if (running.current) return null;
    const stop = running.current = new AbortController();
    setMessage("");
    setProgress(null);
    setDoing(what);
    try {
      return await action({ onProgress: setProgress, signal: stop.signal });
    } catch (error) {
      if (!stop.signal.aborted) setMessage(errorMessage(error));
      return null;
    } finally {
      running.current = null;
      setDoing(null);
    }
  }

  async function take(chosen: string) {
    const info = await work("check", (watch) => host.check(chosen, watch));
    if (!info) return;
    setSource(chosen);
    setName(restoredName(info.name));
    setFound(info);
  }

  async function choose() {
    try {
      const picked = await host.pick();
      if (picked) await take(picked);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function chooseFolder() {
    try {
      const picked = await host.folders!.pick(t("welcome.chooseVaultLocation", "Where should the new vault go?"));
      if (picked) setParent(picked);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  const unfit = /[/\\]|^\.+$/.test(name.trim());
  const folder = !name.trim() || unfit ? null : !host.folders ? name.trim() : parent ? host.folders.join(parent, name.trim()) : null;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (step !== "name" || !folder || doing) return;
    const over = holdsLeave(() => t("restore.leave", "A backup is being restored. Restart when that is done."));
    try {
      const result = await work("restore", (watch) => host.restore(source, folder, watch));
      if (result) setRestored(result);
    } finally {
      over();
    }
  }

  async function open() {
    if (mayOpen && !await mayOpen()) return;
    setMessage("");
    setDoing("open");
    try {
      await host.open(restored!.path);
      onDone();
    } catch (error) {
      setMessage(errorMessage(error));
      setDoing(null);
    }
  }

  function back() {
    setMessage("");
    if (step === "name") setFound(null); else onClose();
  }

  const title = step === "done" ? t("restore.done", "Your notebook is back") : t("restore.title", "Restore a backup");
  const busy = doing === "check" || doing === "restore";
  return (
    <form className="welcome-card import-wizard" onSubmit={(event) => void submit(event)} aria-labelledby="restore-heading" data-restore={step}>
      {step !== "done" && <button type="button" className="ghost welcome-back" onClick={back} disabled={doing !== null}>
        <Icon name="chevron" />{t("common.back", "Back")}
      </button>}
      <h2 id="restore-heading" ref={heading} tabIndex={-1}>{title}</h2>
      {busy ? <>
        <progress aria-labelledby="restore-heading" {...(progress?.totalBytes ? { value: progress.bytes, max: progress.totalBytes } : {})} />
        <p className="instruction" role="status">{doing === "check" ? t("restore.checking", "Checking the backup…") : t("restore.running", "Restoring…")}{" "}
          {progress && restoreProgress(progress)}</p>
      </> : step === "file" ? <>
        <p className="instruction">{t("restore.intro", "A daily backup or an export of your vault, as a ZIP. It becomes a new notebook; the ones you have stay as they are.")}</p>
        {own.length > 0 && <div className="import-section">
          <span className="welcome-label">{t("restore.own", "Backups of this notebook")}</span>
          <ul className="restore-files">{own.map((file) => <li key={file.source}>
            <button type="button" className="secondary" onClick={() => void take(file.source!)}>{backupLabel(file.name)}</button></li>)}</ul>
        </div>}
      </> : step === "name" ? <>
        <p className="instruction" data-restore-found>{foundText(found!)}</p>
        <label>{t("restore.name", "Name of the notebook")}
          <input value={name} onChange={(event) => setName(event.currentTarget.value)} required /></label>
        {unfit && <p role="alert">{t("restore.badName", "A name cannot have / or \\ in it.")}</p>}
        {host.folders && <div className="welcome-where">
          <span className="welcome-label">{t("welcome.where", "Where")}</span>
          <button type="button" className="secondary" onClick={() => void chooseFolder()}>{parent ? t("welcome.chooseDifferentFolder", "Choose another folder…") : t("welcome.chooseFolder", "Choose a folder…")}</button>
          {folder && <output className="welcome-location">{folder}</output>}
        </div>}
      </> : <div className="import-section" role="status" data-restore-done>
        <p>{restored!.files === 1 ? t("restore.doneFile1", "1 file is back and checked.") : t("restore.doneFiles", "{count} files are back and checked.", { count: restored!.files.toLocaleString("en") })}</p>
        <p className="instruction">{t("restore.sync", "It does not sync yet. If you want it to, set that up in Settings, Sync.")}</p>
        {restored!.leftOut.length > 0 && <details><summary>{t("restore.leftOut", "Could not be kept on this device ({count})", { count: restored!.leftOut.length.toLocaleString("en") })}</summary>
          <p className="instruction">{t("restore.leftOutHint", "They are links, or have a name this device does not allow. They are still in the ZIP.")}</p>
          <ul className="import-lines">{restored!.leftOut.slice(0, 200).map((path) => <li key={path}>{path}</li>)}</ul></details>}
      </div>}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        {busy ? <button type="button" className="secondary" onClick={() => running.current?.abort()}>{t("common.cancel", "Cancel")}</button>
          : step === "file" ? <button type="button" className="primary" onClick={() => void choose()}>{t("restore.choose", "Choose a file…")}</button>
          : step === "name" ? <button type="submit" className="primary" disabled={!folder}>{t("restore.run", "Restore")}</button>
          : <>
            <button type="button" className="primary" disabled={doing !== null} onClick={() => void open()}>{t("import.openNotebook", "Open the notebook")}</button>
            {mayOpen && <button type="button" className="secondary" disabled={doing !== null} onClick={onClose}>{t("import.stay", "Stay here")}</button>}
          </>}
      </div>
    </form>
  );
}
