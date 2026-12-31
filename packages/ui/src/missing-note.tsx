import { useState } from "react";
import { MenuItem, Popover } from "./base-popover";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { iconFor } from "./icons";
import { useIsMobile } from "./mobile";
import type { NewEntry } from "./object-shell-model.ts";

/** A link to a note that is not there: makes it, in an object notebook as the type that is chosen. */
export function MissingNote({ name, types, onCreate, onClose }: {
  name: string;
  /** Null in a notebook of folders, where a note is a note. */
  types: readonly Extract<NewEntry, { kind: "type" }>[] | null;
  onCreate: (type: string | null) => Promise<void>; onClose: () => void;
}) {
  const phone = useIsMobile();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const make = (type: string | null) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    onCreate(type).catch((error) => { setProblem(errorMessage(error)); setBusy(false); });
  };
  const title = t("link.makeTitle", "Create “{name}”?", { name });
  return <Popover label={title} title={title} sheet={phone} asks={!types} onClose={onClose}><div className="bv-form" data-missing-note aria-busy={busy}>
    <p className="bv-faint">{types ? t("link.makeWhat", "It is not there yet. What should it be?") : t("link.makeNote", "This note is not there yet.")}</p>
    {types && <div className="bv-menu"><div className="bv-list">{types.map((type) =>
      <MenuItem key={type.type} icon={iconFor(type.icon)} iconColor={type.color} label={type.label} onClick={() => make(type.type)} />)}</div></div>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    {!types && <div className="type-foot"><span className="grow" /><button type="button" className="ghost" onClick={onClose}>{t("common.cancel", "Cancel")}</button>
      <button type="button" className="primary" data-autofocus data-make-note disabled={busy} onClick={() => make(null)}>{t("common.create", "Create")}</button></div>}
  </div></Popover>;
}
