import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { renameSummary, type TagRenamePreview, type TagRenameReceipt } from "./tag-actions";

// Settings → Vault → vault maintenance. Renaming a tag rewrites every note
// that carries it as one reviewed batch; the Tags view itself only browses.

export function TagRenameTool({ host }: { host: NoteHost }) {
  const [canWrite, setCanWrite] = useState(false);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<TagRenamePreview | null>(null);
  const [receipt, setReceipt] = useState<TagRenameReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let live = true;
    void host.capabilities().then((caps) => {
      if (live) setCanWrite(caps.write && !!host.planTagRename && !!host.applyTagRename);
    }, () => {});
    return () => { live = false; };
  }, [host]);

  if (!canWrite) return null;

  async function showPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!host.planTagRename) return;
    setBusy(true);
    setStatus("");
    setReceipt(null);
    try {
      const plan = await host.planTagRename(from.trim(), target.trim());
      setPreview(plan);
      if (!plan.updates.length) setStatus(t("explorer.renameNoChanges", "No notes carry this tag."));
    } catch (failure) {
      setPreview(null);
      setStatus(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRename() {
    if (!preview || !host.applyTagRename) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await host.applyTagRename(preview);
      setReceipt(result);
      setStatus(t("explorer.renameDone", "#{from} renamed to #{to} in {count} notes. Saved under {id} for recovery.", {
        from: preview.from, to: preview.to, count: result.updated.length, id: result.batch_id,
      }));
      setPreview(null);
      setFrom("");
      setTarget("");
    } catch (failure) {
      setStatus(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="tag-rename tool" aria-label={t("tags.maintenance", "Vault maintenance")}>
      <h3>{t("tags.renameHeading", "Rename tag")}</h3>
      <p className="instruction">{t("tags.renameHint", "Rename a tag in every note that uses it.")}</p>
      {!open ? <button type="button" className="secondary" aria-label={t("tags.renameAction", "Rename tag…")}
        onClick={() => setOpen(true)}>{t("tags.renameAction", "Rename tag…")}</button> : (
        <form className="tag-rename" onSubmit={(event) => void showPreview(event)}>
          <label>{t("explorer.renameFrom", "From")}
            <input value={from} required aria-label={t("explorer.renameFrom", "From")}
              onChange={(event) => { setFrom(event.currentTarget.value); setPreview(null); }} /></label>
          <label>{t("explorer.renameTo", "To")}
            <input value={target} required aria-label={t("explorer.renameTo", "To")}
              onChange={(event) => { setTarget(event.currentTarget.value); setPreview(null); }} /></label>
          <button type="submit" className="secondary" disabled={busy || !from.trim() || !target.trim()}>
            {t("explorer.previewRename", "Preview rename")}</button>
          {preview && <div className="tag-rename-preview" role="status">
            <p>{renameSummary(preview).text}</p>
            <ul className="batch-items" aria-label={t("explorer.affectedNotes", "Notes to change")}>
              {renameSummary(preview).paths.map((path) => <li key={path}>{path}</li>)}
            </ul>
            {preview.skipped.map((item) => <p key={item.path}>{item.path}: {item.reason}</p>)}
            {renameSummary(preview).updated > 0 && <button type="button" disabled={busy} onClick={() => void confirmRename()}>
              {t("explorer.confirmRename", "Rename {count} notes", { count: renameSummary(preview).updated })}</button>}
          </div>}
          <button type="button" className="ghost" onClick={() => { setOpen(false); setPreview(null); }}>
            {t("common.close", "Close")}</button>
        </form>
      )}
      {status && <p className="notice" role="status" data-rename-status>{status}</p>}
      {receipt?.conflicts.length ? <p role="alert">{receipt.conflicts.join(", ")}</p> : null}
    </section>
  );
}
