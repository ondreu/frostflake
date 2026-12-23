import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n";
import { topLayer } from "./pop-menu";

type Choice = { id: string; label: string; run: () => void };

/** A question before the table changes: Cancel, other ways, and one primary button last. */
export function GridDialog({ label, title, children, choices, primary, cancel, onClose }: {
  label: string; title: string; children?: ReactNode; choices?: Choice[]; primary: Choice; cancel?: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Once: when open, this dialog is the top layer itself.
  const [layer] = useState(topLayer);
  useEffect(() => {
    const opener = document.activeElement;
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    element?.querySelector<HTMLElement>("button.primary")?.focus();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const button = ({ id, label, run }: Choice, look: string) =>
    <button key={id} type="button" className={look} {...{ [`data-${id}`]: "" }} onClick={() => { onClose(); run(); }}>{label}</button>;
  // Out of the note's own text, whose editor would take the keys and clicks.
  return createPortal(<dialog ref={dialog} className="new-object grid-dialog" role="dialog" aria-label={label}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onKeyDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
    <div className="new-object-box">
      <h2>{title}</h2>
      {children}
      <div className="grid-dialog-actions">
        <button type="button" className="ghost" onClick={onClose}>{cancel ?? t("common.cancel", "Cancel")}</button>
        {choices?.map((choice) => button(choice, "secondary"))}
        {button(primary, "primary")}
      </div>
    </div>
  </dialog>, layer);
}

/** Formulas live in CSV only: where the table goes. */
export function ConvertTableDialog({ onBlock, onFile, onClose }: { onBlock: () => void; onFile?: () => void; onClose: () => void }) {
  return <GridDialog label={t("grid.convertTable", "Convert table")} title={t("grid.convertTitle", "Convert to CSV")} onClose={onClose}
    choices={onFile && [{ id: "convert-file", label: t("grid.convertAttachment", "Save as a CSV file in attachments"), run: onFile }]}
    primary={{ id: "convert-block", label: t("grid.convertBlock", "Convert to a CSV block in this note"), run: onBlock }}>
    <p>{t("grid.convertPrompt", "Formulas need a CSV table. Convert this table?")}</p>
  </GridDialog>;
}
