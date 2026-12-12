import { useState } from "react";
import type { Comment } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";

export type CommentSelection = { start: number; end: number; revision: string };
export type CommentChange =
  | { kind: "add"; range: CommentSelection; text: string }
  | { kind: "edit"; comment: Comment; revision: string; text: string }
  | { kind: "remove"; comment: Comment; revision: string };

export function Comments({ items, selection, revision, error, canWrite, closeSelection, change, jump }: {
  items: Comment[] | null; selection: CommentSelection | null; revision: string; error: string; canWrite: boolean;
  closeSelection: () => void; change: (command: CommentChange) => Promise<boolean>; jump: (comment: Comment) => void;
}) {
  const [editing, setEditing] = useState<{ comment: Comment; revision: string } | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [adding, setAdding] = useState("");
  const caption = t("comments.title", "Comments");
  function apply(command: CommentChange) {
    if (busy) return;
    setBusy(true);
    setRefused(false);
    void change(command).then((saved) => {
      if (!saved) setRefused(true);
      else if (command.kind === "add") { setAdding(""); closeSelection(); }
      else setEditing(null);
    }).finally(() => setBusy(false));
  }
  return <section className="comment-panel" aria-label={caption}>
    <h3>{caption}</h3>
    {error && <p role="alert" className="notice">{error}</p>}
    {refused && <p role="alert" className="notice">{t("comments.refused", "The comment could not be saved. You can review or copy your draft.")}</p>}
    {selection && canWrite && <form className="comment-form" onSubmit={(event) => {
      event.preventDefault();
      if (adding.trim()) apply({ kind: "add", range: selection, text: adding.trim() });
    }}>
      <label>{t("comments.new", "New comment")}<textarea value={adding} autoFocus disabled={busy} onChange={(event) => setAdding(event.currentTarget.value)} /></label>
      <div className="actions">
        <button type="submit" disabled={!adding.trim() || busy}>{t("comments.add", "Add comment")}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => { closeSelection(); setAdding(""); setRefused(false); }}>
          {t("common.cancel", "Cancel")}
        </button>
      </div>
    </form>}
    {!items && !error && <p role="status">{t("comments.loading", "Loading comments…")}</p>}
    {items?.length === 0 && !selection && <p className="instruction">{t("comments.empty", "No comments yet.")}</p>}
    {!!items?.length && <ul>
      {items.map((comment) => <li key={comment.start_byte}>
        {editing?.comment.start_byte === comment.start_byte && canWrite
          ? <form className="comment-form" onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) apply({ kind: "edit", ...editing, text: value.trim() });
          }}>
            <label>{t("comments.edit", "Edit comment")}<textarea value={value} autoFocus disabled={busy} onChange={(event) => setValue(event.currentTarget.value)} /></label>
            <div className="actions">
              <button type="submit" disabled={!value.trim() || busy}>{t("common.save", "Save")}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel", "Cancel")}</button>
            </div>
          </form>
          : <>
            <button type="button" className="link comment-jump" onClick={() => jump(comment)}>{comment.text}</button>
            {canWrite && <details>
              <summary className="icobtn" aria-label={t("comments.actions", "Comment options")}><Icon name="dots" /></summary>
              <div className="actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => {
                  setEditing({ comment, revision });
                  setValue(comment.text);
                  setRefused(false);
                }}>{t("comments.edit", "Edit comment")}</button>
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => apply({ kind: "remove", comment, revision })}>{t("comments.remove", "Delete comment")}</button>
              </div>
            </details>}
          </>}
      </li>)}
    </ul>}
  </section>;
}
