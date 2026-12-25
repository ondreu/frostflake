import { useState } from "react";
import { appendWorkbookSheets, nameImportedSheets } from "./grid-workbook";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { csvText } from "./grid-controls";
import { csvBytes } from "./sheet-losses";
import { useSheetFiles } from "./sheet-files";

/** The files that are workbooks. */
export const isWorkbook = (path: string) => /\.xls[xm]$/i.test(path);

/** On the page of a workbook: makes a table of its sheets, in a file or note of its own. The workbook stays as it is. */
export function ImportWorkbook({ host, path, onMade }: { host: NoteHost; path: string; onMade: (path: string) => void }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const files = useSheetFiles(host, setStatus);
  if (!host.sheetExchange || !host.readAttachment || !host.importAttachment || !host.createNote) return null;

  async function make() {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const name = path.slice(path.lastIndexOf("/") + 1);
    const title = name.replace(/\.xls[xm]$/i, "");
    const { planImport, FILE_LIMIT, NOTE_LIMIT } = await import("./grid-excel");
    const { bytes } = await host.readAttachment!(path);
    const { sheets, losses } = await planImport(host, bytes, (count) => count > 1 ? NOTE_LIMIT : FILE_LIMIT);
    if (!await files.confirmImport(name, losses)) return;
    if (sheets.length === 1) {
      const made = await host.importAttachment!({ name: `${title}.csv`, bytes: csvBytes(csvText(sheets[0].rows), true), folder });
      onMade(made.path);
      return;
    }
    const note = await host.createNote!({ title, folder, body: appendWorkbookSheets("", nameImportedSheets(sheets, [], true)).replacement });
    onMade(note.path);
  }

  return <div className="att-actions sheet-import">
    <button type="button" className="primary" data-import-workbook disabled={busy} onClick={() => {
      setBusy(true);
      setStatus("");
      make().catch((error) => setStatus(errorMessage(error))).finally(() => setBusy(false));
    }}>{busy ? t("sheets.reading", "Reading the workbook…") : t("sheets.openAsTable", "Import as a table")}</button>
    <p className="instruction">{t("sheets.openAsTableAbout", "Makes a copy that you can edit here. This file stays as it is.")}</p>
    {status && <p className="notice" role="alert">{status}</p>}
    {files.dialog}
  </div>;
}
