import { useEffect, useMemo, useState } from "react";
import { propertyChoices, type PropertyChoice } from "./base-model.ts";
import { Popover } from "./base-popover";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { newBasePath, newBaseSource, type BaseCovers } from "./new-base.ts";

/** Name a new base and say which notes belong in it; the columns come from those notes. */
export function NewBaseDialog({ host, folder, mobile, onClose, onCreated }: {
  host: NoteHost; folder: string; mobile: boolean; onClose: () => void; onCreated: (path: string) => void;
}) {
  const [name, setName] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [choices, setChoices] = useState<PropertyChoice[]>([]);
  const [covers, setCovers] = useState<BaseCovers>(folder ? { by: "folder", value: folder } : { by: "all", value: "" });
  const [preview, setPreview] = useState<{ total: number; columns: string[] } | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    host.listPaths().then(setPaths, () => {});
    host.queryBase(null, 0).then((result) => setChoices(propertyChoices(result)), () => {});
  }, [host]);
  const offers = useMemo(() => {
    const folders = [...new Set(paths.filter((path) => /\.md$/i.test(path)).flatMap((path) => path.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))))].sort();
    return {
      folder: folders,
      type: choices.find((choice) => choice.id === "note.type")?.values ?? [],
      tag: (choices.find((choice) => choice.id === "note.tags")?.values ?? []).map((tag) => tag.replace(/^#/, "")),
    };
  }, [paths, choices]);
  const ready = covers.by === "all" || !!covers.value;
  useEffect(() => {
    if (!ready) { setPreview(null); return; }
    let live = true;
    newBaseSource(host, covers).then((source) => host.queryBase(null, 0, { source })).then(
      (result) => { if (live) setPreview({ total: result.total, columns: result.columns.map((column) => column.name) }); }, () => { if (live) setPreview(null); });
    return () => { live = false; };
  }, [host, covers.by, covers.value]);
  const kinds = [["all", t("bases.coversAll", "All notes")], ["folder", t("bases.coversFolder", "A folder")], ["type", t("bases.coversType", "A type")], ["tag", t("bases.coversTag", "A tag")]] as const;
  async function create() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const made = await host.createBaseFile!({ path: newBasePath(folder, paths, name.trim() || undefined), source: await newBaseSource(host, covers) });
      onCreated(made.path);
    } catch (failure) {
      setProblem(errorMessage(failure));
      setBusy(false);
    }
  }
  return <Popover label={t("bases.newBase", "New base")} title={t("bases.newBase", "New base")} sheet={mobile} onClose={onClose}>
    <form className="bv-form" onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <label>{t("common.name", "Name")}<input autoFocus data-autofocus value={name} placeholder={t("bases.newBaseExample", "Projects")} onChange={(event) => { setName(event.currentTarget.value); setProblem(""); }} /></label>
      <fieldset className="bv-covers"><legend>{t("bases.covers", "Which notes belong here?")}</legend>
        <div className="seg" role="group">{kinds.map(([by, label]) => <button key={by} type="button" aria-pressed={covers.by === by}
          disabled={by !== "all" && !offers[by].length} onClick={() => setCovers({ by, value: by === "all" ? "" : by === "folder" && folder ? folder : offers[by][0] ?? "" })}>{label}</button>)}</div>
        {covers.by !== "all" && <select aria-label={kinds.find(([by]) => by === covers.by)![1]} value={covers.value} onChange={(event) => setCovers({ by: covers.by, value: event.currentTarget.value })}>
          {(offers[covers.by].includes(covers.value) || !covers.value ? offers[covers.by] : [covers.value, ...offers[covers.by]]).map((value) => <option key={value} value={value}>{covers.by === "tag" ? `#${value}` : value}</option>)}</select>}
      </fieldset>
      <p className="bv-faint" role="status">{preview ? `${preview.total === 1 ? t("bases.oneNote", "1 note") : t("bases.notes", "{count} notes", { count: preview.total })} · ${preview.columns.join(", ")}` : "\u00a0"}</p>
      <p className="bv-faint">{t("bases.newBaseHint", "A base only shows notes. It never moves or changes them, and you can change all of this later.")}</p>
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="bv-line"><span className="grow" /><button type="button" className="ghost" onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        <button type="submit" className="primary" disabled={!ready || busy}>{t("bases.create", "Create")}</button></div>
    </form>
  </Popover>;
}
