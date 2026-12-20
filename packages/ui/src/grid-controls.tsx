import { useState } from "react";
import { columnName } from "./grid";
import { t } from "./i18n";

export type GridPosition = { row: number; column: number };

export function gridAddress(at: GridPosition): string {
  return `${columnName(at.column)}${at.row + 1}`;
}

export function csvText(rows: string[][]): string {
  return rows.map((row) => row.map((field) => /[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field).join(",")).join("\r\n") + "\r\n";
}

export function downloadGrid(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  // Firefox needs the anchor in the document before a programmatic click.
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadBytes(name: string, bytes: Uint8Array, type: string) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const url = URL.createObjectURL(new Blob([buffer], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CellBar({ at, value, canWrite, formula, onCommit, onDraftChange, onFill, initialDraft }: {
  at: GridPosition; value: string; canWrite: boolean; formula?: boolean;
  onCommit: (value: string) => void;
  onDraftChange?: (value: string) => void;
  onFill?: (value: string) => void;
  initialDraft?: string;
}) {
  const [draft, setDraft] = useState<string | null>(initialDraft ?? null);
  const label = formula ? t("grid.formula", "Formula bar") : t("grid.contents", "Cell contents");
  function commit() {
    if (draft !== null && draft !== value && canWrite) onCommit(draft);
    setDraft(null);
  }
  return <form className="cell-bar" aria-label={label} onSubmit={(event) => {
    event.preventDefault();
    commit();
  }}>
    <output aria-label={t("grid.reference", "Cell reference")}>{gridAddress(at)}</output>
    <input aria-label={label} value={draft ?? value} readOnly={!canWrite} autoFocus={initialDraft !== undefined} onChange={(event) => {
      setDraft(event.currentTarget.value);
      onDraftChange?.(event.currentTarget.value);
    }}
      onBlur={commit} onKeyDown={(event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canWrite && onFill) {
          event.preventDefault();
          event.stopPropagation();
          onFill(draft ?? value);
          setDraft(null);
          return;
        }
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setDraft(null);
        onDraftChange?.("");
      }} />
  </form>;
}
