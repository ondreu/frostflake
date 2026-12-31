import { useEffect, useState } from "react";
import "./bases.css";
import { t } from "./i18n";
import { Icon } from "./icons";
import { operationProblem } from "./object-shell-model.ts";

/** What a finished change of a type or of objects says, with its Undo. */
export type Said = {
  text: string; undo?: () => Promise<void>;
  /** Why its Undo did not go through, in words of its own; null for the usual ones. */
  failed?: (problem: unknown) => string | null;
};

/** Stays until it is closed or another change replaces it: an Undo that vanishes by itself is one too few. */
export function Toast({ said, onClose, onUndone }: { said: Said; onClose: () => void; onUndone: (said: Said) => void }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (said.undo) return;
    const timer = setTimeout(onClose, 6_000);
    return () => clearTimeout(timer);
  }, [said]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="bv-toast" role="status" data-type-said><span>{said.text}</span>
    {said.undo && <button type="button" className="ghost" data-schema-undo disabled={busy} onClick={() => {
      setBusy(true);
      said.undo!().then(() => onUndone({ text: t("objects.schemaUndone", "Undone. Everything is as it was before.") }),
        (problem) => onUndone({ ...said, text: said.failed?.(problem) ?? operationProblem(problem, t) })).finally(() => setBusy(false));
    }}>{t("common.undo", "Undo")}</button>}
    <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button></div>;
}
