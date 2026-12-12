import { useState } from "react";
import { ArtifactRunner } from "./artifact-runner";
import { t } from "./i18n";

export type ArtifactChatAction = Readonly<{
  title: string;
  source: string;
}>;

export type ArtifactChatUndo = () => void | Promise<void>;
export type ArtifactChatActionHandler = (artifact: ArtifactChatAction) =>
  void | ArtifactChatUndo | Promise<void | ArtifactChatUndo>;

export type ArtifactChatCardProps = {
  title: string;
  source: string;
  /** Writes are disabled while the selected vault is read-only. */
  readOnly?: boolean;
  /** Confirmation is the default; undo mode applies the chosen callback immediately. */
  actionMode?: "confirm" | "undo";
  /** The caller owns the destination picker and revision-checked write path. */
  onSave?: ArtifactChatActionHandler;
  /** Receives only this artifact's source; the caller owns insertion scope and preview. */
  onInsert?: ArtifactChatActionHandler;
};

type PendingAction = "save" | "insert";

/** Chat artifact card. It previews source safely and hands writes to narrow host callbacks. */
export function ArtifactChatCard({
  title,
  source,
  readOnly = false,
  actionMode = "confirm",
  onSave,
  onInsert,
}: ArtifactChatCardProps) {
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<ArtifactChatUndo | null>(null);
  const [status, setStatus] = useState("");

  const run = async (action: PendingAction) => {
    const handler = action === "save" ? onSave : onInsert;
    if (!handler || readOnly || busy) return;
    setBusy(true);
    setPending(null);
    setUndo(null);
    setStatus("");
    try {
      const reverse = await handler({ title, source });
      if (actionMode === "undo" && typeof reverse === "function") {
        setUndo(() => reverse);
        setStatus(t("artifact.card.applied", "Applied. You can undo this change."));
      } else if (actionMode === "undo") {
        setStatus(t("artifact.card.noUndo", "Applied. Undo is unavailable for this change."));
      } else {
        setStatus(action === "save"
          ? t("artifact.card.saved", "Artifact saved.")
          : t("artifact.card.inserted", "Artifact inserted."));
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t("artifact.card.failed", "The change could not be applied."));
    } finally {
      setBusy(false);
    }
  };

  const choose = (action: PendingAction) => {
    if (actionMode === "confirm") setPending(action);
    else void run(action);
  };

  const undoChange = async () => {
    if (!undo || busy) return;
    setBusy(true);
    try {
      await undo();
      setUndo(null);
      setStatus(t("artifact.card.undone", "Change undone."));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t("artifact.card.undoFailed", "The change could not be undone."));
    } finally {
      setBusy(false);
    }
  };

  const saveLabel = t("artifact.card.save", "Save");
  const insertLabel = t("artifact.card.insert", "Insert into note");
  const selectedLabel = pending === "save" ? saveLabel : insertLabel;
  const writesDisabled = readOnly || busy;

  return (
    <article className="artifact-chat-card" aria-label={t("artifact.card.label", "Artifact")}>
      <header className="artifact-chat-card-header">
        <h3>{title || t("artifact.card.untitled", "Untitled artifact")}</h3>
        {readOnly && <span role="status">{t("artifact.card.readOnly", "Read-only vault")}</span>}
      </header>
      <ArtifactRunner source={source} title={t("artifact.card.preview", "Preview")} />
      <div className="artifact-chat-card-actions">
        {onSave && <button type="button" className="secondary" disabled={writesDisabled}
          onClick={() => choose("save")}>{saveLabel}</button>}
        {onInsert && <button type="button" disabled={writesDisabled}
          onClick={() => choose("insert")}>{insertLabel}</button>}
      </div>
      {pending && <section className="artifact-chat-card-confirm" aria-label={t("artifact.card.confirmTitle", "Confirm artifact change")}>
        <p>{t("artifact.card.confirm", "Confirm {action} for this artifact?").replace("{action}", selectedLabel)}</p>
        <button type="button" disabled={busy} onClick={() => void run(pending)}>
          {t("artifact.card.confirmButton", "Confirm {action}").replace("{action}", selectedLabel)}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setPending(null)}>
          {t("common.cancel", "Cancel")}
        </button>
      </section>}
      {undo && <button type="button" className="secondary" disabled={busy} onClick={() => void undoChange()}>
        {t("common.undo", "Undo")}
      </button>}
      {status && <p role="status">{status}</p>}
    </article>
  );
}
