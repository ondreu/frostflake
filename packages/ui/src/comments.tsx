import { useLayoutEffect, useRef, useState } from "react";
import { stackCards } from "./comment-layout";
import type { Comment } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";

export type CommentSelection = { start: number; end: number; revision: string };
export type CommentChange =
  | { kind: "add"; range: CommentSelection; text: string }
  | { kind: "edit"; comment: Comment; revision: string; text: string }
  | { kind: "remove"; comment: Comment; revision: string };

/**
 * `layout` "rail": cards float beside the text, each level with its anchor
 * (finding 9). `anchorTop` gives an anchor's top relative to the rail (null
 * when it is not drawn); `draftTop` the new comment's. `relayout` changes
 * whenever the text may have moved. "panel" is the plain list (phone sheet).
 */
export function Comments({ items, selection, revision, error, canWrite, closeSelection, change, jump, layout = "panel",
  anchorTop, draftTop, relayout, focus }: {
  items: Comment[] | null; selection: CommentSelection | null; revision: string; error: string; canWrite: boolean;
  closeSelection: () => void; change: (command: CommentChange) => Promise<boolean>; jump: (comment: Comment) => void;
  layout?: "panel" | "rail";
  anchorTop?: (comment: Comment) => number | null;
  draftTop?: () => number | null;
  relayout?: unknown;
  /** A comment to scroll to and mark (the phone's margin marker). */
  focus?: number | null;
}) {
  const rail = layout === "rail";
  const list = useRef<HTMLElement>(null);
  // One read-then-write pass per frame: anchors and card heights are read,
  // then every card's top is set. No React state, so no render loop.
  const place = useRef<() => void>(() => undefined);
  place.current = () => {
    const root = list.current;
    if (!root) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-comment-card]"));
    const boxes = cards.map((card) => {
      const key = card.dataset.commentCard;
      const comment = key === "draft" ? null : items?.find((item) => String(item.start_byte) === key);
      const top = key === "draft" ? draftTop?.() ?? null : comment && anchorTop ? anchorTop(comment) : null;
      return { top, height: card.offsetHeight };
    });
    const focused = cards.findIndex((card) => card.contains(document.activeElement));
    const tops = stackCards(boxes, 8, focused >= 0 ? focused : cards.findIndex((card) => card.dataset.commentCard === "draft"));
    cards.forEach((card, index) => { card.style.transform = `translateY(${Math.round(tops[index])}px)`; });
    const last = tops.reduce((max, top, index) => Math.max(max, top + boxes[index].height), 0);
    root.style.minHeight = `${Math.ceil(last)}px`;
  };
  useLayoutEffect(() => {
    if (!rail) return;
    const frame = requestAnimationFrame(() => place.current());
    return () => cancelAnimationFrame(frame);
  });
  // Text above an anchor can change height without a render here (an embed
  // or image loading, a wrap after typing, a window resize): follow the
  // note's own size, once per frame at most.
  useLayoutEffect(() => {
    const note = rail ? list.current?.parentElement : null;
    if (!note || typeof ResizeObserver !== "function") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; place.current(); });
    });
    for (const child of Array.from(note.children)) if (child !== list.current) observer.observe(child);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [rail]);
  useLayoutEffect(() => {
    if (focus === null || focus === undefined) return;
    list.current?.querySelector<HTMLElement>(`[data-comment-card="${focus}"]`)?.scrollIntoView({ block: "center" });
  }, [focus]);
  void relayout;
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
  return <section ref={list} className={rail ? "comment-panel comment-rail" : "comment-panel"} aria-label={caption}>
    <h3 className={rail ? "sr-only" : undefined}>{caption}</h3>
    {error && <p role="alert" className="notice">{error}</p>}
    {refused && <p role="alert" className="notice">{t("comments.refused", "The comment could not be saved. You can review or copy your draft.")}</p>}
    {selection && canWrite && <form className="comment-form" data-comment-card="draft" onSubmit={(event) => {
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
    {items?.length === 0 && !selection && !rail && <p className="instruction">{t("comments.empty", "No comments yet.")}</p>}
    {!!items?.length && <ul>
      {items.map((comment) => <li key={comment.start_byte} data-comment-card={comment.start_byte}
        className={focus === comment.start_byte ? "focused" : undefined}>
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
