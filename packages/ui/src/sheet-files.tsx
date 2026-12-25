// Importing and exporting tables as files: what a file cannot hold is said
// first, then the user decides. A file is only ever read, or made anew.
import { useState, type ReactNode } from "react";
import { csvText, downloadBytes, gridAddress } from "./grid-controls";
import { GridDialog } from "./grid-dialog";
import type { WorkbookRows } from "./grid-workbook";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { csvBytes, formulaLike, lossText, placesText, type Loss } from "./sheet-losses";

const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function Losses({ losses }: { losses: Loss[] }) {
  return <ul className="sheet-losses">{losses.map(({ kind, cells }) => <li key={kind} data-loss={kind}>
    {lossText(kind)}{cells.length > 0 && <span className="instruction"> ({placesText(cells)})</span>}</li>)}</ul>;
}

/** Saves a new file where the user says, or downloads it. */
async function save(host: NoteHost, name: string, bytes: Uint8Array, type: string): Promise<boolean> {
  if (host.saveFile) return host.saveFile(name, bytes);
  downloadBytes(name, bytes, type);
  return true;
}

export type SheetFiles = {
  /** The question that is open, to be drawn. */
  dialog: ReactNode;
  exportXlsx: (name: string, sheets: WorkbookRows[]) => Promise<void>;
  /** `values`: what the formulas of a CSV table show; none for a Markdown table. */
  exportCsv: (name: string, rows: string[][], values?: (string | null)[][]) => Promise<void>;
  /** Tells what an import leaves out; true when the user goes on. */
  confirmImport: (name: string, losses: Loss[]) => Promise<boolean>;
};

export function useSheetFiles(host: NoteHost, onStatus: (text: string) => void): SheetFiles {
  const [dialog, setDialog] = useState<ReactNode>(null);

  /** The id of the button that was chosen, or null. */
  function ask(name: string, title: string, intro: string, losses: Loss[], buttons: { id: string; label: string }[]): Promise<string | null> {
    return new Promise((resolve) => {
      let answer: string | null = null;
      const [primary, ...others] = buttons.map(({ id, label }) => ({ id, label, run: () => { answer = id; } }));
      setDialog(<GridDialog label={title} title={title} primary={primary} choices={others.length ? others : undefined}
        // A button closes the dialog first and then says which it was.
        onClose={() => { setDialog(null); queueMicrotask(() => resolve(answer)); }}>
        <p className="sheet-file-name">{name}</p>
        <p>{intro}</p>
        <Losses losses={losses} />
      </GridDialog>);
    });
  }

  const report = (work: () => Promise<boolean>) => work().then((saved) => onStatus(saved ? t("sheets.exported", "Exported.") : ""),
    (error) => onStatus(errorMessage(error)));

  return {
    dialog,
    exportXlsx: (name, sheets) => report(async () => {
      onStatus(t("sheets.preparing", "Preparing the file…"));
      const { planExport } = await import("./grid-excel");
      const { losses, write } = await planExport(host, sheets);
      onStatus("");
      if (losses.length && !await ask(name, t("sheets.exportTitle", "Export as XLSX"),
        t("sheets.exportIntro", "Your table stays as it is. In the exported file this changes:"), losses,
        [{ id: "export", label: t("sheets.export", "Export") }])) return false;
      return save(host, name, await write(), EXCEL);
    }),
    exportCsv: (name, rows, values) => report(async () => {
      const shown = rows.map((row, r) => row.map((text, c) => values?.[r]?.[c] ?? text));
      const formulas = values ? rows.flatMap((row, r) => row.flatMap((_, c) => values[r]?.[c] != null ? [gridAddress({ row: r, column: c })] : [])) : [];
      let as: string | null = "values";
      const texts = formulaLike(shown).map(({ row, column }) => gridAddress({ row, column }));
      const risky: Loss[] = texts.length ? [{ kind: "csv_text", cells: texts }] : [];
      if (!formulas.length && risky.length) {
        as = await ask(name, t("sheets.csvTitle", "Export as CSV"), t("sheets.csvTextIntro", "Your table stays as it is. Before you open the file elsewhere:"), risky,
          [{ id: "values", label: t("sheets.export", "Export") }]);
      }
      if (formulas.length) {
        as = await ask(name, t("sheets.csvTitle", "Export as CSV"), t("sheets.csvIntro", "A CSV file holds text only:"),
          [{ kind: "csv_formulas", cells: formulas }, ...risky],
          [{ id: "values", label: t("sheets.csvValues", "Export values") }, { id: "formulas", label: t("sheets.csvFormulas", "Export formulas as text") }]);
      }
      return as === null ? false : save(host, name, csvBytes(csvText(as === "values" ? shown : rows)), "text/csv;charset=utf-8");
    }),
    confirmImport: async (name, losses) => !losses.length || await ask(name, t("sheets.importTitle", "Import workbook"),
      t("sheets.importIntro", "The file itself is not changed. In the imported table this is different:"), losses,
      [{ id: "import", label: t("sheets.import", "Import") }]) !== null,
  };
}
