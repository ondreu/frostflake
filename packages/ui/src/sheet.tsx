import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost, type Patch, type Snapshot } from "./host";
import { csvFenceIndex } from "./csv-fence";
import { unitsOf } from "./note-parts";
import { CsvTable } from "./csv-table";
import { useFileItems } from "./embed-frame";
import { t } from "./i18n";
import type { PartsContext } from "./preview-parts";

// Sheets: a CSV file, or a CSV block of a note, as a table with the Grid one
// click away. The shared core parses it and plans each edit as byte patches
// (quoting as needed), so every other byte of the file stays as it was.

const Grid = lazy(() => import("./csv-grid"));

/** The Grid of a CSV file or block, loaded when it is first shown. */
export function SheetView(props: Parameters<typeof Grid>[0]) {
  return <Suspense fallback={<p className="att-pending" role="status">{t("csv.loading", "Loading table…")}</p>}><Grid {...props} /></Suspense>;
}

/** A CSV/TSV code block in a note: a table like a CSV attachment, with the grid one click away. */
export function CsvFenceView({ host, notePath, unitStart, unitHash, canWrite = false, onStatus, onConverted, openWorkbook, openPath }: {
  host: NoteHost; notePath: string; unitStart: number;
  /** Changes with the block's text, so that a change made elsewhere shows. */
  unitHash?: string; canWrite?: boolean; onStatus: (status: string) => void;
  /** Adopts the saved snapshot so the converted table shows without a reload. */
  onConverted?: (saved: Snapshot) => void;
  openWorkbook?: () => void;
  openPath: PartsContext["openPath"];
}) {
  const [note, setNote] = useState<Snapshot | null>(null);
  const [index, setIndex] = useState<number | undefined>(undefined);
  const [converted, setConverted] = useState(false);
  // A read that began before a save must not bring back what was there before it.
  const saves = useRef(0);
  useEffect(() => {
    let live = true;
    const begun = saves.current;
    host.readNote(notePath).then(
      async (next) => {
        const units = await unitsOf(host, next.source);
        if (!live || begun !== saves.current) return;
        setNote(next);
        setIndex(csvFenceIndex(next.source, units, unitStart));
      },
      () => { if (live) onStatus("The note could not be read."); },
    );
    return () => { live = false; };
  }, [host, notePath, unitStart, unitHash, onStatus]);
  const follow = (next: Snapshot, blockIndex?: number) => { saves.current += 1; setNote(next); setIndex(blockIndex); };
  if (converted) return <p className="instruction" role="status">Converted to a Markdown table.</p>;
  if (!note || index === undefined) return <p className="instruction">Loading…</p>;
  const apply = async (patch: Patch | null): Promise<boolean> => {
    if (!patch) return false;
    try {
      const next = await host.editNote({ path: note.path, revision: note.revision, patches: [patch] });
      saves.current += 1;
      setNote(next);
      onStatus("Saved.");
      // Only convert-back uses apply(): adopt the saved bytes into the live
      // editor unit, or the note changes while the fence keeps rendering (R8).
      onConverted?.(next);
      return true;
    } catch (error) {
      onStatus(errorMessage(error));
      return false;
    }
  };
  const convertBack = () => {
    void host.csvBlockToTable(note.source, index).then(
      (patch) => { void apply(patch).then((saved) => { if (saved) setConverted(true); }); },
      (error) => onStatus(errorMessage(error)),
    );
  };
  return <CsvTable host={host} note={note} canWrite={canWrite} onNote={follow} blockIndex={index} openWorkbook={openWorkbook} openPath={openPath}
    menu={canWrite ? [{ id: "to-markdown", icon: "table", label: t("csv.toMarkdown", "Convert back to Markdown table"), run: convertBack }] : []}
    grid={(status) => <SheetView host={host} note={note} canWrite={canWrite} blockIndex={index} onNote={follow} onStatus={status} openPath={openPath}
      onConvertBack={convertBack} />} />;
}

/** A `![[name.csv]]` embed: its table, with the grid one click away. */
export function CsvFileEmbed({ host, path, canWrite, open, refresh = 0 }: {
  host: NoteHost; path: string; canWrite: boolean; open: (path: string) => void;
  /** Changes when files changed elsewhere, to read the table again. */
  refresh?: number;
}) {
  const { items } = useFileItems(host, path, open);
  const [note, setNote] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saves = useRef(0);
  const follow = (next: Snapshot) => { saves.current += 1; setNote(next); };
  useEffect(() => {
    let live = true;
    const begun = saves.current;
    host.readNote(path).then(
      (next) => { if (live && begun === saves.current) setNote(next); },
      (cause) => { if (live) setError(errorMessage(cause)); },
    );
    return () => { live = false; };
  }, [host, path, refresh]);
  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!note) return <p className="instruction">Loading…</p>;
  return <CsvTable host={host} note={note} canWrite={canWrite} onNote={follow} name={path.split("/").pop() ?? path} menu={items} openPath={open}
    grid={(status) => <SheetView host={host} note={note} canWrite={canWrite} onNote={follow} onStatus={status} openPath={open} />} />;
}
