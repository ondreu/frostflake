import { useState } from "react";
import { errorMessage, type NoteHost, type Snapshot } from "./host.ts";
import { t } from "./i18n.ts";
import {
  applyOutlinePatches, outlinePatches, parseOutline, visibleLines, type OutlineOp,
} from "./outliner-model.ts";

// A block outliner over the Markdown list of one note. Folding and zoom are
// view-only; indent, outdent, move and text edits go through byte patches at
// the note's revision, so nothing outside the edited lines is rewritten.

export function OutlinerView({ host, note, canWrite, onNote, onStatus }: {
  host: NoteHost; note: Snapshot; canWrite: boolean;
  onNote: (note: Snapshot) => void; onStatus: (text: string) => void;
}) {
  const outline = parseOutline(note.source);
  const [folded, setFolded] = useState<number[]>([]);
  const [zoom, setZoom] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const shown = visibleLines(outline.lines, folded, zoom);

  async function apply(op: OutlineOp, id: number, value?: string) {
    if (!canWrite) return;
    const patches = outlinePatches(note.source, op, id, value);
    if (!patches.length) return;
    setError("");
    try {
      const saved = await host.editNote({ path: note.path, revision: note.revision, patches });
      onNote(saved);
      onStatus(t("outline.saved", "Outline saved."));
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }

  function fold(id: number) {
    setFolded((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  if (!outline.lines.length) {
    return <p className="outline-empty" role="status">
      {t("outline.empty", "This note has no list yet. Add a bullet point, then edit it here.")}
    </p>;
  }

  return (
    <div className="outliner" role="group" aria-label={t("outline.title", "Outline")}>
      {zoom !== null && (
        <button type="button" className="outline-zoom-out secondary"
          onClick={() => setZoom(null)}>{t("outline.zoomOut", "Zoom out")}</button>
      )}
      {error && <p role="alert" className="outline-error">{error}</p>}
      <ul className="outline-list">
        {outline.lines.filter((line) => shown.includes(line.index)).map((line) => {
          const hasChildren = outline.lines.some((child, index) => index > line.index && child.depth > line.depth);
          return (
            <li key={line.index} className="outline-row" data-depth={line.depth}
              style={{ paddingInlineStart: `calc(var(--space-3) + ${line.depth * 16}px)` }}
              onKeyDown={(event) => {
                if (event.key === "Tab") { event.preventDefault(); void apply(event.shiftKey ? "outdent" : "indent", line.index); }
                else if (event.altKey && event.key === "ArrowUp") { event.preventDefault(); void apply("move-up", line.index); }
                else if (event.altKey && event.key === "ArrowDown") { event.preventDefault(); void apply("move-down", line.index); }
              }}>
              <div className="outline-actions">
                <button type="button" aria-label={`${folded.includes(line.index) ? t("outline.unfold", "Unfold") : t("outline.fold", "Fold")} ${line.text}`}
                  disabled={!hasChildren} onClick={() => fold(line.index)}>{folded.includes(line.index) ? "▸" : "▾"}</button>
                <button type="button" aria-label={`${t("outline.indent", "Indent")} ${line.text}`}
                  disabled={!canWrite} onClick={() => void apply("indent", line.index)}>→</button>
                <button type="button" aria-label={`${t("outline.outdent", "Outdent")} ${line.text}`}
                  disabled={!canWrite} onClick={() => void apply("outdent", line.index)}>←</button>
                <button type="button" aria-label={`${t("outline.moveUp", "Move up")} ${line.text}`}
                  disabled={!canWrite} onClick={() => void apply("move-up", line.index)}>↑</button>
                <button type="button" aria-label={`${t("outline.moveDown", "Move down")} ${line.text}`}
                  disabled={!canWrite} onClick={() => void apply("move-down", line.index)}>↓</button>
                <button type="button" aria-label={`${t("outline.zoom", "Zoom into")} ${line.text}`}
                  disabled={!hasChildren} onClick={() => setZoom(line.index)}>⤢</button>
              </div>
              {editing === line.index ? (
                <input className="outline-edit" autoFocus value={draft} aria-label={t("outline.edit", "Edit item")}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onBlur={() => setEditing(null)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") { event.preventDefault(); void apply("edit", line.index, draft); setEditing(null); }
                    else if (event.key === "Escape") { event.preventDefault(); setEditing(null); }
                  }} />
              ) : (
                <button type="button" className="outline-text" disabled={!canWrite} onClick={() => { setEditing(line.index); setDraft(line.text); }}>
                  {line.text}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
