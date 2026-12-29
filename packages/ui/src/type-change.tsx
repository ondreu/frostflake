import { useEffect, useState } from "react";
import "./type-editor.css";
import { Popover } from "./base-popover";
import { unlinkedCopy } from "./display-copy.ts";
import type { Json, NoteHost, ObjectType } from "./host";
import { t } from "./i18n";
import { useIsMobile } from "./mobile";
import { APP_TYPES, operationProblem } from "./object-shell-model.ts";
import { countOf, objectName, propertyLabel, typeWord } from "./object-props.ts";
import { carryMode, carryRows, carryTo, changeTypes, type Carry } from "./type-changes.ts";

/** Above this many objects the links are not counted before the change; they are still updated. */
const PREVIEWED = 20;

export type TypeChanged = { type: string; moved: { from: string; to: string }[]; text: string; undo: () => Promise<void> };

/**
 * Change type for one object or many: what each property becomes, with its
 * values in sight. What has no place in the new type stays with the object
 * unless the person says otherwise.
 */
export function ChangeTypeDialog({ host, types, paths, onClose, onChanged }: {
  host: NoteHost; types: ObjectType[]; paths: string[]; onClose: () => void; onChanged: (result: TypeChanged) => void;
}) {
  const mobile = useIsMobile();
  const [notes, setNotes] = useState<Map<string, [string, Json][]> | null>(null);
  const [typeName, setTypeName] = useState("");
  const [rows, setRows] = useState<Carry[]>([]);
  const [fresh, setFresh] = useState(false);
  const [links, setLinks] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const from = new Set([...(notes?.values() ?? [])].map((properties) => String(properties.find(([key]) => key === "type")?.[1] ?? "")));
  const choices = types.filter((type) => type.name !== "File" && type.name !== "Inbox item" && !(from.size === 1 && from.has(type.name)))
    .sort((a, b) => APP_TYPES.indexOf(a.name) - APP_TYPES.indexOf(b.name));
  const type = choices.find((item) => item.name === typeName);

  useEffect(() => {
    let live = true;
    void (async () => {
      const next = new Map<string, [string, Json][]>();
      for (const path of paths) next.set(path, (await host.properties((await host.readNote(path)).source)).properties ?? []);
      if (live) setNotes(next);
    })().catch((failure) => { if (live) setProblem(operationProblem(failure, t)); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (notes && !type && choices[0]) setTypeName(choices[0].name); }, [notes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (notes && type) setRows(carryRows([...notes.values()], type)); setProblem(""); }, [notes, typeName]); // eslint-disable-line react-hooks/exhaustive-deps

  const modeOf = (path: string) => fresh ? { mode: "template" as const } : carryMode(rows, notes?.get(path) ?? []);
  useEffect(() => {
    setLinks(null);
    if (!type || !notes || paths.length > PREVIEWED) return;
    let live = true;
    void (async () => {
      const linking = new Set<string>();
      for (const path of paths) for (const link of (await host.previewTypeChange!(path, type.name, modeOf(path))).links) linking.add(link.path);
      if (live) { setLinks(linking.size); setProblem(""); }
    })().catch((failure) => { if (live) setProblem(operationProblem(failure, t)); });
    return () => { live = false; };
  }, [type, rows, fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirm() {
    if (!type || busy) return;
    setBusy(true);
    setProblem("");
    const { moved, unlinked, problem: stopped, undo } = await changeTypes(host, paths, type.name, modeOf);
    if (!moved.length) { setProblem(operationProblem(stopped, t)); setBusy(false); return; }
    const count = countOf(moved.length, type);
    const text = stopped === undefined ? t("objects.changedTypes", "Changed: now {count}.", { count })
      : t("objects.changedSome", "Changed {done} of {all}, then stopped at “{name}”: {problem}", { done: moved.length, all: paths.length, name: objectName(paths[moved.length]), problem: operationProblem(stopped, t) });
    onChanged({ type: type.name, moved, undo, text: unlinked.length ? `${text} ${unlinkedCopy(t, unlinked, moved.length > 1)}` : text });
  }

  const title = paths.length === 1 ? t("objects.changeTypeTitle", "Change type") : t("objects.changeTypeMany", "Change the type of {count} objects", { count: paths.length });
  const names = paths.slice(0, 4).map(objectName).join(", ") + (paths.length > 4 ? t("objects.andMore", " and {count} more", { count: paths.length - 4 }) : "");
  const kept = new Set(type?.properties.filter((property) => property.auto).map((property) => property.key));
  const lost = fresh ? rows.filter((row) => row.values.length && !kept.has(row.from)) : rows.filter((row) => row.to === null && row.values.length);
  return <Popover label={title} title={title} sheet={mobile} wide asks onClose={() => { if (!busy) onClose(); }}>
    <div className="bv-form type-change" data-type-change>
      <p className="bv-faint">{names}</p>
      {choices.length === 0 && notes && <p>{t("objects.noOtherType", "There is no other type to choose.")}</p>}
      {type && <>
        <label className="type-line"><span>{t("objects.newTypeLabel", "New type")}</span>
          <select data-autofocus value={typeName} disabled={busy} data-mapping-type onChange={(event) => setTypeName(event.currentTarget.value)}>{choices.map((item) => <option key={item.name}>{item.name}</option>)}</select></label>
        {!fresh && rows.length > 0 && <table className="type-map"><thead><tr><th>{t("objects.mappingFrom", "Property")}</th><th>{t("objects.mappingValue", "Value")}</th><th>{t("objects.mappingTo", "Goes to")}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.from} data-mapping-row={row.from}><th scope="row">{propertyLabel(row.from)}</th>
            <td className="bv-faint">{row.values.slice(0, 3).join(", ")}{row.values.length > 3 ? "…" : ""}</td>
            <td><select disabled={busy} data-stays={row.to === undefined || undefined} aria-label={t("objects.mappingFor", "Where {key} goes", { key: propertyLabel(row.from) })} value={row.to === undefined ? "=" : row.to === null ? "-" : `>${row.to}`}
              onChange={(event) => { const to = event.currentTarget.value; setRows(carryTo(rows, row.from, to === "=" ? undefined : to === "-" ? null : to.slice(1))); }}>
              <option value="=">{t("objects.mappingStay", "Stays as it is")}</option>
              {type.properties.map((property) => <option key={property.key} value={`>${property.key}`}>{propertyLabel(property.key)}</option>)}
              <option value="-">{t("objects.mappingDrop", "Leave it out")}</option></select></td></tr>)}</tbody></table>}
        <label className="type-fresh"><input type="checkbox" className="prop-check" checked={fresh} disabled={busy} onChange={(event) => setFresh(event.currentTarget.checked)} />{t("objects.mappingFresh", "Start with empty properties of the new type")}</label>
        <p data-mapping-preview={links === null ? undefined : links}>{lost.length ? <strong className="type-warn">{t("objects.changeLoses", "You lose what is in {names}.", { names: lost.map((row) => propertyLabel(row.from)).join(", ") })}</strong>
          : t("objects.changeKeeps", "Nothing is lost.")}{" "}{t("objects.changeText", "The text stays as it is.")}{links ? ` ${links === 1 ? t("objects.changeLink", "1 note that links here keeps its link.") : t("objects.changeLinks", "{count} notes that link here keep their links.", { count: links })}` : ""}</p>
      </>}
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="type-foot"><span className="grow" /><button type="button" className="ghost" disabled={busy} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className="primary" data-mapping-confirm disabled={busy || !type} onClick={() => void confirm()}>{type ? t("objects.changeTypeTo", "Change to {type}", { type: typeWord(type) }) : t("common.ok", "OK")}</button></div>
    </div></Popover>;
}
